import { NotFoundException } from '@nestjs/common';
import type { Order, Payment } from '@prisma/client';
import type {
  BusinessId,
  OrderId,
  PaymentId,
  SplitShare,
} from '@ocopus/domain';
import {
  assertNoArmedGatewayAttempt,
  lockOrderForPayment,
  roundMoney,
} from 'src/lib/payments';
import type { OnAccountOutcome } from 'src/lib/receivables';
import type { TaxDetails } from '../interfaces';
import type {
  ApplyPaymentInput,
  PaymentTxDeps,
  PaymentTxOutcome,
  Tx,
} from './payment-tx.types';
import { assertPayable } from './payability';
import {
  chargeOfflineCaps,
  landOfflineMoney,
  paymentVerification,
  type OfflineLanding,
  type PaymentVerification,
} from './offline-tender';
import { resolveSplitShare } from './split-share';
import { chargeOnAccountTender } from './on-account-tender';
import {
  spendStoredValueTender,
  type StoredValueOutcome,
} from './stored-value-tender';
import { redeemReturnCreditTender } from './return-credit-tender';
import { paymentRowData, taxDetailsFor } from './payment-row';
import { settleOrderForPayment } from './settle-order';
import { recordCashTender } from './cash-tender';

/**
 * QA-5 (money review): a concurrent send of the same key committed while this
 * one waited on the order lock; replay it instead of refusing for the
 * balance it already paid.
 */
export class IdempotentReplay extends Error {
  constructor(readonly payment: Payment) {
    super('idempotent replay');
  }
}

/**
 * Lock the order row, then re-read it inside the transaction. All balance
 * maths in the payment service runs on this fresh copy — never on a read
 * taken before the transaction — so concurrent payments serialise on the
 * lock.
 */
export async function lockAndReadOrder(
  tx: Tx,
  orderId: OrderId,
  businessId: BusinessId,
): Promise<Order> {
  const locked = await lockOrderForPayment(tx, orderId, businessId);
  const order = locked
    ? await tx.order.findFirst({
        where: { id: orderId, businessId, deletedAt: null },
      })
    : null;
  if (!order) throw new NotFoundException('Order not found');
  return order;
}

const isEmbedded = (a: ApplyPaymentInput): boolean => a.embedded === true;

/**
 * The shared prelude: lock and re-read the order; the same key committed
 * while we waited for the lock (a rider's queue resending after a timeout)
 * is replayed; OFF-06 (§4.1): the write-off of a re-priced bill commits
 * with the payment (same transaction, order already locked), re-read after.
 */
async function lockForPayment(tx: Tx, a: ApplyPaymentInput): Promise<Order> {
  const { businessId, dto, offline } = a;
  const order = await lockAndReadOrder(tx, dto.orderId, businessId);
  if (dto.idempotencyKey && !isEmbedded(a)) {
    const committed = await tx.payment.findFirst({
      where: {
        businessId,
        idempotencyKey: dto.idempotencyKey,
      },
    });
    if (committed) throw new IdempotentReplay(committed);
  }
  if (!offline?.beforePayment) return order;
  await offline.beforePayment(tx);
  return lockAndReadOrder(tx, dto.orderId, businessId);
}

/** How this payment lands on the locked bill (offline money never refused). */
function landOnBill(a: ApplyPaymentInput, order: Order): OfflineLanding {
  if (a.offlineMoney) return landOfflineMoney(a.offline, order, a.dto.amount);
  return {
    balanceDue: assertPayable(order, a.dto.amount),
    applied: a.dto.amount,
    touchOrder: true,
  };
}

/** The balance facts of a payment, on the locked order. */
interface BillFacts extends OfflineLanding {
  split: SplitShare | null;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
}

async function billFacts(
  tx: Tx,
  a: ApplyPaymentInput,
  order: Order,
): Promise<BillFacts> {
  const { businessId, dto, offline } = a;
  const landing = landOnBill(a, order);
  const split = await resolveSplitShare(tx, order, {
    businessId,
    orderId: dto.orderId,
    amount: dto.amount,
    split: dto.split,
    offline,
  });
  // A gateway charge that may have taken money guards the order
  // (BE-POS-06): don't let a second payment land on top of it.
  // ORD-3: an instant sale's order was created in this transaction: no
  // gateway attempt or self-report can be on it yet.
  if (!isEmbedded(a)) {
    await assertNoArmedGatewayAttempt(tx, businessId, dto.orderId);
  }
  const newBalance = roundMoney(landing.balanceDue - landing.applied);
  return {
    ...landing,
    split,
    newBalance,
    newPaymentStatus: newBalance <= 0 ? 'paid' : 'partial',
  };
}

/** The tenders that move value before the payment row is written. */
interface PreWriteTenders {
  onAccount: OnAccountOutcome | null;
  stored: StoredValueOutcome | null;
}

async function runPreWriteTenders(
  tx: Tx,
  a: ApplyPaymentInput,
  order: Order,
  newBalance: number,
): Promise<PreWriteTenders> {
  const { businessId, staffId, dto, context, offline } = a;
  const onAccount = await chargeOnAccountTender(tx, {
    businessId,
    orderId: dto.orderId,
    method: dto.method,
    amount: dto.amount,
    newBalance,
    order,
    context,
    offline,
  });
  const stored = await spendStoredValueTender(tx, {
    businessId,
    staffId,
    dto,
    customerId: order.customerId,
    currency: order.currency,
    offline,
  });
  return { onAccount, stored };
}

/** What a payment's tenders decided before its row is written. */
interface PaymentDraft {
  order: Order;
  bill: BillFacts;
  /** Copied from the order's pricing before any tender ran. */
  taxDetails: TaxDetails;
  verification: PaymentVerification;
  tenders: PreWriteTenders;
}

async function draftPayment(
  tx: Tx,
  a: ApplyPaymentInput,
): Promise<PaymentDraft> {
  const order = await lockForPayment(tx, a);
  const bill = await billFacts(tx, a, order);
  const taxDetails = taxDetailsFor(order.pricing);
  const verification = paymentVerification({
    method: a.dto.method,
    offlineMoney: a.offlineMoney,
    rider: a.context?.riderCollection,
    offline: a.offline,
  });
  const tenders = await runPreWriteTenders(tx, a, order, bill.newBalance);
  return { order, bill, verification, tenders, taxDetails };
}

/**
 * The payment transaction's body (`createPayment`): the shared prelude
 * (lock and re-read the order, replay a key committed meanwhile, the
 * balance and split checks), the tender handlers (on account, stored value,
 * the row, return credit), the shared epilogue (invoice, order update,
 * rollup, loyalty earn, audit row), cash into the drawer (offline: the
 * session open at capture) and the offline caps. ORD-3 runs it once per
 * tender of an instant sale inside the order's own create transaction
 * (`embedded`): the order is new there, so the idempotency, gateway-attempt
 * and self-report reads are skipped, and the offline command is committed
 * once by the create, not per tender.
 */
export async function applyPaymentTx(
  deps: PaymentTxDeps,
  tx: Tx,
  a: ApplyPaymentInput,
): Promise<PaymentTxOutcome> {
  const { businessId, staffId, dto, offline } = a;
  const draft = await draftPayment(tx, a);
  const { order, bill, verification, tenders } = draft;
  const payment = await tx.payment.create({
    data: paymentRowData({
      input: a,
      order,
      verification,
      taxDetails: draft.taxDetails,
      storedValuePaymentId: tenders.stored?.paymentId,
      storedValue: tenders.stored?.storedValue ?? null,
      split: bill.split,
    }),
  });
  const creditBalanceAfter = await redeemReturnCreditTender(tx, {
    businessId,
    staffId,
    dto,
    paymentId: payment.id,
    currency: order.currency,
    saleCustomerId: order.customerId,
    offline,
  });
  const invoiceNumber = await settleOrderForPayment(deps, tx, {
    input: a,
    order,
    payment,
    newBalance: bill.newBalance,
    newPaymentStatus: bill.newPaymentStatus,
    touchOrder: bill.touchOrder,
    split: bill.split,
    verification,
    onAccount: tenders.onAccount,
    storedValue: tenders.stored?.storedValue ?? null,
    creditBalanceAfter,
  });
  const cash = await recordCashTender(deps.cashDrawer, tx, {
    businessId,
    staffId,
    method: dto.method,
    orderId: dto.orderId,
    orderNumber: order.orderNumber,
    paymentId: payment.id,
    amount: dto.amount,
    tip: a.tip,
    lateCash: dto.lateCash,
    context: a.context,
    offline,
    offlineCash: a.offlineCash,
  });
  await finishOffline(tx, a, payment.id);
  return {
    payment,
    orderNumber: order.orderNumber,
    newBalance: bill.newBalance,
    newPaymentStatus: bill.newPaymentStatus,
    drawerRecorded: cash.drawerRecorded,
    lateCashSessionId: cash.lateCashSessionId,
    invoiceNumber,
  };
}

/**
 * Offline money counts against the device's caps; the sync command's row
 * commits with the payment (once by the create for an instant sale).
 */
async function finishOffline(
  tx: Tx,
  a: ApplyPaymentInput,
  paymentId: PaymentId,
): Promise<void> {
  const { offline, dto } = a;
  if (a.offlineMoney) {
    await chargeOfflineCaps(tx, offline, {
      businessId: a.businessId,
      method: dto.method,
      amount: dto.amount,
    });
  }
  if (offline && !isEmbedded(a)) {
    await offline.commit(tx, { orderId: dto.orderId, paymentId });
  }
}
