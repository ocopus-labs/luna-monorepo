import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Order, Payment } from '@prisma/client';
import {
  generatePaymentNumber,
  isUniqueViolation,
  uniqueIndexOf,
} from 'src/lib/common';
// From its file, not the barrel: specs stub 'src/lib/common'.
import {
  assertSameRequest as assertSamePaymentRequest,
  requestFingerprint as paymentFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { tipFromRequest } from 'src/lib/payments';
import {
  assertStoredValueTenderShape,
  withoutVoucherCodes,
} from 'src/lib/stored-value';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { DrawerWarning } from 'src/modules/cash-drawer';
import type { PrismaService } from 'src/modules/prisma';
import type { CreatePaymentDto } from '../dto';
import type {
  ApplyPaymentInput,
  PaymentRequestContext,
  PaymentTxDeps,
  PaymentTxOutcome,
} from './payment-tx.types';
import { assertPayable } from './payability';
import { isOfflineMoney } from './offline-tender';
import { assertManualMethod } from './tender-rules';
import { assertCreditTender } from './return-credit-tender';
import { assertOnAccountTender } from './on-account-tender';
import { assertDrawerReadyForCash, cashChangeFor } from './cash-tender';
import { IdempotentReplay, applyPaymentTx } from './apply-payment-tx';

/** The database reads and the transaction `createPayment` runs. */
export type PaymentDb = Pick<
  PrismaService,
  'payment' | 'order' | '$transaction'
>;

/** What `createPayment` needs from the facade. */
export interface CreatePaymentDeps {
  prisma: PaymentDb;
  tx: PaymentTxDeps;
  /** BE-ORD-03: tell open order screens, after the write committed. */
  notifyPayment: (businessId: BusinessId, orderId: OrderId) => void;
  /** The cashier's warning for cash that reached no drawer (never throws). */
  drawerWarningFor: (
    businessId: BusinessId,
    drawerRecorded: boolean | undefined,
  ) => Promise<DrawerWarning | undefined>;
}

/** One `POST …/payments` request. */
export interface CreatePaymentRequest {
  businessId: BusinessId;
  staffId: UserId;
  dto: CreatePaymentDto;
  context?: PaymentRequestContext;
  /**
   * OFF-03a: a payment replayed from a device (built by the sync endpoint
   * from a verified command, never from a body): the device's payment id,
   * its capture time, the per-device cash cap, and the `sync_commands` row
   * written in the payment transaction.
   */
  offline?: OfflineContext;
}

/** OFF-03a: a client-minted payment id already taken (deliberately generic). */
export function offlineIdConflict(): ConflictException {
  return new ConflictException({
    code: 'OFFLINE_ID_CONFLICT',
    message: 'This id is already in use. Record the payment again.',
  });
}

function duplicatePayment(): ConflictException {
  return new ConflictException(
    'Duplicate payment: this request has already been processed',
  );
}

/** A request already answered: replayed (or refused), never written again. */
class AnsweredPayment extends Error {
  constructor(readonly response: unknown) {
    super('payment already answered');
  }
}

/** The payment a key already recorded, if any. */
function paymentByKey(
  db: PaymentDb,
  businessId: BusinessId,
  idempotencyKey: string,
): Promise<Payment | null> {
  return db.payment.findFirst({
    where: {
      businessId,
      idempotencyKey,
    },
  });
}

/** Change kept on a stored receipt (0 when none). */
function storedChange(payment: Payment): number {
  return Number((payment.receipt as { change?: unknown } | null)?.change ?? 0);
}

/**
 * The answer to a retried payment (F2): the payment the key recorded and
 * the order's balance now, flagged `idempotentReplay`. A key reused with a
 * different body is a 409 `IDEMPOTENCY_KEY_REUSED` (rows from before the
 * fingerprint existed are accepted). Nothing is written: no second drawer
 * entry, no second invoice number.
 */
export async function replayPayment(
  db: PaymentDb,
  businessId: BusinessId,
  payment: Payment & { idempotencyHash?: string | null },
  fingerprint: string,
) {
  // A row from before fingerprints (no hash) or a deleted payment can't
  // prove the retry is the same request: refuse as before (409), so an old
  // key can't read back someone else's payment (its contact details).
  if (!payment.idempotencyHash || payment.deletedAt) {
    throw duplicatePayment();
  }
  assertSamePaymentRequest(payment.idempotencyHash, fingerprint);
  const order = await db.order.findFirst({
    where: { id: payment.orderId, businessId },
    select: { paymentStatus: true, balanceDue: true },
  });
  const change = storedChange(payment);
  return {
    message: 'Payment processed successfully',
    payment,
    change: change > 0 ? change : undefined,
    orderPaymentStatus: order?.paymentStatus ?? 'paid',
    remainingBalance: Number(order?.balanceDue ?? 0),
    idempotentReplay: true as const,
  };
}

/**
 * The unique constraints that mean "this request (or this client-minted id)
 * was already written": the `(businessId, idempotencyKey)` /
 * `(businessId, clientKey)` keys and the primary key (an offline device's
 * own id). Matched on the index name adapter-pg reports
 * (`payments_business_id_idempotency_key_key`, `payments_pkey`) or a
 * `target` field list.
 */
const REQUEST_KEY_CONSTRAINT = /idempotency_?key|client_?key|_pkey\b|"id"/i;

/**
 * CH-6b: the tables whose request keys this path writes: a payment, a
 * refund, an offline command. An `idempotency_key` index on any other table
 * (an order, a round) is someone else's key, never "this payment was
 * already processed".
 */
const REQUEST_KEY_INDEX =
  /^(payments|refunds|sync_commands)_(\w+_(idempotency_key|client_key)_key|pkey)$/;

/** The legacy `target` shape names the model, when it names one. */
const REQUEST_KEY_MODELS = new Set(['Payment', 'Refund', 'SyncCommand']);

function legacyRequestKey(meta: { modelName?: unknown; target?: unknown }) {
  const model = meta.modelName;
  if (model !== undefined) {
    if (typeof model !== 'string' || !REQUEST_KEY_MODELS.has(model)) {
      return false;
    }
  }
  return REQUEST_KEY_CONSTRAINT.test(JSON.stringify(meta.target ?? null));
}

/**
 * True when a write failed because a concurrent/retried request already
 * inserted a row with the same key. This is the authoritative duplicate
 * guard; the pre-check `findFirst` only catches the common serial-retry case.
 * CH-FX1: only those constraints: a clash on any other unique column (a
 * payment or invoice number) is a real failure, rethrown as is (nothing was
 * written; the client's retry with the same key goes through), never a 409
 * "already processed". CH-6b: and only on the payments, refunds and
 * sync_commands tables.
 */
export function isIdempotencyConflict(error: unknown): boolean {
  if (!isUniqueViolation(error)) return false;
  const index = uniqueIndexOf(error);
  if (index) return REQUEST_KEY_INDEX.test(index);
  return legacyRequestKey((error as { meta?: object }).meta ?? {});
}

/** A request, its fingerprint and how offline money lands (pre-tx). */
interface PaymentAttempt extends CreatePaymentRequest {
  fingerprint: string;
  offlineMoney: boolean;
}

/**
 * Idempotent retry (offline-write-brief F2, OFF-03a): a key already used
 * replays the payment it recorded, as order creation does; the same key
 * with another body is a 409 IDEMPOTENCY_KEY_REUSED. The fast path for
 * serial retries; the DB unique constraint on (businessId, idempotencyKey)
 * is the authoritative guard against concurrent sends — see
 * {@link runPaymentTx}. OFF-03a: a client-minted payment id (UUIDv7) is the
 * primary key on the sync path; taken already (anywhere) is one generic
 * answer.
 */
async function replayKnownKey(
  db: PaymentDb,
  at: PaymentAttempt,
): Promise<void> {
  const existing = await paymentByKey(db, at.businessId, at.dto.idempotencyKey);
  if (existing) {
    throw new AnsweredPayment(
      await replayPayment(db, at.businessId, existing, at.fingerprint),
    );
  }
  const paymentId = at.offline?.fields.paymentId;
  if (!paymentId) return;
  const taken = await db.payment.findUnique({
    where: { id: paymentId },
    select: { id: true },
  });
  if (taken) throw offlineIdConflict();
}

/**
 * Fast-path validation on a plain read; re-validated under the row lock.
 * OFF-03a/OFF-06: money a till took offline is always recorded (never
 * refused for the balance). QA-5: the same key committed between the key
 * check and this read (a rider's queue resending) is replayed, not refused.
 */
async function assertPreviewPayable(
  db: PaymentDb,
  at: PaymentAttempt,
): Promise<void> {
  const preview: Order | null = await db.order.findFirst({
    where: { id: at.dto.orderId, businessId: at.businessId, deletedAt: null },
  });
  if (!preview) {
    throw new NotFoundException('Order not found');
  }
  if (at.offlineMoney) return;
  try {
    assertPayable(preview, at.dto.amount);
  } catch (refusal) {
    const committed = await paymentByKey(
      db,
      at.businessId,
      at.dto.idempotencyKey,
    );
    if (!committed) throw refusal;
    throw new AnsweredPayment(
      await replayPayment(db, at.businessId, committed, at.fingerprint),
    );
  }
}

/** The tender rules every manual payment passes before its transaction. */
function assertTenderAllowed(
  dto: CreatePaymentDto,
  offline: OfflineContext | undefined,
): void {
  assertManualMethod(dto.method);
  assertCreditTender(dto, offline);
  assertOnAccountTender(dto, offline);
  // RX-48: store credit and vouchers are server-held, whole paise, no tip.
  assertStoredValueTenderShape(dto, offline);
}

/**
 * QA P0-3: cash taken online needs an open drawer (fast path; the
 * transaction re-checks under the drawer lock). QA-5: a rider's cash is
 * money already taken: never refused here.
 */
async function assertCashHasDrawer(
  deps: CreatePaymentDeps,
  at: PaymentAttempt,
): Promise<void> {
  if (at.dto.method !== 'cash') return;
  if (at.offline || at.context?.riderCollection) return;
  await assertDrawerReadyForCash(deps.tx.cashDrawer, {
    businessId: at.businessId,
    lateCash: at.dto.lateCash,
    context: at.context,
  });
}

/**
 * The payment's transaction. A key that committed while this one waited
 * for the order lock is replayed; a P2002 on the key means a concurrent
 * send won the race: replay the winner's payment (or 409 when the bodies
 * differ).
 */
async function runPaymentTx(
  deps: CreatePaymentDeps,
  at: PaymentAttempt,
  input: ApplyPaymentInput,
): Promise<PaymentTxOutcome> {
  try {
    return await deps.prisma.$transaction((tx) =>
      applyPaymentTx(deps.tx, tx, input),
    );
  } catch (error) {
    throw await answerFailedTx(deps.prisma, at, error);
  }
}

async function answerFailedTx(
  db: PaymentDb,
  at: PaymentAttempt,
  error: unknown,
): Promise<unknown> {
  if (error instanceof IdempotentReplay) {
    return new AnsweredPayment(
      await replayPayment(db, at.businessId, error.payment, at.fingerprint),
    );
  }
  if (!isIdempotencyConflict(error)) return error;
  const winner = await paymentByKey(db, at.businessId, at.dto.idempotencyKey);
  if (winner) {
    return new AnsweredPayment(
      await replayPayment(db, at.businessId, winner, at.fingerprint),
    );
  }
  return at.offline ? offlineIdConflict() : duplicatePayment();
}

/** The new payment's answer (`POST …/payments`). */
function paymentResponse(
  outcome: PaymentTxOutcome,
  change: number,
  drawerWarning: DrawerWarning | undefined,
) {
  return {
    message: 'Payment processed successfully',
    payment: outcome.payment,
    change: change > 0 ? change : undefined,
    orderPaymentStatus: outcome.newPaymentStatus,
    remainingBalance: outcome.newBalance,
    ...(outcome.drawerRecorded !== undefined && {
      drawerRecorded: outcome.drawerRecorded,
    }),
    // QA P0-3: a manager's cash recorded late into the last session.
    ...(outcome.lateCashSessionId && {
      lateCash: { sessionId: outcome.lateCashSessionId },
    }),
    ...(drawerWarning && { drawerWarning }),
  };
}

/** Everything before the transaction; the transaction input. */
async function preparePayment(
  deps: CreatePaymentDeps,
  at: PaymentAttempt,
): Promise<ApplyPaymentInput> {
  const { businessId, staffId, dto, context, offline } = at;
  await replayKnownKey(deps.prisma, at);
  await assertPreviewPayable(deps.prisma, at);
  assertTenderAllowed(dto, offline);
  // QA P0-5: the tip rides beside the payment, never in `amount`.
  const tip = tipFromRequest(dto.tipAmount);
  const change = cashChangeFor(dto, tip);
  await assertCashHasDrawer(deps, at);
  return {
    businessId,
    staffId,
    dto,
    context,
    offline,
    fingerprint: at.fingerprint,
    paymentNumber: generatePaymentNumber(),
    change,
    tip,
    offlineMoney: at.offlineMoney,
    offlineCash: at.offlineMoney && dto.method === 'cash',
    paymentId: offline?.fields.paymentId,
    tender: offline?.tender,
  };
}

async function recordPayment(deps: CreatePaymentDeps, at: PaymentAttempt) {
  const input = await preparePayment(deps, at);
  const outcome = await runPaymentTx(deps, at, input);
  deps.notifyPayment(at.businessId, at.dto.orderId);
  const drawerWarning = await deps.drawerWarningFor(
    at.businessId,
    outcome.drawerRecorded,
  );
  return paymentResponse(outcome, input.change, drawerWarning);
}

/**
 * A manual payment (`POST …/payments`, a rider's collection, a synced
 * command): the shared prelude (idempotent replay, the order's balance,
 * the tender rules, cash change, the drawer), one transaction
 * ({@link applyPaymentTx}), then the money-changed event and the drawer
 * warning.
 */
export async function createPayment(
  deps: CreatePaymentDeps,
  req: CreatePaymentRequest,
) {
  // RX-48: never a plain hash of a voucher code in the fingerprint.
  const at: PaymentAttempt = {
    ...req,
    fingerprint: paymentFingerprint(
      withoutVoucherCodes(req.businessId, req.dto),
    ),
    offlineMoney: isOfflineMoney(req.offline, req.dto.method),
  };
  try {
    return await recordPayment(deps, at);
  } catch (error) {
    if (error instanceof AnsweredPayment) {
      return error.response as Awaited<ReturnType<typeof replayPayment>>;
    }
    throw error;
  }
}
