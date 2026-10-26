import { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES } from '@ocopus/domain';

/**
 * SQL building blocks for the one definition of sales (analytics-brief §3,
 * §7.1). Every money figure in the API that claims to be "sales" is built
 * from these, so the home, analytics, orders/stats, inventory variance and
 * the account rollup agree with the GST return to the paisa.
 *
 * Aliases are fixed: `o` is `orders`, `rf` is `refunds`, `p` is `payments`.
 * Fragments that take no values are plain `Prisma.raw`-free `Prisma.sql`
 * pieces, safe to repeat inside one statement.
 */

/** Restaurants a query is scoped to (one business, or an account's outlets). */
export type RestaurantScope = string | readonly string[];

/** A half-open instant window `[start, end)`. */
export interface InstantWindow {
  start: Date;
  end: Date;
}

const idsOf = (scope: RestaurantScope): string[] =>
  typeof scope === 'string' ? [scope] : [...scope];

/** `<column> IN (...)` for the scope; an empty scope matches nothing. */
export function inScope(
  column: Prisma.Sql,
  scope: RestaurantScope,
): Prisma.Sql {
  const ids = idsOf(scope);
  if (ids.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`${column} IN (${Prisma.join(ids)})`;
}

/**
 * A number from order JSON as `numeric`, the way `tax-value.ts` `dec()`
 * reads it: a JSON number, or a numeric string; anything else (missing,
 * null, junk) is 0. Never a cast error on a bad row.
 */
export function jsonNumeric(json: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE jsonb_typeof(${json})
    WHEN 'number' THEN (${json})::numeric
    WHEN 'string' THEN (CASE WHEN (${json} #>> '{}') ~ '^\\s*[-+]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)([eE][-+]?[0-9]+)?\\s*$'
      THEN trim(${json} #>> '{}')::numeric ELSE 0 END)
    ELSE 0 END)`;
}

/** Invoice value: `pricing.total` (items − discount + service charge + tax + fees). */
export const ORDER_TOTAL_SQL = jsonNumeric(Prisma.sql`o.pricing->'total'`);

/** Tax on the invoice: `pricing.taxAmount`. */
export const ORDER_TAX_SQL = jsonNumeric(Prisma.sql`o.pricing->'taxAmount'`);

/** Order-level discount (`discountAmount`, or the legacy `discount` key). */
export const ORDER_DISCOUNT_SQL = jsonNumeric(
  Prisma.sql`COALESCE(NULLIF(o.pricing->'discountAmount', 'null'::jsonb), o.pricing->'discount')`,
);

/** Service charge on the invoice. */
export const ORDER_SERVICE_CHARGE_SQL = jsonNumeric(
  Prisma.sql`o.pricing->'serviceCharge'`,
);

/**
 * Taxable value of an order (BE-FIN-06), exactly `orderTaxableValue()`: the
 * sum of the tax breakdown's per-line taxable values when there is a
 * breakdown, else `subtotal − discount + service charge`, floored at 0.
 */
export const ORDER_TAXABLE_SQL = Prisma.sql`(CASE
    WHEN jsonb_typeof(o.pricing->'taxBreakdown'->'items') = 'array'
     AND jsonb_array_length(o.pricing->'taxBreakdown'->'items') > 0
    THEN (SELECT COALESCE(SUM(${jsonNumeric(Prisma.sql`bi->'taxableValue'`)}), 0)
          FROM jsonb_array_elements(o.pricing->'taxBreakdown'->'items') bi)
    ELSE GREATEST(0, ${jsonNumeric(Prisma.sql`o.pricing->'subtotal'`)} - ${ORDER_DISCOUNT_SQL} + ${ORDER_SERVICE_CHARGE_SQL})
  END)`;

/**
 * The tax point of an invoice: when it was issued (D10), or the earlier time
 * of supply of a sale taken offline and invoiced at sync (OFF-05a,
 * `supplied_at`, CGST s.13(2)(a)); unstamped legacy rows fall back to
 * creation. Sales and GST periods both bucket by it.
 */
export const INVOICE_TIME_SQL = Prisma.sql`COALESCE(o.supplied_at, o.invoiced_at, o.created_at)`;

/**
 * The invoices of a window, exactly `invoiceWindowWhere()` minus the
 * currency (callers filter or count it): orders not deleted whose tax point
 * (`INVOICE_TIME_SQL`: the time of supply of an offline sale, else the
 * invoice date) falls in `[start, end)`, or settled orders never stamped
 * created in it.
 */
export function invoiceWindowSql(
  scope: RestaurantScope,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`${inScope(Prisma.sql`o.business_id`, scope)}
    AND o.deleted_at IS NULL
    AND (
      (o.supplied_at >= ${w.start} AND o.supplied_at < ${w.end})
      OR (o.supplied_at IS NULL
          AND o.invoiced_at >= ${w.start} AND o.invoiced_at < ${w.end})
      OR (o.invoiced_at IS NULL
          AND o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])})
          AND o.created_at >= ${w.start} AND o.created_at < ${w.end})
    )`;
}

/**
 * Credit notes of a window, as `loadCreditNotes()` reads them for sales:
 * COMPLETED refunds refunded in `[start, end)` against an invoiced order of
 * the same tenant (the refund, its payment and its order all carry the
 * restaurant). AG-04: this includes refunds of 9(5) app orders, which are
 * sales refunds; the GST return alone moves them out of its credit notes and
 * nets them in Table 14(b) (`loadCreditNotes` with its default regime). Needs
 * `refunds rf JOIN payments p ON p.id = rf.payment_id JOIN orders o ON o.id = p.order_id`.
 */
export function creditNoteWindowSql(
  scope: RestaurantScope,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`${inScope(Prisma.sql`rf.business_id`, scope)}
    AND rf.status = 'completed'
    AND rf.refunded_at >= ${w.start} AND rf.refunded_at < ${w.end}
    AND p.business_id = rf.business_id
    AND o.business_id = rf.business_id
    AND o.deleted_at IS NULL
    AND (o.invoice_number IS NOT NULL
         OR o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])}))`;
}

/** Credit-note value of a refund (`creditNoteValue()`): legacy rows count in full. */
export const CREDIT_NOTE_VALUE_SQL = Prisma.sql`ROUND(COALESCE(rf.credit_note_amount, rf.amount)::numeric, 2)`;

/**
 * A credit note's share of its invoice (`creditNoteFor()`): value ÷ invoice
 * total, capped at 1; 0 when the invoice total is not positive.
 */
export const CREDIT_NOTE_RATIO_SQL = Prisma.sql`(CASE WHEN ${ORDER_TOTAL_SQL} > 0
    THEN LEAST(1, ${CREDIT_NOTE_VALUE_SQL} / ${ORDER_TOTAL_SQL}) ELSE 0 END)`;

/**
 * A credit note's tax and taxable value (`creditNoteFor()`): its own when the
 * refund carries them (ORD-4: a line return's notes hold the returned lines'
 * values), else pro-rata to the invoice, rounded to the paisa per note.
 */
export const CREDIT_NOTE_TAX_SQL = Prisma.sql`COALESCE(rf.credit_note_tax,
    ROUND(${ORDER_TAX_SQL} * ${CREDIT_NOTE_RATIO_SQL}, 2))`;
export const CREDIT_NOTE_TAXABLE_SQL = Prisma.sql`COALESCE(rf.credit_note_taxable,
    ROUND(${ORDER_TAXABLE_SQL} * ${CREDIT_NOTE_RATIO_SQL}, 2))`;

/**
 * Credit notes as rows: `cv` (value), `cn_tax` and `cn_taxable` (pro-rata,
 * each rounded to the paisa per note as the GST return rounds them), the
 * order's currency, source and staff, and when it was refunded. Zero-value
 * refunds are not credit notes.
 */
export function creditNoteRowsSql(
  scope: RestaurantScope,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`
    SELECT rf.business_id AS rid,
           o.currency,
           o.order_source,
           o.staff_id,
           rf.refunded_at AS ts,
           ${CREDIT_NOTE_VALUE_SQL} AS cv,
           ${CREDIT_NOTE_TAX_SQL} AS cn_tax,
           ${CREDIT_NOTE_TAXABLE_SQL} AS cn_taxable
    FROM refunds rf
    JOIN payments p ON p.id = rf.payment_id
    JOIN orders o ON o.id = p.order_id
    WHERE ${creditNoteWindowSql(scope, w)}
      AND ${CREDIT_NOTE_VALUE_SQL} > 0`;
}

/** Invoices as rows: value, tax, taxable value, discount, service charge. */
export function invoiceRowsSql(
  scope: RestaurantScope,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`
    SELECT o.business_id AS rid,
           o.currency,
           o.order_source,
           o.staff_id,
           ${INVOICE_TIME_SQL} AS ts,
           ${ORDER_TOTAL_SQL} AS total,
           ${ORDER_TAX_SQL} AS tax,
           ${ORDER_TAXABLE_SQL} AS taxable,
           ${ORDER_DISCOUNT_SQL} AS discount,
           ${ORDER_SERVICE_CHARGE_SQL} AS service_charge
    FROM orders o
    WHERE ${invoiceWindowSql(scope, w)}`;
}

/** `YYYY-MM-DD` of a UTC-instant column on the business's wall clock (D5). */
export function localDaySql(ts: Prisma.Sql, timeZone: string): Prisma.Sql {
  return Prisma.sql`to_char((${ts}) AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD')`;
}

/** Hour 0–23 of a UTC-instant column on the business's wall clock. */
export function localHourSql(ts: Prisma.Sql, timeZone: string): Prisma.Sql {
  return Prisma.sql`EXTRACT(HOUR FROM (${ts}) AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::int`;
}

/** A line that still counts (BE-ANA-05): cancelled lines never do. */
export const LIVE_LINE_SQL = Prisma.sql`COALESCE(li->>'status', '') <> 'cancelled'`;

/** The order's lines, `li`, tolerant of a non-array `items`. */
export const ORDER_LINES_SQL = Prisma.sql`jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li`;

// ── RX-33: the line dimensions. One definition, read by the rollup writer
// (`sales_daily_items`) and the live line readers, so a rolled-up day and a
// live one can never disagree. Each needs `o` (orders) and `li` (the line).

/** Units on a line: a line without a positive quantity counts as 1 (as the GST HSN summary counts it). */
export const LINE_QUANTITY_SQL = Prisma.sql`(CASE WHEN ${jsonNumeric(Prisma.sql`li->'quantity'`)} > 0 THEN ${jsonNumeric(Prisma.sql`li->'quantity'`)} ELSE 1 END)`;

/** The gross line (`totalPrice`): before any discount, excl. tax. */
export const LINE_VALUE_SQL = jsonNumeric(Prisma.sql`li->'totalPrice'`);

/** The line's variant (`variantId`), '' for none. */
export const LINE_VARIANT_SQL = Prisma.sql`COALESCE(NULLIF(li->>'variantId', ''), '')`;

/**
 * The line's salesperson (RX-20): its own `soldBy`, else the order's
 * `sales_staff_id`, '' for none: who rang the line, as stored. Commission
 * picks the seller the same way at sale time; a later re-price can pay a
 * deactivated line seller's commission to the order's salesperson instead
 * (`syncSalesCommissionsTx`), so the report shows who sold, commission
 * shows who is paid.
 */
export const LINE_SELLER_SQL = Prisma.sql`COALESCE(NULLIF(li->>'soldBy', ''), NULLIF(o.sales_staff_id, ''), '')`;

/**
 * What came off the line before the order discount: its RX-20 line
 * discount (`lineDiscount.amount`) plus its RX-21 scheme shares
 * (`promotions[].amount`, each floored at 0 like `linePromotionAmount`).
 * 0 on every line before RX-20; never a cast error on a bad row.
 */
export const LINE_DISCOUNT_SQL = Prisma.sql`(GREATEST(0, ${jsonNumeric(Prisma.sql`li->'lineDiscount'->'amount'`)})
    + (SELECT COALESCE(SUM(GREATEST(0, ${jsonNumeric(Prisma.sql`lp->'amount'`)})), 0)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(li->'promotions') = 'array'
         THEN li->'promotions' ELSE '[]'::jsonb END) lp))`;

/** The variant label and SKU the line was sold under (null when none). */
export const LINE_VARIANT_LABEL_SQL = Prisma.sql`NULLIF(li->'variant'->>'label', '')`;
export const LINE_SKU_SQL = Prisma.sql`NULLIF(li->'variant'->>'sku', '')`;

/**
 * Per order: the credit-note value of its COMPLETED refunds, as a LATERAL
 * subquery yielding `credited` (tenant-scoped on payment and refund;
 * soft-deleted payments skipped). The per-order net-spend building block
 * the customer aggregates use (`customer-view.ts`): a customer's lifetime
 * spend, netted on the order. Deliberately not the period credit note
 * above (`creditNoteWindowSql`, the GST rule), which dates a refund by when
 * it was made and, like the return, does not skip a deleted payment (only a
 * payment holding no money can be deleted).
 */
export const ORDER_CREDITED_LATERAL_SQL = Prisma.sql`LEFT JOIN LATERAL (
      SELECT SUM(COALESCE(rf.credit_note_amount, rf.amount)) AS credited
      FROM refunds rf
      JOIN payments p ON p.id = rf.payment_id
      WHERE p.order_id = o.id
        AND p.business_id = o.business_id
        AND p.deleted_at IS NULL
        AND rf.business_id = o.business_id
        AND rf.status = 'completed'
    ) r ON TRUE`;
