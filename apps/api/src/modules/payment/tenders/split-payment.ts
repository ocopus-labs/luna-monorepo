import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import type { Order, Payment } from '@prisma/client';
import { generatePaymentNumber, generateReceiptNumber } from 'src/lib/common';
import {
  assertNoArmedGatewayAttempt,
  roundMoney,
  sumMoney,
} from 'src/lib/payments';
import { sealContact } from 'src/lib/crypto';
import type { DrawerWarning } from 'src/modules/cash-drawer';
import type { PrismaService } from 'src/modules/prisma';
import type { CreateSplitPaymentDto, SplitPaymentItemDto } from '../dto';
import type {
  PaymentRequestContext,
  PaymentTxDeps,
  Tx,
} from './payment-tx.types';
import { assertPayable } from './payability';
import {
  assertDrawerReadyForCash,
  cashChangeOf,
  cashIntoDrawer,
} from './cash-tender';
import { taxDetailsFor } from './payment-row';
import type { TaxDetails } from '../interfaces';
import { lockAndReadOrder } from './apply-payment-tx';
import { assertSplitLegs, duplicateSplitPayment } from './split-payment-rules';
import { settleSplitOrder, type SplitSettlement } from './split-settle';

/** The database reads and the transaction a split payment runs. */
export type SplitPaymentDb = Pick<
  PrismaService,
  'payment' | 'order' | '$transaction'
>;

/** What `createSplitPayment` needs from the facade. */
export interface SplitPaymentDeps {
  prisma: SplitPaymentDb;
  tx: PaymentTxDeps;
  /** The `(businessId, idempotencyKey)` clash (CH-FX1; read on the facade). */
  isIdempotencyConflict: (error: unknown) => boolean;
  /** BE-ORD-03: tell open order screens, after the write committed. */
  notifyPayment: (businessId: BusinessId, orderId: OrderId) => void;
  /** The cashier's warning for cash that reached no drawer (never throws). */
  drawerWarningFor: (
    businessId: BusinessId,
    drawerRecorded: boolean | undefined,
  ) => Promise<DrawerWarning | undefined>;
}

/** One `POST …/payments/split` request. */
export interface SplitPaymentRequest {
  businessId: BusinessId;
  staffId: UserId;
  dto: CreateSplitPaymentDto;
  context?: PaymentRequestContext;
}

/** What the split's transaction recorded. */
export interface SplitOutcome {
  payments: Payment[];
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
}

/** The locked order a split's legs are written on. */
interface SplitBill {
  order: Order;
  /** Copied from the order's pricing once, before any leg. */
  taxDetails: TaxDetails;
}

/** The legs written so far and where their cash landed. */
interface SplitLegs {
  payments: Payment[];
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
}

/** A cash leg just written, and the split's running drawer facts. */
interface SplitCashLeg {
  order: Order;
  payment: Payment;
  amount: number;
  legs: SplitLegs;
}

/**
 * Idempotency pre-check (see createPayment). The unique constraint is
 * carried by the first row of the split; a retry collides there and the
 * whole transaction rolls back, so no partial split is ever duplicated.
 */
async function assertNewSplitKey(
  deps: SplitPaymentDeps,
  req: SplitPaymentRequest,
): Promise<void> {
  const existing = await deps.prisma.payment.findFirst({
    where: {
      businessId: req.businessId,
      idempotencyKey: req.dto.idempotencyKey,
    },
  });
  if (existing) throw duplicateSplitPayment();
}

/**
 * The checks before the transaction: a new key, every leg, a fast-path
 * payable check on a plain read (re-validated under the row lock), and
 * (QA P0-3) an open drawer for cash portions, as a cash payment needs.
 * The split's total.
 */
async function prepareSplit(
  deps: SplitPaymentDeps,
  req: SplitPaymentRequest,
): Promise<number> {
  const { businessId, dto, context } = req;
  await assertNewSplitKey(deps, req);
  assertSplitLegs(dto.payments);
  const total = sumMoney(dto.payments.map((p) => p.amount));
  const preview = await deps.prisma.order.findFirst({
    where: { id: dto.orderId, businessId, deletedAt: null },
  });
  if (!preview) {
    throw new NotFoundException('Order not found');
  }
  assertPayable(preview, total);
  if (dto.payments.some((p) => p.method === 'cash')) {
    await assertDrawerReadyForCash(deps.tx.cashDrawer, {
      businessId,
      lateCash: dto.lateCash,
      context,
    });
  }
  return total;
}

/** One leg's payment row (the key rides the first row only). */
function splitLegRow(
  req: SplitPaymentRequest,
  bill: SplitBill,
  p: SplitPaymentItemDto,
  first: boolean,
) {
  const { businessId, staffId, dto } = req;
  const { order } = bill;
  const paymentNumber = generatePaymentNumber();
  // CH-FX1: rounded to the paisa (never 0.0999…), as for a single payment.
  const change =
    p.method === 'cash' ? (cashChangeOf(p.cashReceived, p.amount) ?? 0) : 0;
  return {
    paymentNumber,
    businessId,
    orderId: dto.orderId,
    orderNumber: order.orderNumber,
    currency: order.currency,
    amount: p.amount,
    method: p.method,
    status: 'completed',
    customerInfo: sealContact(dto.customerInfo, {
      untrusted: true,
    }) as object,
    taxDetails: bill.taxDetails as object,
    // Carry the idempotency key on the first row only; the unique
    // constraint on that row guards the whole split (retries roll back).
    idempotencyKey: first ? dto.idempotencyKey : null,
    processedBy: staffId,
    processedAt: new Date(),
    receipt: {
      receiptNumber: generateReceiptNumber(),
      generatedAt: new Date().toISOString(),
      paymentMethod: p.method,
      amountPaid: p.amount,
      change: change > 0 ? change : undefined,
      transactionReference: p.transactionReference,
      ...(dto.idempotencyKey && {
        idempotencyKey: dto.idempotencyKey,
      }),
    },
  };
}

/** A cash portion reaches the drawer, inside this transaction (ORD-18). */
async function splitCashIntoDrawer(
  deps: SplitPaymentDeps,
  tx: Tx,
  req: SplitPaymentRequest,
  leg: SplitCashLeg,
): Promise<void> {
  const { businessId, staffId, dto, context } = req;
  const { order, payment, legs } = leg;
  const landed = await cashIntoDrawer(
    deps.tx.cashDrawer,
    tx,
    { businessId, lateCash: dto.lateCash, context },
    {
      id: payment.id,
      type: 'payment',
      amount: leg.amount,
      orderId: dto.orderId,
      orderNumber: order.orderNumber,
      paymentId: payment.id,
      description: `Cash (split) payment for order ${order.orderNumber}`,
      split: true,
      performedBy: staffId,
      performedAt: new Date().toISOString(),
    },
  );
  legs.drawerRecorded = (legs.drawerRecorded ?? true) && landed.recorded;
  legs.lateCashSessionId ??= landed.lateSessionId;
}

/** Each leg's row, then its cash into the drawer, in the split's order. */
async function writeSplitLegs(
  deps: SplitPaymentDeps,
  tx: Tx,
  req: SplitPaymentRequest,
  bill: SplitBill,
): Promise<SplitLegs> {
  const legs: SplitLegs = { payments: [] };
  for (const p of req.dto.payments) {
    const data = splitLegRow(req, bill, p, legs.payments.length === 0);
    const payment = await tx.payment.create({ data });
    legs.payments.push(payment);
    if (p.method === 'cash') {
      await splitCashIntoDrawer(deps, tx, req, {
        order: bill.order,
        payment,
        amount: p.amount,
        legs,
      });
    }
  }
  return legs;
}

/** The split's transaction body, under the order's lock. */
async function splitTx(
  deps: SplitPaymentDeps,
  tx: Tx,
  req: SplitPaymentRequest,
  total: number,
): Promise<SplitOutcome> {
  const { businessId, dto } = req;
  const order = await lockAndReadOrder(tx, dto.orderId, businessId);
  const balanceDue = assertPayable(order, total);
  await assertNoArmedGatewayAttempt(tx, businessId, dto.orderId);
  const newBalance = roundMoney(balanceDue - total);
  const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';
  const taxDetails = taxDetailsFor(order.pricing);
  const legs = await writeSplitLegs(deps, tx, req, { order, taxDetails });
  const settlement: SplitSettlement = {
    order,
    payments: legs.payments,
    total,
    newBalance,
    newPaymentStatus,
  };
  await settleSplitOrder(deps.tx, tx, req, settlement);
  return {
    payments: legs.payments,
    newBalance,
    newPaymentStatus,
    drawerRecorded: legs.drawerRecorded,
    lateCashSessionId: legs.lateCashSessionId,
  };
}

/** The transaction; a key clash on the first row is a duplicate (409). */
async function runSplitTx(
  deps: SplitPaymentDeps,
  req: SplitPaymentRequest,
  total: number,
): Promise<SplitOutcome> {
  try {
    return await deps.prisma.$transaction((tx) =>
      splitTx(deps, tx, req, total),
    );
  } catch (error) {
    if (deps.isIdempotencyConflict(error)) throw duplicateSplitPayment();
    throw error;
  }
}

/** The response, with the drawer facts when cash was taken. */
function splitResponse(
  outcome: SplitOutcome,
  drawerWarning: DrawerWarning | undefined,
) {
  return {
    message: 'Split payment processed successfully',
    payments: outcome.payments,
    orderPaymentStatus: outcome.newPaymentStatus,
    remainingBalance: outcome.newBalance,
    ...(outcome.drawerRecorded !== undefined && {
      drawerRecorded: outcome.drawerRecorded,
    }),
    // QA P0-3: a manager's cash part recorded late into the last session.
    ...(outcome.lateCashSessionId && {
      lateCash: { sessionId: outcome.lateCashSessionId },
    }),
    ...(drawerWarning && { drawerWarning }),
  };
}

/**
 * `POST …/payments/split`: several manual tenders on one order in one
 * transaction. Each leg is a completed payment row (cash into the drawer,
 * CH-FX1 change); the order is settled once for the whole split
 * (`split-settle.ts`). After the commit: open screens hear it, and the
 * cashier gets the warning when cash reached no drawer.
 */
export async function createSplitPayment(
  deps: SplitPaymentDeps,
  req: SplitPaymentRequest,
) {
  const total = await prepareSplit(deps, req);
  const outcome = await runSplitTx(deps, req, total);
  deps.notifyPayment(req.businessId, req.dto.orderId);
  const drawerWarning = await deps.drawerWarningFor(
    req.businessId,
    outcome.drawerRecorded,
  );
  return splitResponse(outcome, drawerWarning);
}
