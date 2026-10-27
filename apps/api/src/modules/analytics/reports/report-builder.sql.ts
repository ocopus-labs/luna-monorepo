import { Prisma } from '@prisma/client';
import { RECEIVED_PAYMENT_STATUSES } from '@ocopus/domain';
import { catalogItemAliasesSql } from 'src/modules/catalog';
import {
  CREDIT_NOTE_VALUE_SQL,
  CREDIT_NOTE_TAX_SQL,
  INVOICE_TIME_SQL,
  LIVE_LINE_SQL,
  ORDER_DISCOUNT_SQL,
  ORDER_LINES_SQL,
  ORDER_SERVICE_CHARGE_SQL,
  ORDER_TAX_SQL,
  ORDER_TOTAL_SQL,
  creditNoteWindowSql,
  invoiceWindowSql,
  jsonNumeric,
  localDaySql,
  localHourSql,
  type InstantWindow,
} from 'src/lib/reporting';
import type {
  ReportDimensionKey,
  ReportMetricKey,
} from '../dto/report-builder.dto';

/**
 * The report builder's SQL (BE-ANA-08). Composed only from `Prisma.sql`
 * fragments: identifiers come from the fixed maps below (keyed by a
 * whitelisted dimension/metric name), and every filter value is a bound
 * parameter. There is no `$queryRawUnsafe` and no string escaping.
 *
 * Facts are on the invoice basis (§3): an invoice's figures by its invoice
 * time, a credit note's by `refunded_at`, item lines from non-cancelled
 * lines of the window's invoices. Time dimensions are on the business clock.
 * A payment-method split allocates an invoice by the share each settled
 * payment applied to it (a ₹1,000 bill paid ₹300 cash + ₹700 card is ₹300 +
 * ₹700; surplus and overpayment refunds don't count); a credit note follows
 * the method of the payment it refunded.
 */

export interface BuilderFilters {
  staffId?: string;
  category?: string;
  paymentMethod?: string;
  orderSource?: string;
  orderStatus?: string;
}

export interface BuilderSpec {
  businessId: string;
  currency: string;
  timeZone: string;
  window: InstantWindow;
  dimensions: ReportDimensionKey[];
  metrics: ReportMetricKey[];
  filters: BuilderFilters;
  /** Validated sort: `[key, desc]`. */
  sort: Array<[string, boolean]>;
  limit: number;
}

export const ITEM_DIMENSIONS: ReadonlySet<string> = new Set([
  'menuItem',
  'category',
]);
export const ITEM_METRICS: ReadonlySet<string> = new Set([
  'itemQuantity',
  'itemSales',
]);
export const TIME_DIMENSIONS: ReadonlySet<string> = new Set([
  'date',
  'hour',
  'dayOfWeek',
]);

/** The dimension's key over a fact row `x` (ts, staff_id, source, method, key, category_id). */
function dimSql(d: ReportDimensionKey, tz: string): Prisma.Sql {
  switch (d) {
    case 'date':
      return localDaySql(Prisma.sql`x.ts`, tz);
    case 'hour':
      return Prisma.sql`lpad((${localHourSql(Prisma.sql`x.ts`, tz)})::text, 2, '0')`;
    case 'dayOfWeek':
      return Prisma.sql`(EXTRACT(ISODOW FROM (x.ts) AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::int)::text`;
    case 'staff':
      return Prisma.sql`COALESCE(x.staff_id, '')`;
    case 'orderSource':
      return Prisma.sql`x.source`;
    case 'paymentMethod':
      return Prisma.sql`x.method`;
    case 'menuItem':
      return Prisma.sql`x.key`;
    case 'category':
      return Prisma.sql`COALESCE(x.category_id, '')`;
  }
}

/** Order-level filters (bound values only), over `o`. */
function orderFiltersSql(
  f: BuilderFilters,
  lineLevel: boolean,
  businessId: string,
): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (f.staffId) parts.push(Prisma.sql`o.staff_id = ${f.staffId}`);
  if (f.orderSource) {
    parts.push(Prisma.sql`COALESCE(o.order_source, 'pos') = ${f.orderSource}`);
  }
  if (f.orderStatus) parts.push(Prisma.sql`o.status = ${f.orderStatus}`);
  // On order figures a category means "bills with a live line in it"; on
  // item lines the line itself is filtered (see `lineFactsSql`). CAT-8b: a
  // line of an adopted item counts in its brand item's category, as the line
  // facts count it, so line and bill figures under one filter reconcile.
  if (f.category && !lineLevel) {
    parts.push(Prisma.sql`EXISTS (
      SELECT 1 FROM ${ORDER_LINES_SQL}
      LEFT JOIN (${catalogItemAliasesSql(businessId)}) al
        ON al.alias_id = NULLIF(li->>'menuItemId', '')
      WHERE ${LIVE_LINE_SQL}
        AND COALESCE(al.category_id, NULLIF(li->>'categoryId', '')) = ${f.category})`);
  }
  return parts.length
    ? Prisma.sql`AND ${Prisma.join(parts, ' AND ')}`
    : Prisma.empty;
}

const SPLIT = (s: BuilderSpec) =>
  s.dimensions.includes('paymentMethod') || !!s.filters.paymentMethod;

/**
 * What a settled payment actually paid towards the bill, as
 * `paymentBreakdown().applied` reads it: its amount, less a gateway surplus
 * (`settlementInfo.excessAmount`) and less refunds recorded as returning an
 * overpayment (not credit notes). A ₹500 cash + ₹1,000 card payment on a
 * ₹1,000 bill with ₹500 of card overpayment refunded is ₹500 + ₹500.
 */
const APPLIED_SQL = Prisma.sql`GREATEST(0,
    p.amount
    - GREATEST(0, ${jsonNumeric(Prisma.sql`p.settlement_info->'excessAmount'`)})
    - COALESCE((SELECT SUM(GREATEST(0, ${jsonNumeric(Prisma.sql`re->'overpaymentAmount'`)}))
                FROM unnest(p.refunds) re), 0))`;

/** Settled-payment shares of an invoice `i` by applied amount (weights sum to 1). */
function allocationSql(): Prisma.Sql {
  return Prisma.sql`LEFT JOIN LATERAL (
      SELECT a.method,
             COALESCE(a.applied / NULLIF(SUM(a.applied) OVER (), 0),
                      1.0 / COUNT(*) OVER ()) AS w
      FROM (
        SELECT p.method, ${APPLIED_SQL} AS applied
        FROM payments p
        WHERE p.order_id = i.order_id
          AND p.business_id = i.rid
          AND p.deleted_at IS NULL
          AND p.status IN (${Prisma.join([...RECEIVED_PAYMENT_STATUSES])})
          AND p.verification IS DISTINCT FROM 'disputed'
      ) a
    ) pm ON TRUE`;
}

/** Invoice and credit-note facts (order metrics). */
function orderFactsSql(s: BuilderSpec): Prisma.Sql {
  const split = SPLIT(s);
  const methodFilter = s.filters.paymentMethod
    ? Prisma.sql`WHERE f.method = ${s.filters.paymentMethod}`
    : Prisma.empty;
  const inv = Prisma.sql`
    SELECT o.id AS order_id, o.business_id AS rid, o.staff_id,
           COALESCE(o.order_source, 'pos') AS source,
           ${INVOICE_TIME_SQL} AS ts,
           ${ORDER_TOTAL_SQL} AS total, ${ORDER_TAX_SQL} AS tax,
           ${ORDER_DISCOUNT_SQL} AS discount, ${ORDER_SERVICE_CHARGE_SQL} AS service_charge
    FROM orders o
    WHERE ${invoiceWindowSql(s.businessId, s.window)}
      AND o.currency = ${s.currency}
      ${orderFiltersSql(s.filters, false, s.businessId)}`;
  const invFacts = split
    ? Prisma.sql`
      SELECT i.order_id, i.staff_id, i.source, i.ts,
             COALESCE(pm.method, 'none') AS method,
             'inv' AS kind,
             i.total * COALESCE(pm.w, 1) AS gross,
             i.tax * COALESCE(pm.w, 1) AS tax,
             i.discount * COALESCE(pm.w, 1) AS discount,
             i.service_charge * COALESCE(pm.w, 1) AS service_charge,
             0::numeric AS cv, 0::numeric AS cn_tax
      FROM (${inv}) i ${allocationSql()}`
    : Prisma.sql`
      SELECT i.order_id, i.staff_id, i.source, i.ts, ''::text AS method,
             'inv' AS kind, i.total AS gross, i.tax, i.discount, i.service_charge,
             0::numeric AS cv, 0::numeric AS cn_tax
      FROM (${inv}) i`;
  // QA-F1 (RCP-5): a line return refunded over several payments carries ONE
  // credit note, on its first refund. Split by payment method, the note is
  // spread over the return's refunds by the money each gave back (`sib`), as
  // the invoice side is spread by what each payment applied; a refund that
  // is no line return keeps its own method. (Older returns had a note per
  // refund in proportion to its amount, so spreading them changes nothing.)
  const cnSiblings = split
    ? Prisma.sql`
      LEFT JOIN LATERAL (
        SELECT sr.refund_ids FROM sales_returns sr
        WHERE sr.business_id = rf.business_id AND sr.order_id = o.id
          AND rf.id = ANY(sr.refund_ids)
        LIMIT 1
      ) ret ON TRUE
      LEFT JOIN LATERAL (
        SELECT sp.method,
               srf.amount / NULLIF(SUM(srf.amount) OVER (), 0) AS w
        FROM refunds srf
        JOIN payments sp ON sp.id = srf.payment_id AND sp.business_id = srf.business_id
        WHERE srf.business_id = rf.business_id
          AND srf.status = 'completed'
          AND srf.id = ANY(ret.refund_ids)
      ) sib ON ret.refund_ids IS NOT NULL`
    : Prisma.empty;
  const share = split ? Prisma.sql` * COALESCE(sib.w, 1)` : Prisma.empty;
  const cnFacts = Prisma.sql`
      SELECT o.id AS order_id, o.staff_id, COALESCE(o.order_source, 'pos') AS source,
             rf.refunded_at AS ts,
             ${split ? Prisma.sql`COALESCE(sib.method, p.method, 'none')` : Prisma.sql`''::text`} AS method,
             'cn' AS kind,
             0::numeric AS gross, 0::numeric AS tax, 0::numeric AS discount,
             0::numeric AS service_charge,
             ${CREDIT_NOTE_VALUE_SQL}${share} AS cv,
             ${CREDIT_NOTE_TAX_SQL}${share} AS cn_tax
      FROM refunds rf
      JOIN payments p ON p.id = rf.payment_id
      JOIN orders o ON o.id = p.order_id
      ${cnSiblings}
      WHERE ${creditNoteWindowSql(s.businessId, s.window)}
        AND o.currency = ${s.currency}
        AND ${CREDIT_NOTE_VALUE_SQL} > 0
        ${orderFiltersSql(s.filters, false, s.businessId)}`;
  return Prisma.sql`SELECT * FROM (${invFacts} UNION ALL ${cnFacts}) f ${methodFilter}`;
}

/**
 * Item-line facts (item metrics): non-cancelled lines of the invoices.
 * CAT-8b: an adopted item's lines are keyed (and categorised) as the brand
 * item it was adopted into (`catalog_item_aliases`), so the menu-item and
 * category dimensions group its history with the brand item; the category
 * filter applies to that category. Totals are unchanged.
 */
function lineFactsSql(s: BuilderSpec): Prisma.Sql {
  const qty = jsonNumeric(Prisma.sql`li->'quantity'`);
  const cat = s.filters.category
    ? Prisma.sql`WHERE f.category_id = ${s.filters.category}`
    : Prisma.empty;
  return Prisma.sql`
    SELECT f.* FROM (
      SELECT l.order_id, l.staff_id, l.source, l.ts, l.method,
             COALESCE(a.item_id, l.key) AS key,
             l.name,
             COALESCE(a.category_id, l.category_id) AS category_id,
             l.quantity, l.value
      FROM (
        SELECT o.id AS order_id, o.staff_id, COALESCE(o.order_source, 'pos') AS source,
               ${INVOICE_TIME_SQL} AS ts, ''::text AS method,
               COALESCE(NULLIF(li->>'menuItemId', ''), 'name:' || COALESCE(li->>'name', '')) AS key,
               NULLIF(li->>'menuItemId', '') AS menu_item_id,
               li->>'name' AS name,
               NULLIF(li->>'categoryId', '') AS category_id,
               CASE WHEN ${qty} > 0 THEN ${qty} ELSE 1 END AS quantity,
               ${jsonNumeric(Prisma.sql`li->'totalPrice'`)} AS value
        FROM orders o
        CROSS JOIN LATERAL ${ORDER_LINES_SQL}
        WHERE ${invoiceWindowSql(s.businessId, s.window)}
          AND o.currency = ${s.currency}
          AND ${LIVE_LINE_SQL}
          ${orderFiltersSql(s.filters, true, s.businessId)}
      ) l
      LEFT JOIN (${catalogItemAliasesSql(s.businessId)}) a ON a.alias_id = l.menu_item_id
    ) f ${cat}`;
}

const D_ALIASES = [Prisma.sql`d0`, Prisma.sql`d1`];

/** `x.<dim> AS d0, … AS d1` (constant '' when absent or for totals). */
function dimSelect(s: BuilderSpec, grouped: boolean): Prisma.Sql {
  return Prisma.join(
    [0, 1].map((i) => {
      const d = s.dimensions[i];
      return grouped && d
        ? Prisma.sql`${dimSql(d, s.timeZone)} AS ${D_ALIASES[i]}`
        : Prisma.sql`''::text AS ${D_ALIASES[i]}`;
    }),
    ', ',
  );
}

function needsOrders(s: BuilderSpec): boolean {
  return s.metrics.some((m) => !ITEM_METRICS.has(m));
}

function needsLines(s: BuilderSpec): boolean {
  return s.metrics.some((m) => ITEM_METRICS.has(m));
}

/**
 * The grouped statement (or, `grouped = false`, the one-row totals over the
 * whole filtered set). Columns: d0, d1, item_name (menuItem only), bills,
 * gross, cv, tax, cn_tax, discount, service_charge, quantity, item_value.
 */
function aggregateSql(s: BuilderSpec, grouped: boolean): Prisma.Sql {
  const ctes: Prisma.Sql[] = [];
  if (needsOrders(s)) {
    ctes.push(Prisma.sql`go AS (
      SELECT d0, d1,
             COUNT(DISTINCT order_id) FILTER (WHERE kind = 'inv')::int AS bills,
             SUM(gross) AS gross, SUM(cv) AS cv, SUM(tax) AS tax,
             SUM(cn_tax) AS cn_tax, SUM(discount) AS discount,
             SUM(service_charge) AS service_charge
      FROM (SELECT ${dimSelect(s, grouped)}, x.* FROM (${orderFactsSql(s)}) x) a
      GROUP BY d0, d1)`);
  }
  if (needsLines(s)) {
    ctes.push(Prisma.sql`gi AS (
      SELECT d0, d1,
             (array_agg(name ORDER BY ts DESC))[1] AS item_name,
             SUM(quantity) AS quantity, SUM(value) AS item_value
      FROM (SELECT ${dimSelect(s, grouped)}, x.* FROM (${lineFactsSql(s)}) x) a
      GROUP BY d0, d1)`);
  }
  const o = needsOrders(s);
  const l = needsLines(s);
  const body =
    o && l
      ? Prisma.sql`
        SELECT COALESCE(go.d0, gi.d0) AS d0, COALESCE(go.d1, gi.d1) AS d1,
               gi.item_name, go.bills, go.gross, go.cv, go.tax, go.cn_tax,
               go.discount, go.service_charge, gi.quantity, gi.item_value
        FROM go FULL OUTER JOIN gi ON gi.d0 = go.d0 AND gi.d1 = go.d1`
      : o
        ? Prisma.sql`
        SELECT d0, d1, NULL::text AS item_name, bills, gross, cv, tax, cn_tax,
               discount, service_charge, NULL::numeric AS quantity,
               NULL::numeric AS item_value
        FROM go`
        : Prisma.sql`
        SELECT d0, d1, item_name, NULL::int AS bills, NULL::numeric AS gross,
               NULL::numeric AS cv, NULL::numeric AS tax, NULL::numeric AS cn_tax,
               NULL::numeric AS discount, NULL::numeric AS service_charge,
               quantity, item_value
        FROM gi`;
  return Prisma.sql`WITH ${Prisma.join(ctes, ', ')} ${body}`;
}

/** A sortable expression per key, over the aggregate's columns `g`. */
function sortExpr(key: string, s: BuilderSpec): Prisma.Sql | null {
  const di = s.dimensions.indexOf(key as ReportDimensionKey);
  if (di >= 0) {
    // Numeric dimensions sort as numbers; the others as text.
    return key === 'hour' || key === 'dayOfWeek'
      ? Prisma.sql`NULLIF(g.${D_ALIASES[di]}, '')::int`
      : Prisma.sql`g.${D_ALIASES[di]}`;
  }
  if (!s.metrics.includes(key as ReportMetricKey)) return null;
  const map: Record<ReportMetricKey, Prisma.Sql> = {
    netSales: Prisma.sql`(COALESCE(g.gross, 0) - COALESCE(g.cv, 0))`,
    grossSales: Prisma.sql`COALESCE(g.gross, 0)`,
    refunds: Prisma.sql`COALESCE(g.cv, 0)`,
    bills: Prisma.sql`COALESCE(g.bills, 0)`,
    averageBill: Prisma.sql`(g.gross / NULLIF(g.bills, 0))`,
    discounts: Prisma.sql`COALESCE(g.discount, 0)`,
    tax: Prisma.sql`(COALESCE(g.tax, 0) - COALESCE(g.cn_tax, 0))`,
    serviceCharge: Prisma.sql`COALESCE(g.service_charge, 0)`,
    itemQuantity: Prisma.sql`COALESCE(g.quantity, 0)`,
    itemSales: Prisma.sql`COALESCE(g.item_value, 0)`,
  };
  return map[key as ReportMetricKey];
}

/** Default order: time dimensions ascending, else the first metric descending. */
function orderBySql(s: BuilderSpec): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  const sort: Array<[string, boolean]> = s.sort.length
    ? s.sort
    : TIME_DIMENSIONS.has(s.dimensions[0])
      ? [[s.dimensions[0], false]]
      : [[s.metrics[0], true]];
  for (const [key, desc] of sort) {
    const e = sortExpr(key, s);
    if (e) {
      parts.push(
        desc
          ? Prisma.sql`${e} DESC NULLS LAST`
          : Prisma.sql`${e} ASC NULLS LAST`,
      );
    }
  }
  // A stable tie-break so a re-run lists rows in the same order.
  parts.push(Prisma.sql`g.d0 ASC`, Prisma.sql`g.d1 ASC`);
  return Prisma.join(parts, ', ');
}

/** Grouped rows, at most `limit`, with the total row count. */
export function rowsSql(s: BuilderSpec): Prisma.Sql {
  return Prisma.sql`
    SELECT g.*, (COUNT(*) OVER ())::int AS total_rows
    FROM (${aggregateSql(s, true)}) g
    ORDER BY ${orderBySql(s)}
    LIMIT ${s.limit}`;
}

/** One row: the totals over every group (the TOTAL row). */
export function totalsSql(s: BuilderSpec): Prisma.Sql {
  return Prisma.sql`SELECT g.* FROM (${aggregateSql(s, false)}) g`;
}
