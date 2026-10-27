import { UnprocessableEntityException } from '@nestjs/common';
import {
  PAYABLE_AGEING_BUCKETS,
  payableAgeingBucket,
  type PayableAgeingBucket,
} from '@ocopus/domain';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';

/**
 * Receivables on account (RX-31, retail-erp-plan §6 lane E): the pure
 * arithmetic, the mirror of the payables' (`vendor-payment-core.ts`). No I/O;
 * every amount is a `Prisma.Decimal` from rows the caller read (under the
 * customer's row lock when it writes). Client totals are never read.
 *
 * **What a customer owes (the receivable)** = Σ on-account charges (the
 * `on_account` payments on their bills) − Σ refunds back onto the account
 * (credit notes on those payments) − Σ receipts.
 *
 * **What an invoice still owes (outstanding)** = its on-account charge − the
 * refunds onto the account for it − what receipts allocated to it. A return
 * after the bill was paid takes it below zero: the customer's credit.
 *
 * **Allocation**: oldest due first unless the receipt names its invoices.
 * Never more than an invoice still owes, never more in total than the receipt
 * (or the advance left on it). What is left is an advance.
 *
 * **Ageing**: what each open invoice still owes, in buckets by days past its
 * due date in the business's calendar; credits (advances, invoices below
 * zero) are one column, so `open − credit = balance` exactly.
 */

export interface OpenInvoice {
  orderId: string;
  /** `YYYY-MM-DD`: the due date (the charge date when none was stamped). */
  dueDate: string;
  /** `YYYY-MM-DD`: when the bill was put on account. */
  docDate: string;
  /** The invoice (or order) number, the last tie-break. */
  label: string;
  /** What it still owes (≤ 0: nothing to allocate). */
  outstanding: Decimal;
}

export interface ReceiptAllocationRequest {
  orderId: string;
  amount: Decimal;
}

export interface PlannedReceiptAllocation {
  orderId: string;
  amount: Decimal;
}

export interface ReceiptAllocationPlan {
  allocations: PlannedReceiptAllocation[];
  allocated: Decimal;
  /** What stays on the receipt as an advance. */
  unallocated: Decimal;
}

const money = (v: Decimal) => v.toFixed(2);

/** An invoice's outstanding: charged − refunded onto the account − allocated. */
export function invoiceOutstanding(
  charged: Decimal,
  refunded: Decimal,
  allocated: Decimal,
): Decimal {
  return charged.sub(refunded).sub(allocated);
}

/** Oldest due first; then the charge date, the label, the id. */
export function byDueDate(a: OpenInvoice, b: OpenInvoice): number {
  return (
    a.dueDate.localeCompare(b.dueDate) ||
    a.docDate.localeCompare(b.docDate) ||
    a.label.localeCompare(b.label) ||
    a.orderId.localeCompare(b.orderId)
  );
}

function invalid(reason: string, index?: number) {
  return new UnprocessableEntityException({
    code: 'RECEIVABLE_ALLOCATION_INVALID',
    message:
      reason === 'exceeds_receipt'
        ? 'The allocations add up to more than the receipt. Lower one.'
        : reason === 'duplicate'
          ? 'That bill is allocated twice. Combine the amounts on one line.'
          : reason === 'zero'
            ? 'An allocation needs an amount above zero.'
            : reason === 'nothing'
              ? 'Nothing is left to apply: no advance, or no bill still owes.'
              : 'That bill isn’t on this customer’s account.',
    details: { reason, ...(index !== undefined && { index }) },
  });
}

/**
 * Plan how `amount` is allocated. `requested` null = oldest due first over
 * `open`; otherwise exactly the named invoices, each checked against what it
 * still owes. `open` holds every invoice of the customer that owes, read
 * under the customer's row lock.
 */
export function planReceiptAllocations(
  amount: Decimal,
  open: readonly OpenInvoice[],
  requested: readonly ReceiptAllocationRequest[] | null,
): ReceiptAllocationPlan {
  const allocations: PlannedReceiptAllocation[] = [];
  let left = amount;
  if (requested === null) {
    for (const item of [...open].sort(byDueDate)) {
      if (left.lte(0)) break;
      if (item.outstanding.lte(0)) continue;
      const take = item.outstanding.lte(left) ? item.outstanding : left;
      allocations.push({ orderId: item.orderId, amount: take });
      left = left.sub(take);
    }
  } else {
    const byId = new Map(open.map((o) => [o.orderId, o]));
    const seen = new Set<string>();
    requested.forEach((r, index) => {
      if (seen.has(r.orderId)) throw invalid('duplicate', index);
      seen.add(r.orderId);
      if (r.amount.lte(0)) throw invalid('zero', index);
      const item = byId.get(r.orderId);
      if (!item) throw invalid('invoice', index);
      if (r.amount.gt(item.outstanding)) {
        throw new UnprocessableEntityException({
          code: 'RECEIVABLE_OVER_ALLOCATED',
          message: item.outstanding.gt(0)
            ? `That is more than the bill still owes (${money(item.outstanding)}). Lower the amount.`
            : 'Nothing is left to pay on that bill.',
          details: {
            index,
            outstanding: money(
              item.outstanding.gt(0) ? item.outstanding : ZERO,
            ),
          },
        });
      }
      allocations.push({ orderId: r.orderId, amount: r.amount });
      left = left.sub(r.amount);
    });
    if (left.lt(0)) throw invalid('exceeds_receipt');
  }
  return { allocations, allocated: amount.sub(left), unallocated: left };
}

/** Nothing to apply (no advance left, or no invoice owes). */
export function nothingToApply() {
  return invalid('nothing');
}

// ── Receivable and ageing ──────────────────────────────────────────────

/**
 * RX-45: the id a customer's opening balance goes by among their invoices
 * (one per customer, so it never clashes): allocations naming it pay
 * `customer_opening_balances.paid` (`target = 'opening'`, no order).
 */
export const RECEIVABLE_OPENING_ID = 'opening';
export const RECEIVABLE_OPENING_LABEL = 'Opening balance';

export interface ReceivableInvoice {
  orderId: string;
  /** RX-45: `opening` for the customer's opening balance; else an invoice. */
  kind?: 'invoice' | 'opening';
  label: string;
  docDate: string;
  dueDate: string;
  charged: Decimal;
  refunded: Decimal;
  allocated: Decimal;
}

export interface ReceivableInputs {
  /** Every invoice of the customer with an on-account charge. */
  invoices: readonly ReceivableInvoice[];
  /** Σ receipts (amount). */
  received: Decimal;
  /** Σ what receipts left unallocated (advances). */
  advances: Decimal;
  /** Business date today, `YYYY-MM-DD`. */
  today: string;
}

export type ReceivableBuckets = Record<PayableAgeingBucket, Decimal>;

export interface ReceivableSummary {
  charged: Decimal;
  refunded: Decimal;
  received: Decimal;
  /** charged − refunded − received. */
  balance: Decimal;
  buckets: ReceivableBuckets;
  /** Σ buckets: what open invoices still owe. */
  open: Decimal;
  /** Advances and invoices below zero. */
  credit: Decimal;
  /** Σ owed past the due date (every bucket but `not_due`). */
  overdue: Decimal;
  oldestDue: string | null;
}

/** Whole calendar days from `from` to `to` (`YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  const ms = (k: string) =>
    Date.UTC(
      Number(k.slice(0, 4)),
      Number(k.slice(5, 7)) - 1,
      Number(k.slice(8, 10)),
    );
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

export function emptyReceivableBuckets(): ReceivableBuckets {
  return Object.fromEntries(
    PAYABLE_AGEING_BUCKETS.map((b) => [b, ZERO]),
  ) as ReceivableBuckets;
}

export function receivableSummary(input: ReceivableInputs): ReceivableSummary {
  const buckets = emptyReceivableBuckets();
  let charged = ZERO;
  let refunded = ZERO;
  let credit = input.advances;
  let oldestDue: string | null = null;
  for (const inv of input.invoices) {
    charged = charged.add(inv.charged);
    refunded = refunded.add(inv.refunded);
    const out = invoiceOutstanding(inv.charged, inv.refunded, inv.allocated);
    if (out.gt(0)) {
      const b = payableAgeingBucket(daysBetween(inv.dueDate, input.today));
      buckets[b] = buckets[b].add(out);
      if (oldestDue === null || inv.dueDate < oldestDue)
        oldestDue = inv.dueDate;
    } else if (out.lt(0)) {
      credit = credit.add(out.neg());
    }
  }
  const open = PAYABLE_AGEING_BUCKETS.reduce((s, b) => s.add(buckets[b]), ZERO);
  return {
    charged,
    refunded,
    received: input.received,
    balance: charged.sub(refunded).sub(input.received),
    buckets,
    open,
    credit,
    overdue: open.sub(buckets.not_due),
    oldestDue,
  };
}

/**
 * Room left under a credit limit: limit − balance (never below zero). The
 * balance here is the ledger's (`charged − refunded − received`), so an
 * advance raises the room.
 */
export function availableCredit(limit: Decimal, balance: Decimal): Decimal {
  const room = limit.sub(balance);
  return room.gt(0) ? room : ZERO;
}

// ── Statement ──────────────────────────────────────────────────────────

export type ReceivableStatementKind =
  | 'opening'
  | 'invoice'
  | 'credit_note'
  | 'receipt';

export interface ReceivableStatementEntry {
  kind: ReceivableStatementKind;
  /** `YYYY-MM-DD`. */
  date: string;
  id: string;
  /** `INV2627/000123`, `CR-0003 · UPI`. */
  reference: string;
  /** What raised the receivable (bills put on account). */
  debit: Decimal;
  /** What lowered it (credit notes onto the account, receipts). */
  credit: Decimal;
  /** Stable order inside a day (ms). */
  at: number;
}

export interface ReceivableStatementRow extends ReceivableStatementEntry {
  balance: Decimal;
}

export interface ReceivableStatement {
  broughtForward: Decimal;
  rows: ReceivableStatementRow[];
  totalDebit: Decimal;
  totalCredit: Decimal;
  closing: Decimal;
}

const KIND_ORDER: Record<ReceivableStatementKind, number> = {
  // RX-45: the opening balance comes first on its day.
  opening: -1,
  invoice: 0,
  credit_note: 1,
  receipt: 2,
};

/**
 * A ledger-style statement over `[from, to]` (inclusive, either open): what
 * came before `from` is brought forward; rows in date order with the running
 * receivable.
 */
export function buildReceivableStatement(
  entries: readonly ReceivableStatementEntry[],
  from: string | null,
  to: string | null,
): ReceivableStatement {
  const sorted = [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.at - b.at ||
      a.id.localeCompare(b.id),
  );
  let balance = ZERO;
  let broughtForward = ZERO;
  let totalDebit = ZERO;
  let totalCredit = ZERO;
  const rows: ReceivableStatementRow[] = [];
  for (const e of sorted) {
    if (to && e.date > to) continue;
    const delta = e.debit.sub(e.credit);
    balance = balance.add(delta);
    if (from && e.date < from) {
      broughtForward = broughtForward.add(delta);
      continue;
    }
    totalDebit = totalDebit.add(e.debit);
    totalCredit = totalCredit.add(e.credit);
    rows.push({ ...e, balance });
  }
  return { broughtForward, rows, totalDebit, totalCredit, closing: balance };
}

/** A 2-dp amount from a validated number, exactly. */
export function amountOf(v: number | string): Decimal {
  return dec(String(v)).toDecimalPlaces(2);
}
