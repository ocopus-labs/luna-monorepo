import type { PaymentId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { requestFingerprint } from 'src/lib/common';
import { SETTLED_PAYMENT_STATUSES, roundMoney } from 'src/lib/payments';
import type { RestockRequest } from 'src/modules/inventory';
import type { ProcessRefundDto } from '../dto';
import type { RefundEntry } from '../interfaces';

/** Σ of the refunds already recorded on a payment row. */
export function refundedSoFar(refunds: unknown): number {
  return ((refunds as RefundEntry[]) || [])
    .map((r) => r.amount)
    .reduce((sum, a) => sum + a, 0);
}

/**
 * ORD-4 (foundations plan §4, R13): the refund body's `amount` is a request,
 * not a fact. The server keeps the old body but re-derives the amount it
 * records: rounded to the paisa here, then checked under the order and
 * payment locks against what the payment still holds (`assertRefundable`:
 * amount − refunds − pending gateway refunds); only an over-refund fails.
 * The credit-note part is the server's too (`applyRefund`).
 */
export function normaliseRefundAmount(amount: unknown): number {
  const value = roundMoney(Number(amount));
  if (!Number.isFinite(value) || value < 0.01) {
    throw new BadRequestException('A refund must be at least 0.01.');
  }
  return value;
}

/** Validate a refund of `amount` against what the payment still holds. */
export function assertRefundable(
  payment: { status: string; amount: unknown; refunds: unknown },
  pendingAmount: number,
  amount: number,
): void {
  if (payment.status === 'refunded') {
    throw new BadRequestException('Payment is already fully refunded');
  }
  // Only money we actually hold can be refunded — never a pending
  // self-report, a failed attempt or a cancelled row.
  if (
    !(SETTLED_PAYMENT_STATUSES as readonly string[]).includes(payment.status)
  ) {
    throw new BadRequestException(
      `Cannot refund a payment with status "${payment.status}"`,
    );
  }
  const refunded = refundedSoFar(payment.refunds);
  const refundable = roundMoney(
    Math.max(0, Number(payment.amount) - refunded - pendingAmount),
  );
  if (amount > refundable + 0.001) {
    // ORD-4 / R13: the one way a refund request fails on its amount. The
    // status and message stay what the refund dialog already handles.
    throw new BadRequestException({
      code: 'REFUND_EXCEEDS_REFUNDABLE',
      message: `Refund amount (${amount}) exceeds refundable amount (${refundable})`,
      details: { requested: amount, refundable },
    });
  }
}

/**
 * A gateway payment that took more than was due carries
 * settlementInfo.refundRequired (see the Razorpay settlement). Refunds count
 * against that excess first; once it is covered the flag clears so the
 * staff "Refund ₹X" badge goes away. Returns {} when there is nothing to do.
 */
export function settleFlaggedExcess(
  settlementInfo: unknown,
  refundAmount: number,
): { settlementInfo?: Prisma.InputJsonObject } {
  const info = (settlementInfo ?? null) as Record<string, unknown> | null;
  if (!info || info.refundRequired !== true) return {};
  const excess = Number(info.excessAmount ?? 0);
  const refunded = roundMoney(
    Number(info.excessRefundedAmount ?? 0) + refundAmount,
  );
  return {
    settlementInfo: {
      ...(info as Prisma.InputJsonObject),
      excessRefundedAmount: Math.min(refunded, excess),
      refundRequired: refunded + 0.001 < excess,
    },
  };
}

/**
 * A return refund's credit-note taxable value and tax: the returned lines'
 * own, scaled by credit-note value ÷ refund amount when the invoice had
 * less left to credit (the tax rounded first, the taxable value the rest,
 * so they always add up to the note's value).
 */
export function creditNoteSplit(
  creditNoteAmount: number,
  amount: number,
  taxable: number,
  tax: number,
): { creditNoteTaxable: number; creditNoteTax: number } {
  if (!(amount > 0) || creditNoteAmount + 0.001 >= amount) {
    return { creditNoteTaxable: taxable, creditNoteTax: tax };
  }
  const creditNoteTax = roundMoney((tax * creditNoteAmount) / amount);
  return {
    creditNoteTaxable: roundMoney(creditNoteAmount - creditNoteTax),
    creditNoteTax,
  };
}

/** A restock request as sorted `line:qty` pairs (the fingerprint's form). */
function restockKey(restock: ProcessRefundDto['restock']): string {
  return [...(restock ?? [])]
    .map((r) => `${r.orderLineId}:${r.qty}`)
    .sort()
    .join(',');
}

/**
 * Fingerprint of a refund request for its client idempotency key: the payment
 * plus the body, with the amount normalised so 50 and 50.0 agree.
 */
export function refundFingerprint(
  paymentId: PaymentId,
  dto: ProcessRefundDto,
): string {
  return requestFingerprint({
    paymentId,
    amount: Number(dto.amount).toFixed(2),
    refundMethod: dto.refundMethod,
    reason: dto.reason ?? '',
    // Only when sent, so keys minted before restock existed still match.
    ...(dto.restock?.length && { restock: restockKey(dto.restock) }),
  });
}

/** The `restock` column of a new refund row (nothing when none was asked). */
export function restockColumn(restock: ProcessRefundDto['restock']): {
  restock?: object[];
} {
  return {
    ...(restock?.length && {
      restock: restock.map((r) => ({
        orderLineId: r.orderLineId,
        qty: r.qty,
      })),
    }),
  };
}

/** The restock request stored on a refund row (null = none). */
export function restockOf(value: unknown): RestockRequest[] {
  return Array.isArray(value)
    ? (value as RestockRequest[]).filter(
        (r) => r && typeof r.orderLineId === 'string' && Number(r.qty) > 0,
      )
    : [];
}
