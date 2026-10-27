import { createHash, randomBytes } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  GIFT_VOUCHER_TENDER,
  STORE_CREDIT_TENDER,
  normalizeVoucherCode,
  voucherCodeFromBytes,
} from '@ocopus/domain';

/**
 * RX-48: store credit wallets and gift vouchers, the money core (retail-erp-
 * plan §6 lane T; `@ocopus/domain` stored-value.ts has the vocabulary).
 *
 * Every balance change happens inside the caller's transaction, under the
 * row lock of the wallet or voucher (`FOR UPDATE`, scoped by business), and
 * writes exactly one entry row with the balance after it. The lock order,
 * shared with every money writer, is: order → customer (on account) →
 * wallet → voucher → cash drawer. A conditional update (`balance >= amount`)
 * and the table CHECKs (balance ≥ 0, a voucher ≤ its face value) are the
 * last line of defence against a double spend.
 *
 * Voucher codes: 70 random bits + a check symbol, shown once. Only
 * `sha256("luna-gv-v1:" + businessId + ":" + code)` is stored: a code from
 * another business never matches, and the hash doesn't depend on a key that
 * rotates. With 70 bits an offline guess of a leaked hash is out of reach,
 * and online guesses are throttled per user (`VOUCHER_LOOKUP_THROTTLE`).
 */

type Tx = Prisma.TransactionClient;

const round2 = (n: number) => Math.round(n * 100) / 100;
export const moneyOf = (v: unknown): number => round2(Number(v ?? 0));

// ── Codes ─────────────────────────────────────────────────────────────

/** A fresh voucher code (canonical 15 symbols) from the CSPRNG. */
export function newVoucherCode(): string {
  return voucherCodeFromBytes(randomBytes(16));
}

/** The stored hash of a canonical code within one business. */
export function hashVoucherCode(businessId: string, code: string): string {
  return createHash('sha256')
    .update(`luna-gv-v1:${businessId}:${code}`)
    .digest('hex');
}

/** What was typed → its hash, or 400 `VOUCHER_CODE_INVALID` on a typo. */
export function voucherHashOf(businessId: string, typed: unknown): string {
  const code = normalizeVoucherCode(typeof typed === 'string' ? typed : null);
  if (!code) {
    throw new BadRequestException({
      code: 'VOUCHER_CODE_INVALID',
      message:
        'That isn’t a voucher code. Check the 15 letters and digits on the voucher.',
    });
  }
  return hashVoucherCode(businessId, code);
}

/**
 * A request body as its idempotency fingerprint sees it: every voucher code
 * swapped for its salted hash (a typo for a fixed marker), so the stored
 * fingerprint is never another unsalted hash of a bearer code. Works on a
 * payment body (`voucherCode`) and an order body (`settle.payments[]`).
 */
export function withoutVoucherCodes<T>(businessId: string, body: T): T {
  const swap = (code: unknown) => {
    const c = normalizeVoucherCode(typeof code === 'string' ? code : null);
    return c ? `h:${hashVoucherCode(businessId, c)}` : 'h:invalid';
  };
  const b = body as unknown as {
    voucherCode?: unknown;
    settle?: { payments?: Array<{ voucherCode?: unknown }> };
  };
  let out = body;
  if (b && typeof b === 'object' && b.voucherCode) {
    out = { ...out, voucherCode: swap(b.voucherCode) } as T;
  }
  const payments = b?.settle?.payments;
  if (Array.isArray(payments) && payments.some((t) => t?.voucherCode)) {
    out = {
      ...out,
      settle: {
        ...b.settle,
        payments: payments.map((t) =>
          t?.voucherCode ? { ...t, voucherCode: swap(t.voucherCode) } : t,
        ),
      },
    } as T;
  }
  return out;
}

// ── Refusals ──────────────────────────────────────────────────────────

export function walletOfflineRefused(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'WALLET_OFFLINE_NOT_ALLOWED',
    message:
      'Store credit is checked by the server. Take another payment, or try again once this device is online.',
  });
}

export function voucherOfflineRefused(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'VOUCHER_OFFLINE_NOT_ALLOWED',
    message:
      'Gift vouchers are checked by the server. Take another payment, or try again once this device is online.',
  });
}

export function walletCustomerRequired(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'WALLET_CUSTOMER_REQUIRED',
    message: 'Add the customer to this bill to use their store credit.',
  });
}

export function walletNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'WALLET_NOT_FOUND',
    message: 'No customer with that id in this business.',
  });
}

export function voucherNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'VOUCHER_NOT_FOUND',
    message: 'No gift voucher here has that code.',
  });
}

/** Whole paise only: the entry and the payment row must agree to the paisa. */
export function isWholePaise(amount: unknown): boolean {
  return (
    typeof amount === 'number' &&
    Number.isFinite(amount) &&
    Math.abs(Math.round(amount * 100) - amount * 100) < 1e-6
  );
}

/**
 * A stored-value tender's shape (before any lock): whole paise, no tip, cash
 * handed over or split share; a voucher names its code and nothing else
 * may; online only. Called for every tender: a no-op for other methods,
 * except that a voucher code on another method is refused.
 */
export function assertStoredValueTenderShape(
  t: {
    method: string;
    amount?: number;
    voucherCode?: string | null;
    tipAmount?: number | null;
    cashReceived?: number | null;
    split?: unknown;
  },
  offline?: unknown,
): void {
  if (t.method !== GIFT_VOUCHER_TENDER && t.voucherCode) {
    throw new BadRequestException({
      code: 'VOUCHER_TENDER_INVALID',
      message: 'A voucher code belongs to a gift voucher payment.',
    });
  }
  const wallet = t.method === STORE_CREDIT_TENDER;
  const voucher = t.method === GIFT_VOUCHER_TENDER;
  if (!wallet && !voucher) return;
  if (offline) throw wallet ? walletOfflineRefused() : voucherOfflineRefused();
  const code = wallet ? 'WALLET_TENDER_INVALID' : 'VOUCHER_TENDER_INVALID';
  if (voucher && !t.voucherCode) {
    throw new BadRequestException({
      code,
      message: 'Scan or type the voucher code to pay with it.',
    });
  }
  if (t.amount !== undefined && !isWholePaise(t.amount)) {
    throw new BadRequestException({
      code,
      message: 'A store credit or voucher payment is in whole paise.',
    });
  }
  if ((t.tipAmount ?? 0) > 0 || (t.cashReceived ?? 0) > 0 || t.split) {
    throw new BadRequestException({
      code,
      message:
        'A store credit or voucher payment carries no tip, cash or split share.',
    });
  }
}

// ── Wallet ────────────────────────────────────────────────────────────

export interface WalletRow {
  id: string;
  customer_id: string;
  currency: string;
  balance: Prisma.Decimal | string | number;
}

/**
 * Lock this customer's wallet, opening it (balance 0, the business
 * currency) when `open` and there is none. Null when the customer has no
 * wallet and `open` is false. The customer must be one of this business's
 * (checked by the caller, or by the composite FK on insert).
 */
export async function lockWallet(
  tx: Tx,
  p: {
    businessId: string;
    customerId: string;
    currency: string;
    open: boolean;
  },
): Promise<WalletRow | null> {
  if (p.open) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO customer_wallets (id, business_id, customer_id, currency, balance, created_at, updated_at)
      VALUES (gen_random_uuid()::text, ${p.businessId}, ${p.customerId}, ${p.currency}, 0, now(), now())
      ON CONFLICT (business_id, customer_id) DO NOTHING`);
  }
  const [row] = await tx.$queryRaw<WalletRow[]>(Prisma.sql`
    SELECT id, customer_id, currency, balance FROM customer_wallets
     WHERE business_id = ${p.businessId} AND customer_id = ${p.customerId}
       FOR UPDATE`);
  return row ?? null;
}

export interface WalletEntryWrite {
  businessId: string;
  wallet: WalletRow;
  /** Signed: positive = in, negative = out. */
  amount: number;
  kind:
    | 'top_up'
    | 'spend'
    | 'refund'
    | 'return_credit'
    | 'slip_transfer'
    | 'merge_in'
    | 'merge_out';
  method?: string | null;
  reference?: string | null;
  drawerSessionId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  orderId?: string | null;
  returnId?: string | null;
  sourceReturnId?: string | null;
  idempotencyKey?: string | null;
  requestHash?: string | null;
  createdBy?: string | null;
  id?: string;
  now?: Date;
}

/**
 * Move the locked wallet's balance by `amount` and record the entry. A
 * spend that the balance can't cover is 409 `WALLET_INSUFFICIENT` (and the
 * conditional update refuses it again). Returns the entry id and the
 * balance after.
 */
export async function moveWalletTx(
  tx: Tx,
  w: WalletEntryWrite,
): Promise<{ entryId: string; balanceAfter: number }> {
  const amount = round2(w.amount);
  const balance = moneyOf(w.wallet.balance);
  const after = round2(balance + amount);
  if (after < 0) {
    throw new ConflictException({
      code: 'WALLET_INSUFFICIENT',
      message:
        balance > 0.004
          ? `Only ${balance.toFixed(2)} of store credit is left.`
          : 'This customer has no store credit left.',
      details: { balance, requested: round2(-amount) },
    });
  }
  const updated = await tx.customerWallet.updateMany({
    where: {
      id: w.wallet.id,
      businessId: w.businessId,
      ...(amount < 0 && { balance: { gte: -amount } }),
    },
    data: { balance: after.toFixed(2) },
  });
  if (updated.count !== 1) {
    throw new ConflictException({
      code: 'WALLET_INSUFFICIENT',
      message: 'This customer has no store credit left.',
      details: { balance, requested: round2(-amount) },
    });
  }
  const entry = await tx.walletEntry.create({
    select: { id: true },
    data: {
      ...(w.id && { id: w.id }),
      businessId: w.businessId,
      walletId: w.wallet.id,
      customerId: w.wallet.customer_id,
      kind: w.kind,
      amount: amount.toFixed(2),
      balanceAfter: after.toFixed(2),
      currency: w.wallet.currency,
      method: w.method ?? null,
      reference: w.reference ?? null,
      drawerSessionId: w.drawerSessionId ?? null,
      paymentId: w.paymentId ?? null,
      refundId: w.refundId ?? null,
      orderId: w.orderId ?? null,
      returnId: w.returnId ?? null,
      sourceReturnId: w.sourceReturnId ?? null,
      idempotencyKey: w.idempotencyKey ?? null,
      requestHash: w.requestHash ?? null,
      createdBy: w.createdBy || null,
      ...(w.now && { createdAt: w.now }),
    },
  });
  // Keep the in-memory row current for a second move in this transaction.
  w.wallet.balance = after;
  return { entryId: entry.id, balanceAfter: after };
}

function assertWalletCurrency(wallet: WalletRow, currency: string): void {
  if (wallet.currency !== currency) {
    throw new UnprocessableEntityException({
      code: 'WALLET_CURRENCY_MISMATCH',
      message: `This customer's store credit is in ${wallet.currency}; the bill is in ${currency}.`,
      details: { walletCurrency: wallet.currency, currency },
    });
  }
}

/**
 * Spend store credit on a payment, inside the payment's transaction (after
 * the order's lock): lock the bill's customer's wallet, check it covers the
 * amount, take it off and record the spend.
 */
export async function spendWalletTx(
  tx: Tx,
  p: {
    businessId: string;
    customerId: string | null;
    paymentId: string;
    orderId: string;
    amount: number;
    currency: string;
    staffId?: string | null;
  },
): Promise<{ balanceAfter: number; walletId: string }> {
  if (!p.customerId) throw walletCustomerRequired();
  const wallet = await lockWallet(tx, {
    businessId: p.businessId,
    customerId: p.customerId,
    currency: p.currency,
    open: false,
  });
  if (!wallet || moneyOf(wallet.balance) <= 0.004) {
    throw new ConflictException({
      code: 'WALLET_INSUFFICIENT',
      message: 'This customer has no store credit.',
      details: { balance: 0, requested: round2(p.amount) },
    });
  }
  assertWalletCurrency(wallet, p.currency);
  const moved = await moveWalletTx(tx, {
    businessId: p.businessId,
    wallet,
    amount: -round2(p.amount),
    kind: 'spend',
    paymentId: p.paymentId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return { balanceAfter: moved.balanceAfter, walletId: wallet.id };
}

/**
 * Give store credit back to the wallet a payment spent it from (a refund of
 * a `store_credit` payment, refund method `store_credit`), never more than
 * the payment took less what earlier refunds already gave back.
 */
export async function restoreWalletTx(
  tx: Tx,
  p: {
    businessId: string;
    paymentId: string;
    refundId: string;
    orderId: string;
    amount: number;
    staffId?: string | null;
  },
): Promise<{ balanceAfter: number }> {
  const entries = await tx.walletEntry.findMany({
    where: { businessId: p.businessId, paymentId: p.paymentId },
    select: { kind: true, amount: true, customerId: true, currency: true },
  });
  const spend = entries.find((e) => e.kind === 'spend');
  if (!spend) throw walletNotFound();
  const spent = -moneyOf(spend.amount);
  const back = entries
    .filter((e) => e.kind === 'refund')
    .reduce((s, e) => s + moneyOf(e.amount), 0);
  const amount = round2(p.amount);
  if (amount > round2(spent - back) + 0.001) {
    throw new ConflictException({
      code: 'WALLET_INSUFFICIENT',
      message: 'More than this payment took from the store credit.',
      details: { balance: round2(spent - back), requested: amount },
    });
  }
  // A customer merged away since: the credit goes to the one they were
  // merged into (their wallet took the balance; a merged customer's wallet
  // can never be spent again).
  const owner = await walletOwnerOf(tx, p.businessId, spend.customerId);
  const wallet = await lockWallet(tx, {
    businessId: p.businessId,
    customerId: owner,
    currency: spend.currency,
    open: true,
  });
  if (!wallet) throw walletNotFound();
  const moved = await moveWalletTx(tx, {
    businessId: p.businessId,
    wallet,
    amount,
    kind: 'refund',
    paymentId: p.paymentId,
    refundId: p.refundId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return { balanceAfter: moved.balanceAfter };
}

/**
 * The customer whose wallet holds what was this customer's: the customer
 * themselves, or (merged) the one they were merged into, followed to the end
 * of a chain of merges. Scoped by business. Read only (the wallet lock that
 * follows serialises the balance).
 */
export async function walletOwnerOf(
  tx: Tx,
  businessId: string,
  customerId: string,
): Promise<string> {
  let id = customerId;
  for (let hop = 0; hop < 8; hop++) {
    const [row] = await tx.$queryRaw<
      Array<{ status: string; merged_into_id: string | null }>
    >(Prisma.sql`
      SELECT status, merged_into_id FROM customers
       WHERE business_id = ${businessId} AND id = ${id}`);
    if (!row || row.status !== 'merged' || !row.merged_into_id) return id;
    id = row.merged_into_id;
  }
  return id;
}

/**
 * A refund of another tender settled to the bill's customer's store credit
 * (RX-48: a `gift_voucher` payment whose voucher can't take it back, given
 * to the customer's wallet instead). The refund's own checks cap the amount
 * at what the payment still holds.
 */
export async function creditRefundToWalletTx(
  tx: Tx,
  p: {
    businessId: string;
    customerId: string | null;
    paymentId: string;
    refundId: string;
    orderId: string;
    amount: number;
    currency: string;
    staffId?: string | null;
  },
): Promise<{ balanceAfter: number }> {
  if (!p.customerId) throw walletCustomerRequired();
  const owner = await walletOwnerOf(tx, p.businessId, p.customerId);
  const wallet = await lockWallet(tx, {
    businessId: p.businessId,
    customerId: owner,
    currency: p.currency,
    open: true,
  });
  if (!wallet) throw walletNotFound();
  assertWalletCurrency(wallet, p.currency);
  const moved = await moveWalletTx(tx, {
    businessId: p.businessId,
    wallet,
    amount: round2(p.amount),
    kind: 'refund',
    paymentId: p.paymentId,
    refundId: p.refundId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return { balanceAfter: moved.balanceAfter };
}

/**
 * A return settled to the wallet: credit the bill's customer (opening their
 * wallet when they have none). Inside the return's transaction.
 */
export async function creditReturnToWalletTx(
  tx: Tx,
  p: {
    businessId: string;
    customerId: string | null;
    returnId: string;
    orderId: string;
    amount: number;
    currency: string;
    staffId?: string | null;
  },
): Promise<{ balanceAfter: number; walletId: string }> {
  if (!p.customerId) throw walletCustomerRequired();
  const owner = await walletOwnerOf(tx, p.businessId, p.customerId);
  const wallet = await lockWallet(tx, {
    businessId: p.businessId,
    customerId: owner,
    currency: p.currency,
    open: true,
  });
  if (!wallet) throw walletNotFound();
  assertWalletCurrency(wallet, p.currency);
  const moved = await moveWalletTx(tx, {
    businessId: p.businessId,
    wallet,
    amount: round2(p.amount),
    kind: 'return_credit',
    returnId: p.returnId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return { balanceAfter: moved.balanceAfter, walletId: wallet.id };
}

// ── Vouchers ──────────────────────────────────────────────────────────

export interface VoucherRow {
  id: string;
  number: number;
  currency: string;
  face_value: Prisma.Decimal | string | number;
  balance: Prisma.Decimal | string | number;
  status: string;
  expires_at: Date | null;
}

/** Lock a voucher by its code hash or id (scoped by business). */
export async function lockVoucher(
  tx: Tx,
  businessId: string,
  by: { codeHash: string } | { id: string },
): Promise<VoucherRow | null> {
  const where =
    'codeHash' in by
      ? Prisma.sql`code_hash = ${by.codeHash}`
      : Prisma.sql`id = ${by.id}`;
  const [row] = await tx.$queryRaw<VoucherRow[]>(Prisma.sql`
    SELECT id, number, currency, face_value, balance, status, expires_at
      FROM gift_vouchers
     WHERE business_id = ${businessId} AND ${where}
       FOR UPDATE`);
  return row ?? null;
}

/** Whether a voucher can be spent at `now`: active, not expired, has a balance. */
export function voucherSpendable(
  v: { status: string; balance: unknown; expires_at: Date | null },
  now: Date,
): boolean {
  return (
    v.status === 'active' &&
    moneyOf(v.balance) > 0.004 &&
    (v.expires_at === null || v.expires_at.getTime() > now.getTime())
  );
}

/** The refusal for spending `amount` of a locked voucher (pure). */
export function assertVoucherCovers(
  v: VoucherRow,
  p: { amount: number; currency: string; now: Date },
): void {
  if (v.status !== 'active') {
    throw new ConflictException({
      code: v.status === 'expired' ? 'VOUCHER_EXPIRED' : 'VOUCHER_NOT_ACTIVE',
      message:
        v.status === 'expired'
          ? 'This gift voucher has expired.'
          : v.status === 'replaced'
            ? 'This voucher was replaced by a new code. Use the new voucher.'
            : 'This gift voucher was cancelled.',
      details:
        v.status === 'expired'
          ? { expiresAt: v.expires_at?.toISOString() ?? null }
          : { status: v.status },
    });
  }
  if (v.expires_at && v.expires_at.getTime() <= p.now.getTime()) {
    throw new ConflictException({
      code: 'VOUCHER_EXPIRED',
      message: 'This gift voucher has expired.',
      details: { expiresAt: v.expires_at.toISOString() },
    });
  }
  if (v.currency !== p.currency) {
    throw new UnprocessableEntityException({
      code: 'VOUCHER_CURRENCY_MISMATCH',
      message: `This voucher is in ${v.currency}; the bill is in ${p.currency}.`,
      details: { voucherCurrency: v.currency, currency: p.currency },
    });
  }
  const balance = moneyOf(v.balance);
  if (round2(p.amount) > balance + 0.001) {
    throw new ConflictException({
      code: 'VOUCHER_INSUFFICIENT',
      message:
        balance > 0.004
          ? `Only ${balance.toFixed(2)} is left on this voucher.`
          : 'This voucher has been used up.',
      details: { balance, requested: round2(p.amount) },
    });
  }
}

/** Move a locked voucher's balance and record the entry. */
export async function moveVoucherTx(
  tx: Tx,
  p: {
    businessId: string;
    voucher: VoucherRow;
    amount: number;
    kind:
      | 'issue'
      | 'redeem'
      | 'refund'
      | 'void'
      | 'expire'
      | 'replace_out'
      | 'replace_in';
    paymentId?: string | null;
    refundId?: string | null;
    orderId?: string | null;
    createdBy?: string | null;
    /** The voucher row's other columns changed with this move (status…). */
    data?: Prisma.GiftVoucherUpdateManyMutationInput;
    /** The balance is written already (a new voucher's issue entry). */
    entryOnly?: boolean;
  },
): Promise<{ balanceAfter: number }> {
  const amount = round2(p.amount);
  const balance = p.entryOnly ? 0 : moneyOf(p.voucher.balance);
  const after = round2(balance + amount);
  if (after < 0 || after > moneyOf(p.voucher.face_value) + 0.001) {
    throw new ConflictException({
      code: 'VOUCHER_INSUFFICIENT',
      message: 'This voucher has been used up.',
      details: { balance, requested: round2(-amount) },
    });
  }
  if (!p.entryOnly) {
    const updated = await tx.giftVoucher.updateMany({
      where: {
        id: p.voucher.id,
        businessId: p.businessId,
        ...(amount < 0 && { balance: { gte: -amount } }),
      },
      data: { balance: after.toFixed(2), ...(p.data ?? {}) },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        code: 'VOUCHER_INSUFFICIENT',
        message: 'This voucher has been used up.',
        details: { balance, requested: round2(-amount) },
      });
    }
  }
  await tx.giftVoucherEntry.create({
    select: { id: true },
    data: {
      businessId: p.businessId,
      voucherId: p.voucher.id,
      kind: p.kind,
      amount: amount.toFixed(2),
      balanceAfter: after.toFixed(2),
      paymentId: p.paymentId ?? null,
      refundId: p.refundId ?? null,
      orderId: p.orderId ?? null,
      createdBy: p.createdBy || null,
    },
  });
  p.voucher.balance = after;
  return { balanceAfter: after };
}

/**
 * Spend `amount` of the voucher whose code was typed, inside the payment's
 * transaction (after the order's lock and any wallet lock).
 */
export async function redeemVoucherTx(
  tx: Tx,
  p: {
    businessId: string;
    voucherCode: string;
    paymentId: string;
    orderId: string;
    amount: number;
    currency: string;
    staffId?: string | null;
    now?: Date;
  },
): Promise<{ voucherId: string; number: number; balanceAfter: number }> {
  const codeHash = voucherHashOf(p.businessId, p.voucherCode);
  const voucher = await lockVoucher(tx, p.businessId, { codeHash });
  if (!voucher) throw voucherNotFound();
  assertVoucherCovers(voucher, {
    amount: p.amount,
    currency: p.currency,
    now: p.now ?? new Date(),
  });
  const moved = await moveVoucherTx(tx, {
    businessId: p.businessId,
    voucher,
    amount: -round2(p.amount),
    kind: 'redeem',
    paymentId: p.paymentId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return {
    voucherId: voucher.id,
    number: voucher.number,
    balanceAfter: moved.balanceAfter,
  };
}

/**
 * Give a refunded `gift_voucher` payment back to its voucher (refund method
 * `gift_voucher`), never more than it took less earlier refunds. A voucher
 * that closed since (voided, replaced) or is past its expiry can't take it
 * back (the sweep would forfeit it at once): 409 `VOUCHER_NOT_ACTIVE`. Refund
 * that payment to the bill's customer's store credit instead (refund method
 * `store_credit`, `creditRefundToWalletTx`), or, in a return, as exchange
 * credit: never silently into a closed voucher, never as money.
 */
export async function restoreVoucherTx(
  tx: Tx,
  p: {
    businessId: string;
    paymentId: string;
    refundId: string;
    orderId: string;
    amount: number;
    staffId?: string | null;
    now?: Date;
  },
): Promise<{ voucherId: string; balanceAfter: number }> {
  const entries = await tx.giftVoucherEntry.findMany({
    where: { businessId: p.businessId, paymentId: p.paymentId },
    select: { kind: true, amount: true, voucherId: true },
  });
  const spend = entries.find((e) => e.kind === 'redeem');
  if (!spend) throw voucherNotFound();
  const spent = -moneyOf(spend.amount);
  const back = entries
    .filter((e) => e.kind === 'refund')
    .reduce((s, e) => s + moneyOf(e.amount), 0);
  const amount = round2(p.amount);
  if (amount > round2(spent - back) + 0.001) {
    throw new ConflictException({
      code: 'VOUCHER_INSUFFICIENT',
      message: 'More than this payment took from the voucher.',
      details: { balance: round2(spent - back), requested: amount },
    });
  }
  const voucher = await lockVoucher(tx, p.businessId, { id: spend.voucherId });
  if (!voucher) throw voucherNotFound();
  const now = p.now ?? new Date();
  if (
    voucher.status !== 'active' ||
    (voucher.expires_at && voucher.expires_at.getTime() <= now.getTime())
  ) {
    throw new ConflictException({
      code: 'VOUCHER_NOT_ACTIVE',
      message:
        'The voucher this was paid with is closed or expired, so it can’t take the money back. Give it to the customer’s store credit instead.',
      details: { status: voucher.status },
    });
  }
  const moved = await moveVoucherTx(tx, {
    businessId: p.businessId,
    voucher,
    amount,
    kind: 'refund',
    paymentId: p.paymentId,
    refundId: p.refundId,
    orderId: p.orderId,
    createdBy: p.staffId,
  });
  return { voucherId: voucher.id, balanceAfter: moved.balanceAfter };
}
