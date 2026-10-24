import type { Schema } from '@ocopus/contract';
import {
  CARD_APPROVAL_CODE_PATTERN,
  CARD_LAST4_PATTERN,
  INSTANT_SALE_MAX_TENDERS,
  UPI_REFERENCE_PATTERN,
} from '@ocopus/domain/browser';
import type { CaptureSaleTender } from '../outbox/outbox';
import { toApiAmount } from './cart';
import type { ManualTender } from './tender';

/**
 * ORD-3b: the tenders of a counter sale paid as it is rung up ("Pay now").
 * The till builds them against the bill's total before the order exists,
 * and sends them with the create as `settle` (online: `instantSale`;
 * offline: the outbox's `order.create`). All sums in integer minor units.
 * The server re-prices the bill and refuses tenders that don't add up to
 * its own total (409 `INSTANT_SALE_TOTAL_MISMATCH`); this only stops a
 * cashier sending something that obviously can't go through.
 */
export interface SaleTenderDraft {
  readonly method: ManualTender;
  /** What this tender pays toward the bill (never the change, never the tip). */
  readonly amountMinor: bigint | null;
  /** Cash handed over (cash only); the change is what it exceeds `amountMinor` by. */
  readonly cashReceivedMinor?: bigint | null;
  /** Beside the bill, card/UPI only (QA P0-5). */
  readonly tipMinor?: bigint;
  /** Online: the card slip / UTR / wallet reference. */
  readonly reference?: string;
  /** Offline (OFF-06): a card on the standalone terminal. */
  readonly cardLast4?: string;
  readonly approvalCode?: string;
  /** Offline (OFF-06): UPI on the static QR, the UTR or its last 4 (optional). */
  readonly upiReference?: string;
}

export type SaleTenderProblem =
  | { readonly kind: 'empty' }
  | { readonly kind: 'too-many' }
  | { readonly kind: 'amount'; readonly index: number }
  | { readonly kind: 'cash-short'; readonly index: number }
  | { readonly kind: 'card-reference'; readonly index: number }
  | { readonly kind: 'card-details'; readonly index: number }
  | { readonly kind: 'upi-reference'; readonly index: number }
  | { readonly kind: 'reference-long'; readonly index: number }
  /** The tenders don't add up to the bill; `differenceMinor` = total − tendered. */
  | { readonly kind: 'sum'; readonly differenceMinor: bigint };

/**
 * Why these tenders can't settle a bill of `totalMinor`, if anything. A
 * zero bill needs no tender. Online a card needs its slip reference (like
 * a payment); offline it needs the last 4 + approval code (OFF-06).
 */
export function saleTenderProblems(
  rows: readonly SaleTenderDraft[],
  totalMinor: bigint,
  mode: 'online' | 'offline',
): SaleTenderProblem[] {
  const problems: SaleTenderProblem[] = [];
  if (rows.length === 0) {
    if (totalMinor > 0n) problems.push({ kind: 'empty' });
    return problems;
  }
  if (rows.length > INSTANT_SALE_MAX_TENDERS) problems.push({ kind: 'too-many' });
  let sum = 0n;
  rows.forEach((row, index) => {
    const amount = row.amountMinor ?? 0n;
    sum += amount;
    const reference = (row.reference ?? '').trim();
    if (amount <= 0n) problems.push({ kind: 'amount', index });
    else if (
      row.method === 'cash' &&
      row.cashReceivedMinor != null &&
      row.cashReceivedMinor < amount
    ) {
      problems.push({ kind: 'cash-short', index });
    } else if (mode === 'online' && row.method === 'card' && !reference) {
      problems.push({ kind: 'card-reference', index });
    } else if (
      mode === 'offline' &&
      row.method === 'card' &&
      !(
        CARD_LAST4_PATTERN.test(row.cardLast4 ?? '') &&
        CARD_APPROVAL_CODE_PATTERN.test(row.approvalCode ?? '')
      )
    ) {
      problems.push({ kind: 'card-details', index });
    } else if (
      mode === 'offline' &&
      row.method === 'upi' &&
      row.upiReference &&
      !UPI_REFERENCE_PATTERN.test(row.upiReference)
    ) {
      problems.push({ kind: 'upi-reference', index });
    } else if (reference.length > 255) {
      problems.push({ kind: 'reference-long', index });
    }
  });
  if (sum !== totalMinor) problems.push({ kind: 'sum', differenceMinor: totalMinor - sum });
  return problems;
}

/** Change handed back over every cash tender (never negative per tender). */
export function saleChangeMinor(rows: readonly SaleTenderDraft[]): bigint {
  let change = 0n;
  for (const r of rows) {
    if (r.method !== 'cash' || r.cashReceivedMinor == null || r.amountMinor == null) continue;
    if (r.cashReceivedMinor > r.amountMinor) change += r.cashReceivedMinor - r.amountMinor;
  }
  return change;
}

/** The online `settle` for `POST …/orders` (no offline-only card/UPI fields). */
export function instantSaleSettle(
  rows: readonly SaleTenderDraft[],
  currency: string,
  opts: { readonly lateCash?: boolean } = {},
): Schema<'InstantSaleSettleDto'> {
  const amt = (m: bigint) => toApiAmount(m, currency);
  return {
    ...(opts.lateCash ? { lateCash: true } : {}),
    payments: rows.map((r) => {
      const reference = (r.reference ?? '').trim();
      return {
        method: r.method,
        amount: amt(r.amountMinor ?? 0n),
        ...(r.method === 'cash' && r.cashReceivedMinor != null
          ? { cashReceived: amt(r.cashReceivedMinor) }
          : {}),
        ...(r.method !== 'cash' && r.tipMinor && r.tipMinor > 0n
          ? { tipAmount: amt(r.tipMinor) }
          : {}),
        ...(reference ? { transactionReference: reference } : {}),
      };
    }),
  };
}

/** The offline `settle.payments` for the outbox's `order.create` (OFF-06 fields only). */
export function offlineSaleTenders(
  rows: readonly SaleTenderDraft[],
  currency: string,
): CaptureSaleTender[] {
  const amt = (m: bigint) => toApiAmount(m, currency);
  return rows.map((r) => ({
    method: r.method,
    amount: amt(r.amountMinor ?? 0n),
    ...(r.method === 'cash' && r.cashReceivedMinor != null
      ? { cashReceived: amt(r.cashReceivedMinor) }
      : {}),
    ...(r.method === 'card' && r.cardLast4 ? { cardLast4: r.cardLast4 } : {}),
    ...(r.method === 'card' && r.approvalCode ? { approvalCode: r.approvalCode } : {}),
    ...(r.method === 'upi' && r.upiReference ? { upiReference: r.upiReference } : {}),
  }));
}
