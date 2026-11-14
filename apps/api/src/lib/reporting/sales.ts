import { Prisma } from '@prisma/client';
import {
  creditNoteRowsSql,
  invoiceRowsSql,
  invoiceWindowSql,
  jsonNumeric,
  localDaySql,
  localHourSql,
  type InstantWindow,
  type RestaurantScope,
} from './sql';

/**
 * The one definition of sales (analytics-brief §3, M1–M9, BE-ANA-01).
 *
 * An *invoice* is an order whose invoice date (`invoicedAt`, D10) falls in
 * the window (a settled, unstamped legacy order: its creation); a *credit
 * note* is a COMPLETED refund refunded in the window, valued at its
 * credit-note amount. Refunds reduce the period they were made in, so a
 * day can be negative. Everything is in one currency (the business's);
 * rows in another are excluded and counted, never added. Decimal maths in
 * SQL; each credit note's tax and taxable value are rounded per note, as
 * the GST return rounds them, and totals are rounded once at the end.
 *
 * Net sales equals the GST page's `invoices.invoiceValue − creditNotes.value`
 * for the same window (proven by `sales.spec.ts` against `buildGstReturn`).
 * It is deliberately NOT the payments summary ("Money taken", cash basis).
 */

/** A raw query client (`PrismaService`, a transaction, or a test double). */
export type ReportingClient = {
  $queryRaw: <T = unknown>(
    query: Prisma.Sql,
  ) => Prisma.PrismaPromise<T> | Promise<T>;
};

export interface SalesQuery {
  scope: RestaurantScope;
  /** The business currency; other currencies are excluded. */
  currency: string;
  window: InstantWindow;
}

export interface ExcludedRows {
  /** Invoices and credit notes in the window in another currency. */
  count: number;
  currencies: string[];
}

export interface SalesFigures {
  /** M1 Net sales: gross − refunds. */
  netSales: number;
  /** M2 Gross sales: Σ invoice value. */
  grossSales: number;
  /** M3 Refunds: Σ credit-note value. */
  refunds: number;
  /** M4 Taxable value, net of credit notes. */
  taxableValue: number;
  /** M5 Tax, net of credit notes. */
  tax: number;
  /** M6 Discounts on the period's invoices (not reversed by refunds). */
  discounts: number;
  /** M7 Service charge on the period's invoices. */
  serviceCharge: number;
  /** M8 Bills: invoices in the window. */
  bills: number;
  /** Credit notes in the window. */
  creditNotes: number;
  /** M9 Average bill: gross ÷ bills (D3); null with no bills. */
  averageBill: number | null;
  /** Invoice-side taxable value and tax, before credit notes (GST parity). */
  invoiceTaxableValue: number;
  invoiceTax: number;
  /** Credit-note-side taxable value and tax (GST parity). */
  creditNoteTaxableValue: number;
  creditNoteTax: number;
  excluded: ExcludedRows;
}

export type Num = Prisma.Decimal | number | string | null | undefined;

const D = (v: Num): Prisma.Decimal => {
  if (v instanceof Prisma.Decimal) return v;
  if (v === null || v === undefined || v === '') return new Prisma.Decimal(0);
  return new Prisma.Decimal(String(v));
};

/** Rounded to the paisa, half up, once. */
export const money = (v: Num): number =>
  D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();

/** Raw per-key sums of one sales statement (unrounded `numeric` as text). */
export interface SalesAggRow {
  k: string | null;
  bills: number | bigint | null;
  gross: Num;
  tax: Num;
  taxable: Num;
  discount: Num;
  service_charge: Num;
  notes: number | bigint | null;
  cn_value: Num;
  cn_tax: Num;
  cn_taxable: Num;
}

/** The grouping a sales query buckets by. */
export type SalesKey =
  | { by: 'none' }
  | { by: 'day'; timeZone: string }
  | { by: 'restaurant' }
  | { by: 'restaurant_day'; timeZone: string }
  | { by: 'source' }
  | { by: 'staff' }
  | { by: 'hour'; timeZone: string }
  /**
   * Fixed-length buckets counted from `origin` (a `YYYY-MM-DD` business
   * day): key `n` is days `origin + n·days … + days − 1`. The trend's weekly
   * grain uses it so a range and its comparison bucket identically.
   */
  | { by: 'bucket'; timeZone: string; origin: string; days: number };

function keySql(key: SalesKey): Prisma.Sql {
  switch (key.by) {
    case 'none':
      return Prisma.sql`''`;
    case 'day':
      return localDaySql(Prisma.sql`x.ts`, key.timeZone);
    case 'restaurant':
      return Prisma.sql`x.rid`;
    case 'restaurant_day':
      return Prisma.sql`x.rid || '|' || ${localDaySql(Prisma.sql`x.ts`, key.timeZone)}`;
    case 'source':
      return Prisma.sql`COALESCE(x.order_source, 'pos')`;
    case 'staff':
      return Prisma.sql`COALESCE(x.staff_id, '')`;
    case 'hour':
      return Prisma.sql`(${localHourSql(Prisma.sql`x.ts`, key.timeZone)})::text`;
    case 'bucket':
      return Prisma.sql`(floor(((${localDaySql(Prisma.sql`x.ts`, key.timeZone)})::date - ${key.origin}::date)::numeric / ${Math.max(1, Math.trunc(key.days))}))::int::text`;
  }
}

/** One statement: invoices and credit notes in `currency`, aggregated per key. */
function salesAggSql(q: SalesQuery, key: SalesKey): Prisma.Sql {
  const k = keySql(key);
  return Prisma.sql`
    WITH inv AS (
      SELECT ${k} AS k, x.* FROM (${invoiceRowsSql(q.scope, q.window)}) x
      WHERE x.currency = ${q.currency}
    ), cn AS (
      SELECT ${k} AS k, x.* FROM (${creditNoteRowsSql(q.scope, q.window)}) x
      WHERE x.currency = ${q.currency}
    ), ia AS (
      SELECT k, COUNT(*)::int AS bills,
             SUM(total)::text AS gross, SUM(tax)::text AS tax,
             SUM(taxable)::text AS taxable, SUM(discount)::text AS discount,
             SUM(service_charge)::text AS service_charge
      FROM inv GROUP BY k
    ), ca AS (
      SELECT k, COUNT(*)::int AS notes, SUM(cv)::text AS cn_value,
             SUM(cn_tax)::text AS cn_tax, SUM(cn_taxable)::text AS cn_taxable
      FROM cn GROUP BY k
    )
    SELECT COALESCE(ia.k, ca.k) AS k,
           ia.bills, ia.gross, ia.tax, ia.taxable, ia.discount, ia.service_charge,
           ca.notes, ca.cn_value, ca.cn_tax, ca.cn_taxable
    FROM ia FULL OUTER JOIN ca ON ca.k = ia.k`;
}

/** Invoices and credit notes in the window NOT in `currency` (BE-ANA-04). */
function excludedSql(q: SalesQuery): Prisma.Sql {
  return Prisma.sql`
    SELECT COUNT(*)::int AS count,
           COALESCE(array_agg(DISTINCT x.currency), '{}') AS currencies
    FROM (
      SELECT i.currency FROM (${invoiceRowsSql(q.scope, q.window)}) i WHERE i.currency <> ${q.currency}
      UNION ALL
      SELECT c.currency FROM (${creditNoteRowsSql(q.scope, q.window)}) c WHERE c.currency <> ${q.currency}
    ) x`;
}

export const EMPTY_EXCLUDED: ExcludedRows = { count: 0, currencies: [] };

/**
 * Invoices and credit notes of the window in another currency (BE-ANA-04),
 * for figures that sum the business currency without `salesFigures` (item
 * and category breakdowns), so they can say what they left out.
 */
export async function excludedRows(
  prisma: ReportingClient,
  q: SalesQuery,
): Promise<ExcludedRows> {
  const rows = await prisma.$queryRaw<
    Array<{ count: number; currencies: string[] | null }>
  >(excludedSql(q));
  const ex = rows[0];
  return {
    count: Number(ex?.count ?? 0),
    currencies: [...(ex?.currencies ?? [])].sort(),
  };
}

/**
 * Figures from raw sums, rounded once (also used by the rollup, which adds
 * raw sums from `sales_daily` and live windows before rounding).
 */
export function figuresOf(
  row: SalesAggRow | undefined,
  excluded: ExcludedRows,
): SalesFigures {
  const gross = money(row?.gross);
  const refunds = money(row?.cn_value);
  const bills = Number(row?.bills ?? 0);
  const invoiceTaxable = money(row?.taxable);
  const invoiceTax = money(row?.tax);
  const cnTaxable = money(row?.cn_taxable);
  const cnTax = money(row?.cn_tax);
  return {
    netSales: money(D(gross).minus(D(refunds))),
    grossSales: gross,
    refunds,
    taxableValue: money(D(invoiceTaxable).minus(D(cnTaxable))),
    tax: money(D(invoiceTax).minus(D(cnTax))),
    discounts: money(row?.discount),
    serviceCharge: money(row?.service_charge),
    bills,
    creditNotes: Number(row?.notes ?? 0),
    averageBill: bills > 0 ? money(D(gross).dividedBy(bills)) : null,
    invoiceTaxableValue: invoiceTaxable,
    invoiceTax,
    creditNoteTaxableValue: cnTaxable,
    creditNoteTax: cnTax,
    excluded,
  };
}

/** Raw sums per key for one window (the rollup combines these before rounding). */
export async function salesAggRows(
  prisma: ReportingClient,
  q: SalesQuery,
  key: SalesKey,
): Promise<SalesAggRow[]> {
  return prisma.$queryRaw<SalesAggRow[]>(salesAggSql(q, key));
}

/** M1–M9 for one window (one business or an explicit set of outlets). */
export async function salesFigures(
  prisma: ReportingClient,
  q: SalesQuery,
): Promise<SalesFigures> {
  const [rows, excluded] = await Promise.all([
    prisma.$queryRaw<SalesAggRow[]>(salesAggSql(q, { by: 'none' })),
    excludedRows(prisma, q),
  ]);
  return figuresOf(rows[0], excluded);
}

/**
 * Sales figures per key (day, outlet, outlet × day, source, staff, hour),
 * without `excluded`. Each key is rounded to the paisa on its own, so the
 * rows add up to the period figure exactly when order totals are whole
 * paisa (they are: pricing is rounded at write); a sub-paisa legacy total
 * could leave the rows a paisa off the total, never the total itself.
 */
export async function salesFiguresBy(
  prisma: ReportingClient,
  q: SalesQuery,
  key: Exclude<SalesKey, { by: 'none' }>,
): Promise<Map<string, SalesFigures>> {
  const rows = await prisma.$queryRaw<SalesAggRow[]>(salesAggSql(q, key));
  return new Map(
    rows.map((r) => [r.k ?? '', figuresOf(r, EMPTY_EXCLUDED)] as const),
  );
}

/**
 * CQ-5 (RE-8): net sales per business-clock hour, `[0..23]`, by the SAME
 * rule as the headline net sales (`salesFigures`): invoices at their tax
 * point less credit notes when refunded, business currency only. An unpaid
 * or waiting order is in no hour; a refund lowers the hour it was made in
 * (an hour can be negative, as a day can). The hours add up to the
 * headline, so the hour chart under "Net sales" never shows more than it.
 */
export async function netSalesByHour(
  prisma: ReportingClient,
  q: SalesQuery & { timeZone: string },
): Promise<number[]> {
  const byHour = await salesFiguresBy(prisma, q, {
    by: 'hour',
    timeZone: q.timeZone,
  });
  return Array.from(
    { length: 24 },
    (_, hour) => byHour.get(String(hour))?.netSales ?? 0,
  );
}

/** Every `YYYY-MM-DD` from `from` to `to`, inclusive (calendar arithmetic, no zone). */
export function dayKeys(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

export interface DaySales {
  date: string;
  netSales: number;
  grossSales: number;
  refunds: number;
  bills: number;
}

/**
 * Net/gross/refunds/bills per business day (D5) over inclusive keys
 * `from..to`, every day present (zeros where nothing happened).
 */
export async function salesByDay(
  prisma: ReportingClient,
  q: SalesQuery & { timeZone: string; from: string; to: string },
): Promise<DaySales[]> {
  const byDay = await salesFiguresBy(prisma, q, {
    by: 'day',
    timeZone: q.timeZone,
  });
  return dayKeys(q.from, q.to).map((date) => {
    const f = byDay.get(date);
    return {
      date,
      netSales: f?.netSales ?? 0,
      grossSales: f?.grossSales ?? 0,
      refunds: f?.refunds ?? 0,
      bills: f?.bills ?? 0,
    };
  });
}

/**
 * QA-F3 DSH-5: what moves item sales (gross lines, `totalPrice`) to the
 * invoice value besides the order discount, service charge and refunds, so
 * the reports bridge adds up with labelled parts instead of an "other" plug:
 *  - `lineDiscounts`: RX-20 line discounts + RX-21 scheme shares
 *    (`lineDiscountAmount` + `promotionAmount`), already off the subtotal;
 *  - `pointsDiscount`: loyalty points redeemed, a second bill discount;
 *  - `taxIncluded`: the part of `taxAmount` already inside tax-inclusive
 *    (MRP) line prices (TAX-2), so only `taxAmount − taxIncluded` is added;
 *  - `deliveryFees`: the delivery fee charged outside the items.
 * Over the window's invoices in the business currency (the same invoices
 * as `salesFigures`), read live from the stored pricing: `total` =
 * subtotal − discount − points + service charge + (tax − taxIncluded) +
 * delivery fee, and subtotal = Σ lines − line discounts.
 */
export interface InvoiceAdjustments {
  lineDiscounts: number;
  pointsDiscount: number;
  taxIncluded: number;
  deliveryFees: number;
}

export async function invoiceAdjustments(
  prisma: ReportingClient,
  q: SalesQuery,
): Promise<InvoiceAdjustments> {
  const p = (key: string) => jsonNumeric(Prisma.sql`o.pricing->${key}`);
  const rows = await prisma.$queryRaw<
    Array<{ line: Num; points: Num; included: Num; delivery: Num }>
  >(Prisma.sql`
    SELECT COALESCE(SUM(${p('lineDiscountAmount')} + ${p('promotionAmount')}), 0)::text AS line,
           COALESCE(SUM(${p('pointsDiscount')}), 0)::text AS points,
           COALESCE(SUM(${p('taxIncluded')}), 0)::text AS included,
           COALESCE(SUM(${p('deliveryFee')}), 0)::text AS delivery
    FROM orders o
    WHERE ${invoiceWindowSql(q.scope, q.window)}
      AND o.currency = ${q.currency}`);
  const r = rows[0];
  return {
    lineDiscounts: money(r?.line),
    pointsDiscount: money(r?.points),
    taxIncluded: money(r?.included),
    deliveryFees: money(r?.delivery),
  };
}
