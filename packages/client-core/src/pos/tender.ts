import { m } from '@ocopus/i18n/messages';
import type { OrderPaymentMethod } from '@ocopus/domain/browser';
import { currencyMinorDigits } from '../format/money';

/**
 * Tender arithmetic (PRD 03 §5.9). The only sums the client still does:
 * change due, quick cash amounts and an even split. All in integer minor
 * units (`bigint`), so ₹100.00 three ways is 33.33 / 33.33 / 33.34 and never
 * 33.333…. The amount being paid is always the server's `balanceDue`.
 */

/** Manual tenders the till records itself. Gateways never go through here (POS-FR-41). */
export const MANUAL_TENDERS = ['cash', 'card', 'upi', 'wallet'] as const;
export type ManualTender = (typeof MANUAL_TENDERS)[number] & OrderPaymentMethod;

export const TENDER_LABELS: Readonly<Record<ManualTender, string>> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  wallet: 'Other digital',
};

/**
 * `settings.paymentMethods` (the onboarding tender set, Q66: `cash`, `card`,
 * `upi`, `digital`) → the payment methods the till offers, in that order.
 * `digital` is recorded as `wallet`, the closest `Payment.method`. With no
 * setting saved, cash, card and UPI are offered.
 */
export function tendersFromSettings(paymentMethods: readonly string[] | null): ManualTender[] {
  if (!paymentMethods || paymentMethods.length === 0) return ['cash', 'card', 'upi'];
  const out: ManualTender[] = [];
  for (const m of paymentMethods) {
    const t = m === 'digital' ? 'wallet' : m;
    if ((MANUAL_TENDERS as readonly string[]).includes(t) && !out.includes(t as ManualTender)) {
      out.push(t as ManualTender);
    }
  }
  return out.length ? out : ['cash'];
}

const unit = (currency: string): bigint => 10n ** BigInt(currencyMinorDigits(currency) ?? 2);

/** Round up to the next multiple of `step` minor units (exact multiples stay). */
function roundUp(amount: bigint, step: bigint): bigint {
  const r = amount % step;
  return r === 0n ? amount : amount + (step - r);
}

/**
 * Quick cash buttons (POS-FR-37): Exact, then the next round amounts a
 * customer is likely to hand over (next 10, 50, 100, 500 and 2000 in whole
 * currency units), at most six, ascending and distinct.
 */
export function quickCashAmounts(dueMinor: bigint, currency: string): bigint[] {
  if (dueMinor <= 0n) return [];
  const u = unit(currency);
  const steps = [10n, 50n, 100n, 500n, 2000n].map((s) => s * u);
  const out = [dueMinor];
  for (const step of steps) {
    const v = roundUp(dueMinor, step);
    if (!out.includes(v)) out.push(v);
    if (out.length >= 6) break;
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Change due back; `null` while the cash handed over is short. */
export function changeDue(tenderedMinor: bigint, amountMinor: bigint): bigint | null {
  return tenderedMinor >= amountMinor ? tenderedMinor - amountMinor : null;
}

/**
 * Split an amount into `parts` equal shares in minor units, with the
 * remainder on the last share (POS-FR-40). Shares below one minor unit are
 * dropped, so a tiny balance can't produce a 0.00 row.
 */
export function splitEvenly(totalMinor: bigint, parts: number): bigint[] {
  const n = BigInt(Math.max(1, Math.floor(parts)));
  if (totalMinor <= 0n) return [];
  const share = totalMinor / n;
  if (share === 0n) return [totalMinor];
  const out = Array.from({ length: Number(n) }, () => share);
  out[out.length - 1] = totalMinor - share * (n - 1n);
  return out;
}

export interface SplitRowDraft {
  readonly method: ManualTender;
  readonly amountMinor: bigint | null;
  readonly cashReceivedMinor: bigint | null;
  readonly reference: string;
}

export type SplitProblem =
  | { readonly kind: 'too-few' }
  | { readonly kind: 'row'; readonly index: number; readonly message: string }
  | { readonly kind: 'sum'; readonly differenceMinor: bigint };

/**
 * A split is sendable when it has at least two rows, each above zero, cash
 * rows cover their amount, card rows carry a reference, and the rows add up
 * to the balance exactly (POS-FR-40).
 */
export function splitProblems(
  rows: readonly SplitRowDraft[],
  balanceMinor: bigint,
): SplitProblem[] {
  const problems: SplitProblem[] = [];
  if (rows.length < 2) problems.push({ kind: 'too-few' });
  let sum = 0n;
  rows.forEach((row, index) => {
    const amount = row.amountMinor ?? 0n;
    sum += amount;
    if (amount <= 0n) problems.push({ kind: 'row', index, message: m.pay_split_enter_amount() });
    else if (
      row.method === 'cash' &&
      row.cashReceivedMinor !== null &&
      row.cashReceivedMinor < amount
    ) {
      problems.push({ kind: 'row', index, message: m.pay_split_cash_short() });
    } else if (row.method === 'card' && !row.reference.trim()) {
      problems.push({ kind: 'row', index, message: m.pay_split_card_ref() });
    } else if (row.reference.length > 255) {
      problems.push({ kind: 'row', index, message: m.pay_split_ref_long() });
    }
  });
  if (sum !== balanceMinor) problems.push({ kind: 'sum', differenceMinor: balanceMinor - sum });
  return problems;
}
