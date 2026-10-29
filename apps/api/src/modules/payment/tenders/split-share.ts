import type { BusinessId, OrderId } from '@ocopus/domain';
import {
  ConflictException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  RECEIVED_PAYMENT_STATUSES,
  computeSplitShare,
  storedSplitOf,
  type SplitOrderInput,
  type SplitPriorPayment,
  type SplitRefusal,
  type SplitRequest,
  type SplitShare,
} from '@ocopus/domain';
import type { Tx } from './payment-tx.types';

/** The stored order fields the split rules read. */
export interface SplitOrderRow {
  items: unknown;
  pricing: unknown;
  balanceDue: unknown;
}

/** A split as a request names it. */
export interface SplitRequestBody {
  mode: string;
  parts?: number;
  lines?: SplitRequestLine[];
}

export interface SplitRequestLine {
  lineId: string;
  quantity: number;
}

// ── Split bill (QA P2-1) ─────────────────────────────────────────────

/** The stored order as the split rules read it. */
export function splitOrderInput(order: SplitOrderRow): SplitOrderInput {
  return {
    lines: ((order.items ?? []) as SplitOrderInput['lines']).map((l) => ({
      id: l.id,
      name: l.name,
      quantity: Number(l.quantity) || 0,
      totalPrice: Number(l.totalPrice) || 0,
      status: l.status,
    })),
    pricing: order.pricing ?? {},
    balanceDue: Number(order.balanceDue) || 0,
  };
}

/**
 * Money already received on the order (not deleted, not a disputed UPI),
 * oldest first, with each one's split share. Inside the payment
 * transaction once the order row is locked, so a concurrent split waits.
 */
export async function splitPriorPayments(
  db: Pick<Prisma.TransactionClient, 'payment'>,
  businessId: BusinessId,
  orderId: OrderId,
): Promise<SplitPriorPayment[]> {
  const rows = await db.payment.findMany({
    where: {
      businessId,
      orderId,
      deletedAt: null,
      // A fully refunded share is owed again (its money went back), so
      // it doesn't count toward the split.
      status: {
        in: RECEIVED_PAYMENT_STATUSES.filter((st) => st !== 'refunded'),
      },
      // OFF-06: a disputed UPI payment holds nothing toward the bill.
      OR: [{ verification: null }, { verification: { not: 'disputed' } }],
    },
    orderBy: { createdAt: 'asc' },
    select: { amount: true, receipt: true },
  });
  return rows.map((r) => ({
    amount: Number(r.amount) || 0,
    split: storedSplitOf(r.receipt),
  }));
}

export function splitRequestOf(dto: SplitRequestBody): SplitRequest {
  return dto.mode === 'equal'
    ? { mode: 'equal', parts: Number(dto.parts) }
    : {
        mode: 'items',
        lines: (dto.lines ?? []).map((l) => ({
          lineId: l.lineId,
          quantity: l.quantity,
        })),
      };
}

const SPLIT_REFUSALS: Record<SplitRefusal, () => HttpException> = {
  SPLIT_NOT_AVAILABLE: () =>
    new ConflictException({
      code: 'SPLIT_NOT_AVAILABLE',
      message:
        'This bill already has a payment that is not part of a split. Take the rest as a normal payment.',
    }),
  SPLIT_MODE_MISMATCH: () =>
    new ConflictException({
      code: 'SPLIT_MODE_MISMATCH',
      message:
        'This bill is already split another way (mode or number of parts).',
    }),
  SPLIT_ALREADY_PAID: () =>
    new ConflictException({
      code: 'SPLIT_ALREADY_PAID',
      message: 'Every share of this bill is already paid.',
    }),
  SPLIT_LINES_INVALID: () =>
    new UnprocessableEntityException({
      code: 'SPLIT_LINES_INVALID',
      message:
        'Choose lines on this order that are still unpaid, at most what is left of each.',
    }),
  SPLIT_BALANCE_MISMATCH: () => splitBalanceMismatch(),
};

function splitBalanceMismatch(): HttpException {
  return new ConflictException({
    code: 'SPLIT_BALANCE_MISMATCH',
    message:
      'The bill changed since this split was worked out. Check the split again.',
  });
}

export function splitRefused(code: SplitRefusal): HttpException {
  const refusal = SPLIT_REFUSALS[code];
  return refusal ? refusal() : splitBalanceMismatch();
}

/** A split share asked for on a payment, on the locked order. */
export interface SplitShareRequest {
  businessId: BusinessId;
  orderId: OrderId;
  amount: number;
  split?: SplitRequestBody;
  offline?: unknown;
}

/**
 * QA P2-1: one guest's share of a split bill. Worked out on the locked
 * order and the money already on it; the amount must be exactly that share
 * (never the client's figure). Null when no split is asked for.
 */
export async function resolveSplitShare(
  tx: Tx,
  order: SplitOrderRow,
  r: SplitShareRequest,
): Promise<SplitShare | null> {
  if (!r.split) return null;
  if (r.offline) throw splitRefused('SPLIT_NOT_AVAILABLE');
  const outcome = computeSplitShare(
    splitOrderInput(order),
    await splitPriorPayments(tx, r.businessId, r.orderId),
    splitRequestOf(r.split),
  );
  if ('code' in outcome) throw splitRefused(outcome.code);
  if (Math.abs(outcome.share.total - r.amount) > 0.005) {
    throw new ConflictException({
      code: 'SPLIT_BALANCE_MISMATCH',
      message: `This split's share is ${outcome.share.total}, not ${r.amount}.`,
      details: { expected: outcome.share.total },
    });
  }
  return outcome.share;
}
