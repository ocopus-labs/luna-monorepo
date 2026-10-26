import { UnprocessableEntityException } from '@nestjs/common';
import {
  PAYABLE_AGEING_BUCKETS,
  payableAgeingBucket,
  type PayableAgeingBucket,
  type VendorPaymentTarget,
} from '@ocopus/domain';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';

/**
 * Vendor payments and payables (RX-07, retail-erp-plan §6 lane A): the pure
 * arithmetic. No I/O; every amount is a `Prisma.Decimal` from rows the
 * service read (under lock when it writes). Client totals are never read.
 *
 * **What a supplier is owed (the payable)** = the opening payable + posted
 * bills' totals − debit notes' totals − payments. Held and cancelled bills
 * owe nothing.
 *
 * **What a bill still owes (outstanding)** = its total − its debit notes −
 * what payments allocated to it. A bill returned in full keeps its round-off
 * outstanding (a debit note carries taxable + heads only, so the bill's
 * round-off stays with the supplier, RX-06); a payment can settle it, and a
 * negative round-off is a small credit. A debit note issued after a bill was
 * paid can take the bill below zero: that is the supplier's credit.
 *
 * **Opening payable**: a positive opening balance is owed and payments can be
 * allocated to it (`opening_paid`); a negative one is an advance paid before
 * go-live, so it is a credit.
 *
 * **Allocation**: oldest due first unless the payment names its targets (the
 * opening payable falls due on its as-of date). Never more than a target
 * still owes, never more in total than the payment (or the advance left on
 * it). What is left is an advance.
 *
 * **Ageing**: what each open bill (and the opening payable) still owes, in
 * buckets by days past its due date in the business's calendar; credits
 * (advances, debit notes without a bill, bills below zero, a negative
 * opening) are one column, so buckets − credits = the payable.
 */

/** A bill or the opening payable that a payment can pay. */
export interface OpenItem {
  target: VendorPaymentTarget;
  /** Null for the opening payable. */
  billId: string | null;
  /** `YYYY-MM-DD`: the bill's due date (the opening's as-of date). */
  dueDate: string;
  /** `YYYY-MM-DD`: the document date (tie-break after the due date). */
  docDate: string;
  /** The bill's number (opening: 0, so it goes first on a tie). */
  number: number;
  /** What it still owes (may be ≤ 0: nothing to allocate). */
  outstanding: Decimal;
}

export interface AllocationRequest {
  target: VendorPaymentTarget;
  billId?: string | null;
  amount: Decimal;
}

export interface PlannedAllocation {
  target: VendorPaymentTarget;
  billId: string | null;
  amount: Decimal;
}

export interface AllocationPlan {
  allocations: PlannedAllocation[];
  allocated: Decimal;
  /** What stays on the payment as an advance. */
  unallocated: Decimal;
}

const money = (v: Decimal) => v.toFixed(2);

/** A bill's outstanding: total − debit notes − paid (may go below zero). */
export function billOutstanding(
  total: Decimal,
  returned: Decimal,
  paid: Decimal,
): Decimal {
  return total.sub(returned).sub(paid);
}

/** The opening payable still owed: a positive opening less what was paid. */
export function openingOutstanding(opening: Decimal, paid: Decimal): Decimal {
  return opening.gt(0) ? opening.sub(paid) : ZERO;
}

const keyOf = (target: VendorPaymentTarget, billId: string | null) =>
  target === 'opening' ? 'opening' : `bill:${billId ?? ''}`;

/** Oldest due first; on a tie the opening, then the document date, the number. */
export function byDueDate(a: OpenItem, b: OpenItem): number {
  return (
    a.dueDate.localeCompare(b.dueDate) ||
    (a.target === 'opening' ? 0 : 1) - (b.target === 'opening' ? 0 : 1) ||
    a.docDate.localeCompare(b.docDate) ||
    a.number - b.number ||
    (a.billId ?? '').localeCompare(b.billId ?? '')
  );
}

function invalid(reason: string, index?: number) {
  return new UnprocessableEntityException({
    code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
    message:
      reason === 'exceeds_payment'
        ? 'The allocations add up to more than the payment. Lower one.'
        : reason === 'duplicate'
          ? 'That bill is allocated twice. Combine the amounts on one line.'
          : reason === 'no_opening'
            ? 'This supplier has no opening balance left to pay.'
            : reason === 'zero'
              ? 'An allocation needs an amount above zero.'
              : reason === 'nothing'
                ? 'Nothing is left to apply: no advance, or no bill still owes.'
                : 'That bill isn’t a posted bill of this supplier.',
    details: { reason, ...(index !== undefined && { index }) },
  });
}

/**
 * Plan how `amount` is allocated. `requested` null = oldest due first over
 * `open`; otherwise exactly the named targets, each checked against what it
 * still owes. `open` holds every target the payment may pay (bills locked by
 * the caller), with their outstanding on the locked rows.
 */
export function planAllocations(
  amount: Decimal,
  open: readonly OpenItem[],
  requested: readonly AllocationRequest[] | null,
): AllocationPlan {
  const allocations: PlannedAllocation[] = [];
  let left = amount;
  if (requested === null) {
    for (const item of [...open].sort(byDueDate)) {
      if (left.lte(0)) break;
      if (item.outstanding.lte(0)) continue;
      const take = minDec(left, item.outstanding);
      allocations.push({
        target: item.target,
        billId: item.billId,
        amount: take,
      });
      left = left.sub(take);
    }
  } else {
    const byKey = new Map(open.map((o) => [keyOf(o.target, o.billId), o]));
    const seen = new Set<string>();
    requested.forEach((r, index) => {
      const billId = r.target === 'bill' ? (r.billId ?? null) : null;
      const key = keyOf(r.target, billId);
      if (seen.has(key)) throw invalid('duplicate', index);
      seen.add(key);
      if (r.amount.lte(0)) throw invalid('zero', index);
      const item = byKey.get(key);
      if (!item) {
        throw invalid(r.target === 'opening' ? 'no_opening' : 'bill', index);
      }
      if (r.amount.gt(item.outstanding)) {
        throw new UnprocessableEntityException({
          code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
          message: item.outstanding.gt(0)
            ? `That is more than it still owes (${money(item.outstanding)}). Lower the amount.`
            : 'Nothing is left to pay on that one.',
          details: {
            index,
            outstanding: money(maxDec(item.outstanding, ZERO)),
          },
        });
      }
      allocations.push({ target: r.target, billId, amount: r.amount });
      left = left.sub(r.amount);
    });
    if (left.lt(0)) throw invalid('exceeds_payment');
  }
  return {
    allocations,
    allocated: amount.sub(left),
    unallocated: left,
  };
}

function minDec(a: Decimal, b: Decimal): Decimal {
  return a.lte(b) ? a : b;
}
function maxDec(a: Decimal, b: Decimal): Decimal {
  return a.gte(b) ? a : b;
}

// ── Payable and ageing ─────────────────────────────────────────────────

export interface PayableBill {
  billId: string;
  number: number;
  docDate: string;
  dueDate: string;
  total: Decimal;
  returned: Decimal;
  paid: Decimal;
}

export interface PayableInputs {
  opening: Decimal;
  openingPaid: Decimal;
  /** `YYYY-MM-DD` (the supplier's creation date when none was given). */
  openingOn: string;
  /** Σ posted bills' totals. */
  billed: Decimal;
  /** Posted bills whose outstanding isn't zero (others change nothing). */
  bills: readonly PayableBill[];
  /** Σ debit notes without a bill (credits). */
  unbilledNotes: Decimal;
  /** Σ what payments left unallocated (advances). */
  advances: Decimal;
  /** Σ payments (amount). */
  payments: Decimal;
  /** Σ debit notes, with or without a bill. */
  notes: Decimal;
  /** Business date today, `YYYY-MM-DD`. */
  today: string;
}

export type AgeingBuckets = Record<PayableAgeingBucket, Decimal>;

export interface PayableSummary {
  opening: Decimal;
  billed: Decimal;
  returned: Decimal;
  paid: Decimal;
  /** opening + billed − returned − paid. */
  balance: Decimal;
  buckets: AgeingBuckets;
  /** Σ buckets: what open bills and the opening still owe. */
  open: Decimal;
  /** Advances, unbilled debit notes, bills below zero, a negative opening. */
  credit: Decimal;
  /** Σ owed past the due date (every bucket but `not_due`). */
  overdue: Decimal;
  /** The oldest due date still owed, or null. */
  oldestDue: string | null;
}

/** Whole days from `from` to `to` (`YYYY-MM-DD`, calendar days). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10)),
  );
  const b = Date.UTC(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)) - 1,
    Number(to.slice(8, 10)),
  );
  return Math.round((b - a) / 86_400_000);
}

export function emptyBuckets(): AgeingBuckets {
  return Object.fromEntries(
    PAYABLE_AGEING_BUCKETS.map((b) => [b, ZERO]),
  ) as AgeingBuckets;
}

/**
 * The supplier's payable and its ageing. The balance is the ledger's
 * (opening + bills − notes − payments); the buckets and the credit are how
 * it splits, and `open − credit` equals it exactly.
 */
export function payableSummary(input: PayableInputs): PayableSummary {
  const buckets = emptyBuckets();
  const billed = input.billed;
  let credit = input.advances.add(input.unbilledNotes);
  let oldestDue: string | null = null;
  const place = (due: string, owed: Decimal) => {
    const bucket = payableAgeingBucket(daysBetween(due, input.today));
    buckets[bucket] = buckets[bucket].add(owed);
    if (oldestDue === null || due < oldestDue) oldestDue = due;
  };
  for (const b of input.bills) {
    const out = billOutstanding(b.total, b.returned, b.paid);
    if (out.gt(0)) place(b.dueDate, out);
    else if (out.lt(0)) credit = credit.add(out.neg());
  }
  if (input.opening.gt(0)) {
    const out = openingOutstanding(input.opening, input.openingPaid);
    if (out.gt(0)) place(input.openingOn, out);
  } else if (input.opening.lt(0)) {
    credit = credit.add(input.opening.neg());
  }
  const open = PAYABLE_AGEING_BUCKETS.reduce((s, b) => s.add(buckets[b]), ZERO);
  const balance = input.opening
    .add(billed)
    .sub(input.notes)
    .sub(input.payments);
  return {
    opening: input.opening,
    billed,
    returned: input.notes,
    paid: input.payments,
    balance,
    buckets,
    open,
    credit,
    overdue: open.sub(buckets.not_due),
    oldestDue,
  };
}

// ── Statement ──────────────────────────────────────────────────────────

export type StatementEntryKind = 'opening' | 'bill' | 'debit_note' | 'payment';

export interface StatementEntry {
  kind: StatementEntryKind;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Bill, note or payment id (null for the opening). */
  id: string | null;
  /** `PB-0001 · INV-778`, `INV2627/D000001`, `VP-0003 · UPI`. */
  reference: string;
  /** What raised the payable (bills, a positive opening). */
  credit: Decimal;
  /** What lowered it (notes, payments, a negative opening). */
  debit: Decimal;
  /** Stable order inside a day (created at, ms). */
  at: number;
}

export interface StatementRow extends StatementEntry {
  /** The payable after this row. */
  balance: Decimal;
}

export interface Statement {
  /** The payable before `from` (opening included when it is older). */
  broughtForward: Decimal;
  rows: StatementRow[];
  totalCredit: Decimal;
  totalDebit: Decimal;
  closing: Decimal;
}

const KIND_ORDER: Record<StatementEntryKind, number> = {
  opening: 0,
  bill: 1,
  debit_note: 2,
  payment: 3,
};

/**
 * A ledger-style statement over `[from, to]` (inclusive dates, either open):
 * what came before `from` is brought forward; rows in date order (opening,
 * bills, notes, payments within a day) with the running payable.
 */
export function buildStatement(
  entries: readonly StatementEntry[],
  from: string | null,
  to: string | null,
): Statement {
  const sorted = [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.at - b.at ||
      (a.id ?? '').localeCompare(b.id ?? ''),
  );
  let balance = ZERO;
  let totalCredit = ZERO;
  let totalDebit = ZERO;
  const rows: StatementRow[] = [];
  let broughtForward = ZERO;
  for (const e of sorted) {
    if (to && e.date > to) continue;
    const delta = e.credit.sub(e.debit);
    if (from && e.date < from) {
      broughtForward = broughtForward.add(delta);
      balance = balance.add(delta);
      continue;
    }
    balance = balance.add(delta);
    totalCredit = totalCredit.add(e.credit);
    totalDebit = totalDebit.add(e.debit);
    rows.push({ ...e, balance });
  }
  return { broughtForward, rows, totalCredit, totalDebit, closing: balance };
}

/** A signed opening balance as one statement entry (or none at zero). */
export function openingEntry(
  opening: Decimal,
  date: string,
  at: number,
): StatementEntry | null {
  if (opening.isZero()) return null;
  return {
    kind: 'opening',
    date,
    id: null,
    reference: 'Opening balance',
    credit: opening.gt(0) ? opening : ZERO,
    debit: opening.lt(0) ? opening.neg() : ZERO,
    at,
  };
}

/** Parse a 2-dp amount from a validated DTO number, exactly. */
export function amountOf(v: number | string): Decimal {
  return dec(String(v)).toDecimalPlaces(2);
}
