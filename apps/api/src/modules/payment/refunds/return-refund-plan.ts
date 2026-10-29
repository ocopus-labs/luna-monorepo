import type { PaymentId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Payment } from '@prisma/client';
import {
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
  isStoredValueTender,
} from '@ocopus/domain';
import {
  EXCHANGE_CREDIT_METHOD,
  RETURN_CREDIT_TENDER,
} from 'src/lib/orders/return-credit';
import {
  allocateReturnRefund,
  allocateReturnRefundPreferring,
  type RefundablePayment as HeldPayment,
  type ReturnOrderRef,
  type ReturnRefundRequest,
} from 'src/lib/orders/returns';
import { paymentBreakdown, roundMoney } from 'src/lib/payments';
import { lockCustomerForCredit } from 'src/lib/receivables';
import {
  assertRefundMethod,
  gatewayFor,
  isCashRefundOfNonCash,
  returnRefundMethodFor,
} from './refund-rules';
import type { Tx } from './refund.types';

/** A payment on the returned bill, carrying the caller's locked order. */
export type ReturnPayment = Payment & { order: ReturnOrderRef };

/** One payment's share of a return and how it goes back. */
export interface ReturnStep {
  payment: ReturnPayment;
  amount: number;
  method: string;
  cashForNonCash: boolean;
}

type Allocation = Array<{ paymentId: PaymentId; amount: number }>;

/** The bill's payments split by how they may give money back. */
interface TenderGroups {
  viaGateway: Set<string>;
  creditPaid: Set<string>;
  onAccountPaid: Set<string>;
}

const idsWhere = (
  payments: ReturnPayment[],
  keep: (p: ReturnPayment) => boolean,
) => new Set(payments.filter(keep).map((p) => p.id));

function tenderGroups(payments: ReturnPayment[]): TenderGroups {
  return {
    // Back to the original tenders: payments refundable in this transaction
    // first, so an online gateway payment is only reached (and refused) when
    // the others can't cover the return.
    viaGateway: idsWhere(payments, (p) => Boolean(gatewayFor(p, p.method))),
    // ORD-5: a payment made with return credit can only give credit back.
    // Back in cash or another way, money payments go first, so credit is
    // only reached (and refused) when they can't cover the return.
    // RX-48: so is stored value (wallet, voucher).
    creditPaid: idsWhere(
      payments,
      (p) => p.method === RETURN_CREDIT_TENDER || isStoredValueTender(p.method),
    ),
    // RX-31: what was put on the customer's account goes back first.
    onAccountPaid: idsWhere(payments, (p) => p.method === ON_ACCOUNT_TENDER),
  };
}

/** `held` split into (not in `ids`, in `ids`). */
function partition(held: HeldPayment[], ids: Set<string>) {
  return [
    held.filter((p) => !ids.has(p.id)),
    held.filter((p) => ids.has(p.id)),
  ];
}

/**
 * RX-31: the part of the return that goes back onto the customer's account
 * (the receivable goes down before any money leaves the drawer), under the
 * customer's lock (after the order's, as the payment path takes it).
 */
async function allocateOnAccount(
  tx: Tx,
  req: ReturnRefundRequest,
  held: HeldPayment[],
  onAccountPaid: Set<string>,
): Promise<{ fromAccount: number; allocation: Allocation | null }> {
  if (onAccountPaid.size === 0) return { fromAccount: 0, allocation: [] };
  const o = await tx.order.findFirst({
    where: { id: req.orderId, businessId: req.businessId },
    select: { customerId: true },
  });
  if (o?.customerId) {
    await lockCustomerForCredit(tx, req.businessId, o.customerId);
  }
  const accountHeld = held.filter((p) => onAccountPaid.has(p.id));
  const fromAccount = roundMoney(
    Math.min(
      req.amount,
      accountHeld.reduce((s, p) => s + Math.max(0, p.held), 0),
    ),
  );
  return {
    fromAccount,
    allocation:
      fromAccount > 0 ? allocateReturnRefund(fromAccount, accountHeld) : [],
  };
}

/** A return given entirely as credit (exchange credit or the wallet). */
function returnsAsCredit(refundMethod: string): boolean {
  return (
    refundMethod === EXCHANGE_CREDIT_METHOD ||
    refundMethod === STORE_CREDIT_TENDER
  );
}

/** The rest of the return over the other payments. */
function allocateRest(
  refundMethod: string,
  amount: number,
  others: HeldPayment[],
  groups: TenderGroups,
): Allocation | null {
  if (amount <= 0.004) return [];
  if (refundMethod === 'original') {
    const [local, online] = partition(others, groups.viaGateway);
    return allocateReturnRefundPreferring(amount, local, online);
  }
  if (returnsAsCredit(refundMethod)) {
    return allocateReturnRefund(amount, others);
  }
  const [money, credit] = partition(others, groups.creditPaid);
  return allocateReturnRefundPreferring(amount, money, credit);
}

/** Spread the return over the bill's payments, or 409 when they can't hold it. */
async function allocateReturn(
  tx: Tx,
  req: ReturnRefundRequest,
  payments: ReturnPayment[],
): Promise<Allocation> {
  const held = payments.map((p) => ({
    id: p.id,
    held: paymentBreakdown(p).held,
  }));
  const groups = tenderGroups(payments);
  const account = await allocateOnAccount(tx, req, held, groups.onAccountPaid);
  const rest = allocateRest(
    req.refundMethod,
    roundMoney(req.amount - account.fromAccount),
    held.filter((p) => !groups.onAccountPaid.has(p.id)),
    groups,
  );
  const allocation =
    account.allocation && rest ? [...account.allocation, ...rest] : null;
  if (!allocation) {
    throw new ConflictException({
      code: 'RETURN_EXCEEDS_REFUNDABLE',
      message:
        'This return is worth more than the payments on the bill still hold, because part of it was refunded already.',
      details: {
        value: req.amount,
        refundable: roundMoney(held.reduce((s, p) => s + p.held, 0)),
      },
    });
  }
  return allocation;
}

/** One payment's share: its refund method, refused when it is online. */
function stepFor(
  payment: ReturnPayment,
  amount: number,
  refundMethod: string,
): ReturnStep {
  const method = returnRefundMethodFor({
    paymentMethod: payment.method,
    refundMethod,
  });
  const methods = { paymentMethod: payment.method, refundMethod: method };
  assertRefundMethod(methods);
  if (method !== EXCHANGE_CREDIT_METHOD && gatewayFor(payment, method)) {
    throw new UnprocessableEntityException({
      code: 'RETURN_GATEWAY_REFUND_UNSUPPORTED',
      message:
        'Part of this bill was paid online. Give that money back in cash, or refund that payment on its own.',
      details: { paymentId: payment.id, paidBy: payment.method },
    });
  }
  return {
    payment,
    amount,
    method,
    cashForNonCash: isCashRefundOfNonCash(methods),
  };
}

/** QA P2-13: card / UPI money handed back in cash needs a reason. */
function assertCashReason(req: ReturnRefundRequest, plan: ReturnStep[]): void {
  const cashStep = plan.find((p) => p.cashForNonCash);
  if (cashStep && !req.reason?.trim()) {
    throw new BadRequestException({
      code: 'REFUND_CASH_REASON_REQUIRED',
      message:
        'Part of this bill was not paid in cash. Give a reason to refund it in cash.',
      details: { paidBy: cashStep.payment.method },
    });
  }
}

/**
 * The return's refunds, one per payment it reaches: allocated (on account
 * first, then the original tenders or credit), each with its method and
 * checks, all before anything is written.
 */
export async function planReturnRefund(
  tx: Tx,
  req: ReturnRefundRequest,
  payments: ReturnPayment[],
): Promise<ReturnStep[]> {
  const allocation = await allocateReturn(tx, req, payments);
  const byId = new Map(payments.map((p) => [p.id, p]));
  const plan = allocation.map((a) =>
    stepFor(byId.get(a.paymentId), a.amount, req.refundMethod),
  );
  assertCashReason(req, plan);
  return plan;
}
