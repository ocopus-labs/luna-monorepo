import { randomUUID } from 'crypto';
import { GIFT_VOUCHER_TENDER, STORE_CREDIT_TENDER } from '@ocopus/domain';
import { EXCHANGE_CREDIT_METHOD } from 'src/lib/orders/return-credit';
import type {
  ReturnRefundOutcome,
  ReturnRefundRecord,
  ReturnRefundRequest,
} from 'src/lib/orders/returns';
import { roundMoney } from 'src/lib/payments';
import {
  creditReturnToWalletTx,
  restoreVoucherTx,
  restoreWalletTx,
  walletCustomerRequired,
} from 'src/lib/stored-value';
import type { PaymentMethod, RefundEntry } from '../interfaces';
import {
  applyRefund,
  creditNoteColumns,
  type AppliedRefund,
} from './apply-refund';
import { creditNoteSplit } from './refund-amounts';
import { refundInProgress } from './refund-rules';
import { postRestock } from './refund-side-effects';
import type { RefundDeps, Tx } from './refund.types';
import {
  planReturnRefund,
  type ReturnPayment,
  type ReturnStep,
} from './return-refund-plan';
import { preLockReturnStoredValueTx } from './return-stored-value';

/** What a return's refunds need from the facade. */
export type ReturnRefundDeps = Pick<
  RefundDeps,
  'cashDrawer' | 'restock' | 'settlePromotions'
>;

/** One plan step, and whether it carries the return's credit note. */
interface ReturnStepRun {
  req: ReturnRefundRequest;
  step: ReturnStep;
  carriesNote: boolean;
}

/** What the steps add up to. */
interface ReturnTotals {
  refunds: ReturnRefundRecord[];
  drawerRecorded: boolean | undefined;
  orderPaymentStatus: string;
  creditAmount: number;
  /** RX-48: Σ money payments settled to the bill's customer's wallet. */
  walletAmount: number;
}

/**
 * The bill's payments (each refunded at most once per return, so the rows
 * read here stay current for the whole loop: the order lock keeps every
 * other writer out), refused while a gateway refund on one is pending.
 */
async function returnPayments(
  tx: Tx,
  req: ReturnRefundRequest,
): Promise<ReturnPayment[]> {
  const { businessId, orderId, order } = req;
  const payments = (
    await tx.payment.findMany({
      where: { orderId, businessId, deletedAt: null },
      orderBy: { id: 'asc' },
    })
  ).map((p) => ({ ...p, order }));
  const pending = await tx.refund.count({
    where: {
      businessId,
      status: 'pending',
      paymentId: { in: payments.map((p) => p.id) },
    },
  });
  if (pending > 0) throw refundInProgress();
  return payments;
}

/**
 * A return to the wallet needs the bill's customer (checked before any
 * refund is written; the credit below checks again).
 */
async function assertWalletCustomer(
  tx: Tx,
  req: ReturnRefundRequest,
  plan: ReturnStep[],
): Promise<void> {
  if ((req.refundMethod as string) !== STORE_CREDIT_TENDER) return;
  if (plan.every((p) => p.payment.method === STORE_CREDIT_TENDER)) {
    return;
  }
  const o = await tx.order.findFirst({
    where: { id: req.orderId, businessId: req.businessId },
    select: { customerId: true },
  });
  if (!o?.customerId) throw walletCustomerRequired();
}

/** The completed `refunds` row of one step. */
function returnRefundRow(
  run: ReturnStepRun,
  entry: RefundEntry,
  applied: AppliedRefund,
) {
  const { req, step, carriesNote } = run;
  return {
    id: entry.id,
    paymentId: step.payment.id,
    businessId: req.businessId,
    amount: step.amount,
    reason: req.reason ?? '',
    method: step.method,
    refundedBy: req.staffId,
    status: 'completed',
    refundedAt: new Date(entry.refundedAt),
    creditNoteAmount: applied.creditNoteAmount,
    // The note's own taxable value and tax: the returned lines', scaled
    // down only if the invoice had less left to credit; 0 on a refund
    // that carries no note.
    ...creditNoteSplit(
      applied.creditNoteAmount,
      req.amount,
      carriesNote ? req.taxable : 0,
      carriesNote ? req.tax : 0,
    ),
    ...creditNoteColumns(applied.creditNote),
  };
}

/** A cash step's money out of the drawer, in the return's transaction. */
function cashOutForReturn(
  deps: ReturnRefundDeps,
  tx: Tx,
  run: ReturnStepRun,
  entry: RefundEntry,
): Promise<boolean> {
  const { req, step } = run;
  return deps.cashDrawer.recordTransaction(
    req.businessId,
    {
      id: entry.id,
      type: 'refund',
      amount: step.amount,
      orderId: req.orderId,
      orderNumber: step.payment.orderNumber,
      paymentId: step.payment.id,
      description: `Cash refund for return on order ${step.payment.orderNumber}`,
      performedBy: req.staffId,
      performedAt: entry.refundedAt,
    },
    tx,
  );
}

/**
 * RX-48: a wallet payment goes back to the wallet it came from, a voucher
 * payment onto its voucher. Returns what a money payment settled to the
 * wallet adds (credited to the bill's customer after the loop).
 */
async function storedValueBack(
  tx: Tx,
  run: ReturnStepRun,
  refundId: string,
): Promise<number> {
  const { req, step } = run;
  const back = {
    businessId: req.businessId,
    paymentId: step.payment.id,
    refundId,
    orderId: req.orderId,
    amount: step.amount,
    staffId: req.staffId,
  };
  if (step.method === STORE_CREDIT_TENDER) {
    if (step.payment.method !== STORE_CREDIT_TENDER) {
      return step.amount;
    }
    await restoreWalletTx(tx, back);
  } else if (step.method === GIFT_VOUCHER_TENDER) {
    await restoreVoucherTx(tx, back);
  }
  return 0;
}

/** One payment's refund of the return, all of it in `tx`. */
async function refundReturnStep(
  deps: ReturnRefundDeps,
  tx: Tx,
  run: ReturnStepRun,
) {
  const { req, step } = run;
  const payment = step.payment;
  const entry: RefundEntry = {
    id: randomUUID(),
    amount: step.amount,
    reason: req.reason,
    refundedBy: req.staffId,
    refundedAt: new Date().toISOString(),
    method: step.method as PaymentMethod,
  };
  const applied = await applyRefund(tx, {
    businessId: req.businessId,
    payment,
    entry,
    staffId: req.staffId,
    context: req.context,
    auditDetails: {
      salesReturnId: req.returnId,
      ...(step.cashForNonCash && {
        cashForNonCash: { paidBy: payment.method },
      }),
    },
    asReturn: true,
    creditNoteBase: run.carriesNote ? req.amount : 0,
  });
  await tx.refund.create({ data: returnRefundRow(run, entry, applied) });
  const recorded =
    step.method === 'cash'
      ? await cashOutForReturn(deps, tx, run, entry)
      : undefined;
  const toWallet = await storedValueBack(tx, run, entry.id);
  return { entry, applied, recorded, toWallet };
}

/** Add one step's refund to the totals. */
function addStep(
  totals: ReturnTotals,
  step: ReturnStep,
  done: Awaited<ReturnType<typeof refundReturnStep>>,
): void {
  if (step.method === 'cash') {
    totals.drawerRecorded = (totals.drawerRecorded ?? true) && done.recorded;
  }
  if (step.method === EXCHANGE_CREDIT_METHOD) {
    totals.creditAmount = roundMoney(totals.creditAmount + step.amount);
  }
  if (done.toWallet) {
    totals.walletAmount = roundMoney(totals.walletAmount + done.toWallet);
  }
  totals.orderPaymentStatus = done.applied.state.paymentStatus;
  totals.refunds.push({
    refundId: done.entry.id,
    paymentId: step.payment.id,
    amount: step.amount,
    method: step.method,
    creditNoteNumber: done.applied.creditNote?.number ?? null,
    creditNoteFinancialYear: done.applied.creditNote?.financialYear ?? null,
  });
}

/**
 * QA-F1 (RCP-5, CGST s.34 / Rule 53): one return is one GST credit note,
 * however many payments it is refunded over. The first refund carries
 * the note (the whole return's value, taxable value and tax, and the one
 * number from the series); the others only settle money (credit-note
 * value 0, no number). Each refund still goes back to its own tender.
 * The ledger books the note on the first refund and the other refunds
 * against Debtors, so every voucher balances and the series stays
 * gapless (one number per return).
 */
async function runReturnSteps(
  deps: ReturnRefundDeps,
  tx: Tx,
  req: ReturnRefundRequest,
  plan: ReturnStep[],
): Promise<ReturnTotals> {
  const totals: ReturnTotals = {
    refunds: [],
    drawerRecorded: undefined,
    orderPaymentStatus: req.order.paymentStatus,
    creditAmount: 0,
    walletAmount: 0,
  };
  for (const [i, step] of plan.entries()) {
    const run = { req, step, carriesNote: i === 0 };
    addStep(totals, step, await refundReturnStep(deps, tx, run));
  }
  return totals;
}

/**
 * RX-48: the part settled to the wallet, credited to the bill's customer
 * as one statement line naming the return. Its balance after, if any.
 */
async function creditReturnWallet(
  tx: Tx,
  req: ReturnRefundRequest,
  walletAmount: number,
): Promise<number | undefined> {
  if (!(walletAmount > 0.004)) return undefined;
  const o = await tx.order.findFirst({
    where: { id: req.orderId, businessId: req.businessId },
    select: { customerId: true, currency: true },
  });
  const credited = await creditReturnToWalletTx(tx, {
    businessId: req.businessId,
    customerId: o?.customerId ?? null,
    returnId: req.returnId,
    orderId: req.orderId,
    amount: walletAmount,
    currency: o?.currency ?? '',
    staffId: req.staffId,
  });
  return credited.balanceAfter;
}

/** Σ the plan's steps that go to the wallet. */
function planWalletAmount(plan: ReturnStep[]): number {
  return roundMoney(
    plan
      .filter((p) => p.method === STORE_CREDIT_TENDER)
      .reduce((s, p) => s + p.amount, 0),
  );
}

/**
 * Give back a return's server-computed value: spread over the order's
 * payments largest holding first, one completed refund per payment touched,
 * and ONE GST credit note for the whole return on the first of them (QA-F1
 * RCP-5; `applyRefund`, the note series of the FY the return falls in);
 * cash refunds leave the drawer; the returned lines' stock goes back
 * (sourced by the return, so it never posts twice); loyalty and coupons
 * settle once. All in `tx`, under the caller's order lock. Gateway payments
 * can't be refunded here (the gateway call can't run inside the
 * transaction): 422 `RETURN_GATEWAY_REFUND_UNSUPPORTED`, unless the money
 * goes back in cash or another way.
 */
export async function refundReturnTx(
  deps: ReturnRefundDeps,
  tx: Tx,
  req: ReturnRefundRequest,
): Promise<ReturnRefundOutcome> {
  const payments = await returnPayments(tx, req);
  const plan = await planReturnRefund(tx, req, payments);
  await assertWalletCustomer(tx, req, plan);
  await preLockReturnStoredValueTx(tx, {
    businessId: req.businessId,
    orderId: req.orderId,
    plan,
  });
  const totals = await runReturnSteps(deps, tx, req, plan);
  const walletBalanceAfter = await creditReturnWallet(
    tx,
    req,
    totals.walletAmount,
  );
  // Back on the shelf, keyed by the return: lines with no stock item, or
  // with stock an earlier refund already put back, are skipped and audited
  // (the return itself stands: damaged goods are returned too).
  const stockStates = await postRestock(deps.restock, tx, {
    businessId: req.businessId,
    orderId: req.orderId,
    orderNumber: req.order.orderNumber,
    refundId: req.returnId,
    requests: req.restock,
    performedById: req.staffId,
    lenient: true,
  });
  await deps.settlePromotions(tx, {
    businessId: req.businessId,
    order: req.order,
    orderPaymentStatus: totals.orderPaymentStatus,
  });
  return {
    refunds: totals.refunds,
    orderPaymentStatus: totals.orderPaymentStatus,
    ...(totals.drawerRecorded !== undefined && {
      drawerRecorded: totals.drawerRecorded,
    }),
    cashForNonCash: plan.find((p) => p.cashForNonCash)?.payment.method ?? null,
    stockStates,
    creditAmount: totals.creditAmount,
    ...walletFields(plan, totals, walletBalanceAfter),
  };
}

/**
 * The return's wallet figures. CH-FX3: `walletAmount` (all of it that went
 * to a wallet, restored wallet payments included) and, beside the
 * customer's balance after, `walletCreditedAmount` (what was credited to
 * that wallet as the return's line), so the two are never read as one.
 */
function walletFields(
  plan: ReturnStep[],
  totals: ReturnTotals,
  walletBalanceAfter: number | undefined,
) {
  return {
    walletAmount: planWalletAmount(plan),
    ...(walletBalanceAfter !== undefined && {
      walletCreditedAmount: totals.walletAmount,
      walletBalanceAfter,
    }),
  };
}
