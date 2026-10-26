import { Prisma } from '@prisma/client';
import {
  INVOICE_TIME_SQL,
  LIVE_LINE_SQL,
  ORDER_LINES_SQL,
  invoiceWindowSql,
  jsonNumeric,
  type InstantWindow,
} from 'src/lib/reporting';

/**
 * RX-22: the offers report: how each scheme did over a period, from the
 * invoices themselves (the sales definition's window, `invoiceWindowSql`:
 * the tax point on the business's clock), per currency.
 *
 *   - bills    invoices whose pricing applied the scheme (`pricing.promotions`);
 *   - discount what it took off them (Σ its `amount`);
 *   - units    units on the live lines it has a share of (`items[].promotions`);
 *   - sales    what those lines sold for after every scheme and the line's own
 *              discount, before the bill discount: the line's `totalPrice`
 *              basis, so GST is inside it where prices include tax (MRP
 *              retail) and outside it otherwise, as the item reports read it.
 *
 * The figures are each invoice as it stands (a void that broke a set already
 * re-priced it). Returns are not netted out: a credit note keeps the scheme's
 * share it refunds on its own lines (ORD-4), so this report is the gross
 * view; documented in the PR.
 */

/** One business's window (HQ: each outlet on its own clock, clipped at its join). */
export interface OfferWindow {
  businessId: string;
  window: InstantWindow;
  /** HQ: only the outlet's own currency (a sale in an old currency is left out, as HQ sales do). */
  currency?: string;
}

export interface OfferRow {
  rid: string;
  currency: string;
  pid: string;
  name: string | null;
  bills: number;
  units: string;
  discount: string;
  sales: string;
}

const PROMOTIONS_SQL = Prisma.sql`jsonb_array_elements(CASE WHEN jsonb_typeof(o.pricing->'promotions') = 'array' THEN o.pricing->'promotions' ELSE '[]'::jsonb END) pr`;
const SHARES_SQL = Prisma.sql`jsonb_array_elements(CASE WHEN jsonb_typeof(li->'promotions') = 'array' THEN li->'promotions' ELSE '[]'::jsonb END) sh`;

/**
 * Per (business, currency, scheme): bills, units, discount and sales over the
 * given windows, in one statement. Every part filters on its own business id
 * (`invoiceWindowSql`); several businesses are read only by HQ, inside
 * `TenantContext.runCrossTenant`, over its `hqScope`.
 */
export function offerReportSql(parts: readonly OfferWindow[]): Prisma.Sql {
  if (parts.length === 0) throw new Error('offerReportSql: no business');
  const inv = parts.map(
    (p) => Prisma.sql`
      SELECT o.id, o.business_id AS rid, o.currency, o.items, o.pricing,
             ${INVOICE_TIME_SQL} AS ts
        FROM orders o
       WHERE ${invoiceWindowSql(p.businessId, p.window)}
         ${p.currency ? Prisma.sql`AND o.currency = ${p.currency}` : Prisma.empty}`,
  );
  const lineNet = Prisma.sql`GREATEST(0,
      ${jsonNumeric(Prisma.sql`li->'totalPrice'`)}
      - (SELECT COALESCE(SUM(${jsonNumeric(Prisma.sql`x->'amount'`)}), 0)
           FROM jsonb_array_elements(li->'promotions') x)
      - ${jsonNumeric(Prisma.sql`li->'lineDiscount'->'amount'`)})`;
  return Prisma.sql`
    WITH inv AS (${Prisma.join(inv, ' UNION ALL ')}),
    applied AS (
      SELECT o.rid, o.currency, pr->>'id' AS pid,
             (array_agg(pr->>'name' ORDER BY o.ts DESC))[1] AS name,
             COUNT(DISTINCT o.id)::int AS bills,
             SUM(${jsonNumeric(Prisma.sql`pr->'amount'`)}) AS discount
        FROM inv o CROSS JOIN LATERAL ${PROMOTIONS_SQL}
       WHERE COALESCE(pr->>'id', '') <> ''
       GROUP BY o.rid, o.currency, pr->>'id'
    ),
    lined AS (
      SELECT o.rid, o.currency, sh->>'id' AS pid,
             SUM(${jsonNumeric(Prisma.sql`li->'quantity'`)}) AS units,
             SUM(${lineNet}) AS sales
        FROM inv o
        CROSS JOIN LATERAL ${ORDER_LINES_SQL}
        CROSS JOIN LATERAL ${SHARES_SQL}
       WHERE ${LIVE_LINE_SQL} AND COALESCE(sh->>'id', '') <> ''
       GROUP BY o.rid, o.currency, sh->>'id'
    )
    SELECT a.rid, a.currency, a.pid, a.name, a.bills,
           COALESCE(l.units, 0)::text AS units,
           ROUND(a.discount, 2)::text AS discount,
           ROUND(COALESCE(l.sales, 0), 2)::text AS sales
      FROM applied a
      LEFT JOIN lined l ON l.rid = a.rid AND l.currency = a.currency AND l.pid = a.pid
     ORDER BY a.currency ASC, a.discount DESC, a.pid ASC`;
}

const cents = (s: string | number) => Math.round(Number(s) * 100);
const money = (c: number) => c / 100;

export interface OfferGroupOptions {
  /** False: money fields come back null. */
  money: boolean;
  /** Scheme id → scope (`brand` for the brand's HQ schemes). */
  brandIds: ReadonlySet<string>;
  /** HQ: outlet names, to split each scheme per outlet. */
  outletNames?: ReadonlyMap<string, string>;
}

export interface OfferOutletFigures {
  businessId: string;
  name: string;
  bills: number;
  units: number;
  discount: number | null;
  sales: number | null;
}

export interface OfferFigures {
  promotionId: string;
  name: string;
  scope: 'outlet' | 'brand';
  bills: number;
  units: number;
  discount: number | null;
  sales: number | null;
  outlets?: OfferOutletFigures[];
}

export interface OfferCurrency {
  currency: string;
  rows: OfferFigures[];
  /** Σ every scheme's discount (exact: each scheme's share is its own). */
  discount: number | null;
}

/**
 * Rows → per currency (never summed across currencies), per scheme, the
 * schemes with the most discount first; added up in paise so totals are
 * exact. Only the discount has a currency total: a bill (and a line) with
 * two schemes is in both rows, so bills and sales don't add up across rows.
 */
export function groupOfferRows(
  rows: readonly OfferRow[],
  opts: OfferGroupOptions,
): OfferCurrency[] {
  type Acc = {
    name: string;
    bills: number;
    units: number;
    discount: number;
    sales: number;
    outlets: OfferOutletFigures[];
  };
  const by = new Map<string, Map<string, Acc>>();
  for (const r of rows) {
    const cur: Map<string, Acc> = by.get(r.currency) ?? new Map<string, Acc>();
    by.set(r.currency, cur);
    const g: Acc = cur.get(r.pid) ?? {
      name: r.name?.trim() || 'Promotion',
      bills: 0,
      units: 0,
      discount: 0,
      sales: 0,
      outlets: [],
    };
    cur.set(r.pid, g);
    g.bills += Number(r.bills);
    g.units += Number(r.units);
    g.discount += cents(r.discount);
    g.sales += cents(r.sales);
    if (opts.outletNames) {
      g.outlets.push({
        businessId: r.rid,
        name: opts.outletNames.get(r.rid) ?? '',
        bills: Number(r.bills),
        units: Number(r.units),
        discount: opts.money ? money(cents(r.discount)) : null,
        sales: opts.money ? money(cents(r.sales)) : null,
      });
    }
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, schemes]) => {
      // Without revenue visibility the order can't rank by money either.
      const list = [...schemes.entries()].sort(([ia, a], [ib, b]) =>
        opts.money
          ? b.discount - a.discount || ia.localeCompare(ib)
          : b.bills - a.bills ||
            b.units - a.units ||
            a.name.localeCompare(b.name) ||
            ia.localeCompare(ib),
      );
      const discount = list.reduce((t, [, g]) => t + g.discount, 0);
      return {
        currency,
        rows: list.map(([pid, g]) => ({
          promotionId: pid,
          name: g.name,
          scope: opts.brandIds.has(pid)
            ? ('brand' as const)
            : ('outlet' as const),
          bills: g.bills,
          units: g.units,
          discount: opts.money ? money(g.discount) : null,
          sales: opts.money ? money(g.sales) : null,
          ...(opts.outletNames && {
            outlets: [...g.outlets].sort(
              (a, b) =>
                (b.discount ?? 0) - (a.discount ?? 0) ||
                a.name.localeCompare(b.name),
            ),
          }),
        })),
        discount: opts.money ? money(discount) : null,
      };
    });
}
