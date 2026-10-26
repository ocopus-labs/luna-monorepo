import type { AccountingDocType } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { templateAccount, type AccountRef } from '../chart-of-accounts';
import {
  ZERO,
  buildLines,
  dec,
  paisa,
  type Dec,
  type DesiredEntry,
  type SignedLine,
} from '../journal-math';

/**
 * RX-29: the stock side of the books, projected from the **stock ledger**
 * (`stock_transactions`). The inventory leg of every entry here is the sum
 * of the `value` of the rows the document wrote (signed: in > 0, out < 0),
 * never a figure re-derived from the document, so the Stock in hand account
 * equals Σ stock ledger value per business by construction. The other leg
 * says why the stock moved:
 *
 *   sale / sale_reversal / return_restock   Cost of goods sold
 *   waste (any reason), and adjustments or count lines whose reason is a
 *     loss (expired, spoiled, damaged …)    Stock written off
 *   entry errors (data_error, wrong_unit, receiving_error,
 *     returned_to_supplier)                 Stock corrections
 *   a manual `add` without a reason         Stock added without a purchase
 *                                           (suspense: to review)
 *   production_out + production_in          Production cost variance (the
 *                                           batch's net; 0 when the prep
 *                                           took exactly what it used)
 *   any other adjustment / count line       Stock shrinkage and surplus
 *
 * Rows are grouped by their business calendar date (one entry per date), so
 * an entry never spans days. Pure.
 */

export interface StockRowSnapshot {
  id: string;
  kind: string;
  /** Signed ₹ (2 dp), null on legacy rows (no value: nothing to post). */
  value: unknown;
  reasonCode: string | null;
  performedAt: Date;
}

/** Reasons that write stock off (waste, damage, expiry). */
const WASTAGE_REASONS: ReadonlySet<string> = new Set([
  'expired',
  'spoiled',
  'spilled',
  'burnt_remade',
  'over_produced',
  'staff_meal',
  'tasting',
  'damaged',
  'void_after_prep',
  'not_logged_waste',
  'spillage',
  'over_portioning',
]);

/** Reasons that correct an earlier entry (not a real loss or gain). */
const CORRECTION_REASONS: ReadonlySet<string> = new Set([
  'data_error',
  'receiving_error',
  'wrong_unit',
  'returned_to_supplier',
]);

const COGS_KINDS: ReadonlySet<string> = new Set([
  'sale',
  'sale_reversal',
  'return_restock',
]);

/** The head on the other side of a stock row's value. */
export function stockContraAccount(
  kind: string,
  reasonCode: string | null | undefined,
): AccountRef {
  if (COGS_KINDS.has(kind)) return templateAccount('cogs');
  if (kind === 'production_in' || kind === 'production_out') {
    return templateAccount('production_variance');
  }
  if (kind === 'waste') return templateAccount('stock_adj.wastage');
  const reason = reasonCode ?? '';
  if (WASTAGE_REASONS.has(reason)) return templateAccount('stock_adj.wastage');
  if (CORRECTION_REASONS.has(reason)) {
    return templateAccount('stock_adj.correction');
  }
  if (kind === 'add' && !reason) return templateAccount('stock_adj.unsourced');
  return templateAccount('stock_adj.shrinkage');
}

/** Σ value of rows (signed, to the paisa). */
export function rowsValue(rows: readonly { value: unknown }[]): Dec {
  return rows.reduce((s, r) => s.plus(paisa(dec(r.value))), ZERO());
}

/**
 * One entry per business date: Dr/Cr Stock in hand by the rows' value, the
 * other side per `stockContraAccount`. `dateOf` may move a row's date (the
 * order projection dates consumption before the invoice on the invoice).
 */
export function stockRowEntries(
  rows: readonly StockRowSnapshot[],
  opts: {
    sourceType: AccountingDocType;
    sourceId: string;
    currency: string;
    timeZone: string;
    narration: string;
    dateOf?: (rowDate: string) => string;
  },
): DesiredEntry[] {
  const byDate = new Map<string, SignedLine[]>();
  for (const r of rows) {
    const value = paisa(dec(r.value));
    if (value.isZero()) continue;
    const raw = formatDateOnlyInTz(r.performedAt, opts.timeZone);
    const date = opts.dateOf ? opts.dateOf(raw) : raw;
    const list = byDate.get(date) ?? [];
    list.push(
      { account: templateAccount('inventory'), amount: value },
      {
        account: stockContraAccount(r.kind, r.reasonCode),
        amount: value.negated(),
      },
    );
    byDate.set(date, list);
  }
  return [...byDate.keys()].sort().flatMap((date) => {
    const lines = buildLines(byDate.get(date));
    return lines.length
      ? [
          {
            sourceType: opts.sourceType,
            sourceId: opts.sourceId,
            currency: opts.currency,
            documentDate: date,
            narration: opts.narration,
            lines,
          },
        ]
      : [];
  });
}

/**
 * An order's stock (perpetual COGS at the weighted average): its sale,
 * sale reversal, refund restock and void-after-prep waste rows. Consumption
 * posted before the invoice is dated on the invoice's tax point (`taxPoint`,
 * the same date the sales entry uses), so sales and their cost land in the
 * same period; a later return or void is dated on its own day. An order
 * never invoiced (still open, or cancelled) is dated on the rows' days.
 * Entries are `sales_invoice` entries of the order's unit.
 */
export function projectOrderStock(
  o: { id: string; label: string; rows: readonly StockRowSnapshot[] },
  ctx: { currency: string; timeZone: string; taxPoint: string | null },
): DesiredEntry[] {
  const tp = ctx.taxPoint;
  return stockRowEntries(o.rows, {
    sourceType: 'sales_invoice',
    sourceId: o.id,
    currency: ctx.currency,
    timeZone: ctx.timeZone,
    narration: `Cost of goods sold · ${o.label}`,
    dateOf: tp ? (d) => (d < tp ? tp : d) : undefined,
  });
}

/**
 * A stock movement with no document of its own (`stock_movement`): a manual
 * add / remove / waste / adjustment, or a production batch's rows.
 */
export function projectStockMovement(
  m: { docId: string; rows: readonly StockRowSnapshot[] },
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  const production = m.rows.some(
    (r) => r.kind === 'production_in' || r.kind === 'production_out',
  );
  return stockRowEntries(m.rows, {
    sourceType: 'stock_movement',
    sourceId: m.docId,
    currency: ctx.currency,
    timeZone: ctx.timeZone,
    narration: production ? 'Production batch' : 'Stock adjustment',
  });
}

/** A posted stock count (`stock_adjustment`, doc id = the count): its count_variance rows. */
export function projectStockCount(
  c: { id: string; label: string; rows: readonly StockRowSnapshot[] },
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  return stockRowEntries(c.rows, {
    sourceType: 'stock_adjustment',
    sourceId: c.id,
    currency: ctx.currency,
    timeZone: ctx.timeZone,
    narration: `Stock count ${c.label}`,
  });
}
