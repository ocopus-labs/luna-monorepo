import { Prisma } from '@prisma/client';
import {
  NON_MONEY_PAYMENT_METHODS,
  RECEIVED_PAYMENT_STATUSES,
} from '@ocopus/domain';
import {
  itemLinesSql,
  localDaySql,
  money,
  type InstantWindow,
  type ReportingClient,
} from 'src/lib/reporting';

/**
 * UI-4h: the store dashboard's context tiles (archetypes.md §3, Overview
 * reference): pieces sold and the share paid by UPI (or card), each with a
 * like-for-like comparison ("by this time last Tue") and a 14-day spark.
 * One statement each, tenant-scoped on `business_id`, business currency
 * only (other currencies are already counted in the overview's `excluded`).
 *
 * Windows: `range` the period shown, `cut` the period up to now (today:
 * opening → now; a past day: the whole day), `previous` the comparison
 * window ending at the same wall-clock time (`compareRange`), `spark` the
 * 14 business days ending `range.to`.
 */
export interface TileWindows {
  range: InstantWindow;
  cut: InstantWindow;
  previous: InstantWindow;
  spark: InstantWindow;
}

export interface WindowedFigure {
  range: number;
  cut: number;
  previous: number;
  /** Per business day of `spark` (`YYYY-MM-DD` keys; missing = 0). */
  byDay: Map<string, number>;
}

const inWindow = (ts: Prisma.Sql, w: InstantWindow) =>
  Prisma.sql`${ts} >= ${w.start} AND ${ts} < ${w.end}`;

/**
 * Items (pieces) sold: Σ quantity of the non-cancelled lines of the
 * window's invoices (tax point = `INVOICE_TIME_SQL`, the same lines as the
 * top items' `totalQuantity`), per window and per day of the spark.
 */
export async function itemsSoldWindows(
  prisma: ReportingClient,
  q: {
    businessId: string;
    currency: string;
    timeZone: string;
    windows: TileWindows;
  },
): Promise<WindowedFigure> {
  const w = q.windows;
  const lines = itemLinesSql({
    businessId: q.businessId,
    currency: q.currency,
    liveWindows: [w.range, w.previous, w.spark],
    rolled: [],
  });
  const ts = Prisma.sql`l.ts`;
  const rows = await prisma.$queryRaw<Array<{ k: string; q: string | null }>>(
    Prisma.sql`
    WITH l AS (${lines})
    SELECT k, SUM(quantity)::text AS q FROM (
      SELECT 'range' AS k, l.quantity FROM l WHERE ${inWindow(ts, w.range)}
      UNION ALL SELECT 'cut', l.quantity FROM l WHERE ${inWindow(ts, w.cut)}
      UNION ALL SELECT 'previous', l.quantity FROM l WHERE ${inWindow(ts, w.previous)}
      UNION ALL SELECT 'd:' || ${localDaySql(ts, q.timeZone)}, l.quantity FROM l WHERE ${inWindow(ts, w.spark)}
    ) x GROUP BY k`,
  );
  return windowed(rows.map((r) => ({ k: r.k, v: Number(r.q ?? 0) })));
}

export interface ShareWindows {
  /** Money received by the method, per window (business currency). */
  method: WindowedFigure;
  /** Money received by every money method, per window. */
  total: WindowedFigure;
}

/**
 * Money received by `method` against all money received, per window and
 * per day: payments taken in the window (`created_at`), received statuses
 * (completed, and those refunded since: the refund is its own day's, as in
 * the payments summary's gross), not deleted, not a disputed UPI, in the
 * business currency, receivable and stored-value tenders left out (they
 * aren't money received). Gross, like the summary's `byMethod.gross` (its `amount` is net).
 */
export async function paymentShareWindows(
  prisma: ReportingClient,
  q: {
    businessId: string;
    currency: string;
    timeZone: string;
    method: string;
    windows: TileWindows;
  },
): Promise<ShareWindows> {
  const w = q.windows;
  const ts = Prisma.sql`p.created_at`;
  const any = Prisma.sql`(${inWindow(ts, w.range)}) OR (${inWindow(ts, w.previous)}) OR (${inWindow(ts, w.spark)})`;
  const rows = await prisma.$queryRaw<
    Array<{ k: string; m: string | null; t: string | null }>
  >(Prisma.sql`
    WITH p AS (
      SELECT p.created_at, p.amount, (p.method = ${q.method}) AS hit
        FROM payments p
       WHERE p.business_id = ${q.businessId}
         AND p.deleted_at IS NULL
         AND p.currency = ${q.currency}
         AND p.status IN (${Prisma.join([...RECEIVED_PAYMENT_STATUSES])})
         AND p.method NOT IN (${Prisma.join([...NON_MONEY_PAYMENT_METHODS])})
         AND (p.verification IS NULL OR p.verification <> 'disputed')
         AND (${any})
    )
    SELECT k, SUM(amount) FILTER (WHERE hit)::text AS m, SUM(amount)::text AS t FROM (
      SELECT 'range' AS k, p.amount, p.hit FROM p WHERE ${inWindow(ts, w.range)}
      UNION ALL SELECT 'cut', p.amount, p.hit FROM p WHERE ${inWindow(ts, w.cut)}
      UNION ALL SELECT 'previous', p.amount, p.hit FROM p WHERE ${inWindow(ts, w.previous)}
      UNION ALL SELECT 'd:' || ${localDaySql(ts, q.timeZone)}, p.amount, p.hit FROM p WHERE ${inWindow(ts, w.spark)}
    ) x GROUP BY k`);
  return {
    method: windowed(rows.map((r) => ({ k: r.k, v: money(r.m) }))),
    total: windowed(rows.map((r) => ({ k: r.k, v: money(r.t) }))),
  };
}

const WINDOW_KEYS = new Set(['range', 'cut', 'previous'] as const);
type WindowKey = 'range' | 'cut' | 'previous';
const isWindowKey = (k: string): k is WindowKey =>
  WINDOW_KEYS.has(k as WindowKey);

function windowed(
  rows: ReadonlyArray<{ k: string; v: number }>,
): WindowedFigure {
  const out: WindowedFigure = {
    range: 0,
    cut: 0,
    previous: 0,
    byDay: new Map(),
  };
  for (const { k, v } of rows) {
    if (isWindowKey(k)) out[k] = v;
    else if (k.startsWith('d:')) out.byDay.set(k.slice(2), v);
  }
  return out;
}

/**
 * A share in whole percent of `part` over `whole`, or null with no money
 * at all (no basis: the tile says nothing rather than "0%").
 */
export function sharePct(part: number, whole: number): number | null {
  if (!(whole > 0)) return null;
  return Math.round((part / whole) * 1000) / 10;
}
