import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import {
  GIFT_VOUCHER_TENDER,
  OFFLINE_SYNC_TENDERS,
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
} from '@ocopus/domain';
import { generatePaymentNumber } from 'src/lib/common';
// From its file, not the barrel: specs stub 'src/lib/common'.
import { requestFingerprint as paymentFingerprint } from 'src/lib/common/utils/idempotency.util';
import { roundMoney, tipFromRequest } from 'src/lib/payments';
import { lockCustomerForCredit } from 'src/lib/receivables';
import {
  lockVoucher,
  lockWallet,
  voucherHashOf,
  withoutVoucherCodes,
} from 'src/lib/stored-value';
import type {
  InstantSaleSettle,
  InstantSaleTender,
  InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
import { RETURN_CREDIT_TENDER } from 'src/lib/orders/return-credit';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { PrismaService } from 'src/modules/prisma';
import type { CreatePaymentDto } from '../dto';
import type {
  CashDrawerPort,
  PaymentRequestContext,
  PaymentTxDeps,
  PaymentTxOutcome,
  Tx,
} from './payment-tx.types';
import { assertInstantSaleTender } from './instant-sale-tender';
import { assertDrawerReadyForCash } from './cash-tender';
import { applyPaymentTx } from './apply-payment-tx';
import { offlineIdConflict } from './create-payment';

/** ORD-3: an instant sale's checks before its transaction opens. */
export interface InstantSaleCheck {
  businessId: BusinessId;
  settle: InstantSaleSettle;
  context?: PaymentRequestContext;
  offline?: OfflineContext;
}

/** What the pre-transaction checks read. */
export interface InstantSaleCheckDeps {
  prisma: Pick<PrismaService, 'payment'>;
  cashDrawer: CashDrawerPort;
}

/** ORD-3: an instant sale's tenders, inside the order's create transaction. */
export interface InstantSaleRecord {
  businessId: BusinessId;
  staffId: UserId;
  orderId: OrderId;
  settle: InstantSaleSettle;
  context?: PaymentRequestContext;
  offline?: OfflineContext;
}

/** A tender method allowed once per sale, and its refusal. */
interface OncePerSale {
  method: string;
  code: string;
  message: string;
}

/**
 * ORD-5: one return credit per sale (two credit locks taken in tender order
 * could deadlock against a sale naming them the other way round). RX-48:
 * one wallet spend and one voucher per sale (each is locked once, before
 * any tender, in a fixed order).
 */
const ONCE_PER_SALE: readonly OncePerSale[] = [
  {
    method: RETURN_CREDIT_TENDER,
    code: 'RETURN_CREDIT_TENDER_INVALID',
    message: 'Take one return credit per sale.',
  },
  {
    method: STORE_CREDIT_TENDER,
    code: 'WALLET_TENDER_INVALID',
    message: 'Take store credit once per sale.',
  },
  {
    method: GIFT_VOUCHER_TENDER,
    code: 'VOUCHER_TENDER_INVALID',
    message: 'Take one gift voucher per sale.',
  },
];

function assertOncePerSale(tenders: readonly InstantSaleTender[]): void {
  for (const rule of ONCE_PER_SALE) {
    const n = tenders.filter((t) => (t.method as string) === rule.method);
    if (n.length > 1) {
      throw new BadRequestException({ code: rule.code, message: rule.message });
    }
  }
}

/** OFF-03a: a client-minted payment id must not be taken already. */
async function assertPaymentIdsFree(
  deps: InstantSaleCheckDeps,
  offline: OfflineContext | undefined,
): Promise<void> {
  const ids = offline?.fields.paymentIds ?? [];
  if (ids.length === 0) return;
  const taken = await deps.prisma.payment.findFirst({
    where: { id: { in: ids } },
    select: { id: true },
  });
  if (taken) throw offlineIdConflict();
}

/**
 * ORD-3: the instant sale's checks before its transaction opens: each
 * tender is a method staff may record (never a gateway or the app), cash
 * handed over covers its amount and tip, the offline-only card and UPI
 * details ride only an offline sync command, a client-minted payment id is
 * not taken, and (online) cash has a drawer to go into. The transaction
 * re-checks the balance under the order's lock.
 */
export async function prepareInstantSale(
  deps: InstantSaleCheckDeps,
  req: InstantSaleCheck,
): Promise<void> {
  const { businessId, settle, context, offline } = req;
  assertOncePerSale(settle.payments);
  for (const t of settle.payments) assertInstantSaleTender(t, offline);
  await assertPaymentIdsFree(deps, offline);
  // QA P0-3, as `createPayment`: cash taken online needs an open drawer
  // (a synced command is money already taken: never refused here).
  if (!offline && settle.payments.some((t) => t.method === 'cash')) {
    await assertDrawerReadyForCash(deps.cashDrawer, {
      businessId,
      lateCash: settle.lateCash,
      context,
    });
  }
}

/**
 * RX-31: an on-account tender locks the customer; take that lock before
 * any tender (a cash one locks the drawer), in the order a receipt into
 * the drawer takes them (customer, then drawer), so the two never deadlock.
 */
async function preLockCustomerTx(tx: Tx, r: InstantSaleRecord): Promise<void> {
  const onAccount = r.settle.payments.some(
    (t) => (t.method as string) === ON_ACCOUNT_TENDER,
  );
  if (!onAccount) return;
  const o = await tx.order.findFirst({
    where: { id: r.orderId, businessId: r.businessId },
    select: { customerId: true },
  });
  if (o?.customerId) {
    await lockCustomerForCredit(tx, r.businessId, o.customerId);
  }
}

/** RX-48: the customer's wallet, when a tender spends store credit. */
async function preLockWalletTx(tx: Tx, r: InstantSaleRecord): Promise<void> {
  if (!r.settle.payments.some((t) => t.method === STORE_CREDIT_TENDER)) {
    return;
  }
  const o = await tx.order.findFirst({
    where: { id: r.orderId, businessId: r.businessId },
    select: { customerId: true, currency: true },
  });
  if (o?.customerId) {
    await lockWallet(tx, {
      businessId: r.businessId,
      customerId: o.customerId,
      currency: o.currency,
      open: false,
    });
  }
}

/**
 * RX-48: an instant sale's wallet and voucher locks, taken before any
 * tender (order → customer → wallet → voucher → drawer). Nothing is
 * checked here: each tender checks its balance under the same lock.
 */
async function preLockStoredValueTx(
  tx: Tx,
  r: InstantSaleRecord,
): Promise<void> {
  await preLockWalletTx(tx, r);
  const voucher = r.settle.payments.find(
    (t) => t.method === GIFT_VOUCHER_TENDER,
  );
  if (voucher?.voucherCode) {
    await lockVoucher(tx, r.businessId, {
      codeHash: voucherHashOf(r.businessId, voucher.voucherCode),
    });
  }
}

/** Tender `i` as the payment request it records (`sale:<orderId>:<i>`). */
function tenderDto(
  r: InstantSaleRecord,
  t: InstantSaleTender,
  i: number,
): CreatePaymentDto {
  const lateCash = r.settle.lateCash;
  return {
    orderId: r.orderId,
    amount: t.amount,
    method: t.method,
    idempotencyKey: `sale:${r.orderId}:${i}`,
    ...(t.cashReceived !== undefined && { cashReceived: t.cashReceived }),
    ...(t.tipAmount !== undefined && { tipAmount: t.tipAmount }),
    ...(t.transactionReference && {
      transactionReference: t.transactionReference,
    }),
    ...(t.returnCreditId && { returnCreditId: t.returnCreditId }),
    ...(t.voucherCode && { voucherCode: t.voucherCode }),
    ...(lateCash !== undefined && { lateCash }),
  };
}

/** The change a cash tender hands back; refused when it falls short. */
function tenderChangeOf(t: InstantSaleTender, tip: number): number {
  const change =
    t.method === 'cash' && t.cashReceived
      ? roundMoney(t.cashReceived - t.amount - tip)
      : 0;
  if (change < 0) {
    throw new BadRequestException('Cash received is less than payment amount');
  }
  return change;
}

/** Money a device took offline (cash, card, UPI on a synced command). */
function isOfflineMoney(
  t: InstantSaleTender,
  offline: OfflineContext | undefined,
): boolean {
  return (
    !!offline &&
    !offline.online &&
    (OFFLINE_SYNC_TENDERS as readonly string[]).includes(t.method)
  );
}

/** OFF-06: the offline card terminal / UPI details a tender carries. */
function offlineTenderDetails(t: InstantSaleTender) {
  return {
    ...(t.cardLast4 && { cardLast4: t.cardLast4 }),
    ...(t.approvalCode && { approvalCode: t.approvalCode }),
    ...(t.upiReference && { upiReference: t.upiReference }),
  };
}

/** One tender through the same body as `createPayment`. */
async function recordTenderTx(
  deps: PaymentTxDeps,
  tx: Tx,
  r: InstantSaleRecord,
  tender: { t: InstantSaleTender; i: number; tip: number; change: number },
): Promise<PaymentTxOutcome> {
  const { t, i } = tender;
  const dto = tenderDto(r, t, i);
  const offlineMoney = isOfflineMoney(t, r.offline);
  return applyPaymentTx(deps, tx, {
    businessId: r.businessId,
    staffId: r.staffId,
    dto,
    context: r.context,
    offline: r.offline,
    fingerprint: paymentFingerprint(withoutVoucherCodes(r.businessId, dto)),
    paymentNumber: generatePaymentNumber(),
    change: tender.change,
    tip: tender.tip,
    offlineMoney,
    offlineCash: offlineMoney && t.method === 'cash',
    paymentId: r.offline?.fields.paymentIds?.[i],
    tender: offlineTenderDetails(t),
    embedded: true,
  });
}

/** Folds each tender's outcome into the sale's change and drawer facts. */
function addTender(
  sale: InstantSaleTenders,
  outcome: PaymentTxOutcome,
  change: number,
): void {
  sale.outcomes.push(outcome);
  sale.change = roundMoney(sale.change + change);
  if (outcome.drawerRecorded !== undefined) {
    sale.drawerRecorded =
      (sale.drawerRecorded ?? true) && outcome.drawerRecorded;
  }
  sale.lateCashSessionId ??= outcome.lateCashSessionId;
}

/** The sale's result, with the drawer facts only when cash was taken. */
function saleResult(sale: InstantSaleTenders): InstantSaleTenders {
  return {
    outcomes: sale.outcomes,
    change: sale.change,
    ...(sale.drawerRecorded !== undefined && {
      drawerRecorded: sale.drawerRecorded,
    }),
    ...(sale.lateCashSessionId && {
      lateCashSessionId: sale.lateCashSessionId,
    }),
  };
}

/**
 * ORD-3: record an instant sale's tenders **inside the order's create
 * transaction**, each through the same body as `createPayment`
 * ({@link applyPaymentTx}): re-validated against the locked order's
 * balance, cash into the open drawer (offline: the session open at
 * capture, late cash otherwise), the invoice number with the tender that
 * settles the bill (`invoicedAt` and `suppliedAt` stamped by
 * `invoicedAtStamp`/`supplyTimeStamp`), the rollup, the loyalty earn and
 * the audit rows. A failure rolls the whole sale back, order included.
 * Payment rows are keyed `sale:<orderId>:<n>`: the order's own idempotency
 * key guards a retry, so a replay never reaches here. The customer, wallet
 * and voucher locks come first (RX-31, RX-48), so they never deadlock
 * against the drawer's.
 */
export async function recordInstantSaleTx(
  deps: PaymentTxDeps,
  tx: Tx,
  r: InstantSaleRecord,
): Promise<InstantSaleTenders> {
  const sale: InstantSaleTenders = { outcomes: [], change: 0 };
  await preLockCustomerTx(tx, r);
  await preLockStoredValueTx(tx, r);
  for (const [i, t] of r.settle.payments.entries()) {
    const tip = tipFromRequest(t.tipAmount);
    const change = tenderChangeOf(t, tip);
    const outcome = await recordTenderTx(deps, tx, r, { t, i, tip, change });
    addTender(sale, outcome, change);
  }
  return saleResult(sale);
}
