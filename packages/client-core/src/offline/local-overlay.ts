import type { HomeData, OverviewData } from '../analytics/api';
import type { OwnerToday } from '../owner/api';
import type { LocalOrderView } from '../outbox/outbox';
import { localOrderLabel } from '../outbox/documents';

/**
 * Live local figures offline (OFF-04b, offline-write-brief §12.6): what this
 * device captured but the server doesn't know yet, added onto the server's
 * saved figures (the dashboard, Owner home), so a sale taken offline shows
 * up at once. Pure, so the "no double counting" rule is unit-tested.
 *
 * The rule: only **unsent** work counts, and only the part the server
 * doesn't hold yet.
 *
 * - An order counts as new while its create hasn't synced (no server
 *   number). Once it has, the server's figures hold it.
 * - Money counts as the amount recorded on the device minus what the
 *   server is known to hold for that order (its last full copy, or the
 *   figures it answered the last synced command with).
 * - A bill counts as settled here only when the device settled it and the
 *   server hasn't seen it settled.
 * - An order with nothing unsent contributes nothing.
 *
 * After sync the server's figures are refetched and replace the saved ones;
 * the order then has nothing unsent, so it is never counted twice. Money is
 * only ever added to figures a MANAGER+ caller already gets from the server
 * (the screens never call the money overlays for STAFF).
 */

export interface LocalHour {
  readonly orders: number;
  readonly value: number;
}

export interface LocalDayFigures {
  /** Orders created on this device the server hasn't got (not cancelled). */
  readonly newOrders: number;
  readonly newOpen: number;
  readonly newCompleted: number;
  readonly newCancelled: number;
  /** Bills this device settled that the server doesn't know are settled. */
  readonly settledBills: number;
  /** Their totals, as priced on the device (the server re-prices at sync). */
  readonly settledValue: number;
  /** Money recorded on this device that the server doesn't hold yet. */
  readonly moneyTaken: number;
  /** By hour ordered, in the business time zone. */
  readonly hours: ReadonlyMap<number, LocalHour>;
  /** Orders with unsent work today, newest first ("Not sent"). */
  readonly orders: readonly LocalOrderView[];
}

export const NO_LOCAL_FIGURES: LocalDayFigures = {
  newOrders: 0,
  newOpen: 0,
  newCompleted: 0,
  newCancelled: 0,
  settledBills: 0,
  settledValue: 0,
  moneyTaken: 0,
  hours: new Map(),
  orders: [],
};

const CLOSED = new Set(['completed', 'served', 'cancelled', 'refunded']);

const round2 = (n: number) => Math.round(n * 100) / 100;

function dayAndHour(iso: string, timeZone: string): { day: string; hour: number } | null {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
  } catch {
    return null;
  }
}

/** The create hasn't synced: the server has no order for it yet. */
export function isUnsentCreate(view: LocalOrderView): boolean {
  return !view.order.orderNumber && !view.summary.orderNumber;
}

/** What the server is known to hold as paid on this order. */
export function serverHeldPaid(view: LocalOrderView): number {
  if (isUnsentCreate(view)) return 0;
  const fromCopy = view.serverCopy?.amountPaid ?? 0;
  const s = view.summary.server;
  const fromSummary = s ? Math.max(0, s.total - s.balanceDue) : 0;
  return Math.max(fromCopy, fromSummary);
}

function serverSettled(view: LocalOrderView): boolean {
  if (isUnsentCreate(view)) return false;
  return view.summary.server?.paymentStatus === 'paid' || view.serverCopy?.paymentStatus === 'paid';
}

/** This device's unsent contribution to one business day. */
export function localDayFigures(
  views: readonly LocalOrderView[],
  opts: { day: string; timeZone: string },
): LocalDayFigures {
  let newOrders = 0;
  let newOpen = 0;
  let newCompleted = 0;
  let newCancelled = 0;
  let settledBills = 0;
  let settledValue = 0;
  let moneyTaken = 0;
  const hours = new Map<number, { orders: number; value: number }>();
  const orders: LocalOrderView[] = [];
  const bump = (hour: number, orders: number, value: number) => {
    const h = hours.get(hour) ?? { orders: 0, value: 0 };
    h.orders += orders;
    h.value = round2(h.value + value);
    hours.set(hour, h);
  };

  for (const view of views) {
    if (view.pendingCount <= 0) continue;
    const o = view.order;
    const created = dayAndHour(o.createdAt, opts.timeZone);
    const touched = dayAndHour(o.updatedAt, opts.timeZone);
    const createdToday = created?.day === opts.day;
    const touchedToday = touched?.day === opts.day;
    if (!createdToday && !touchedToday) continue;
    orders.push(view);

    const cancelled = o.status === 'cancelled';
    const fresh = isUnsentCreate(view);
    const total = Number(o.pricing?.total) || 0;
    if (fresh && createdToday) {
      if (cancelled) newCancelled += 1;
      else {
        newOrders += 1;
        if (CLOSED.has(o.status)) newCompleted += 1;
        else newOpen += 1;
        // The server's hour buckets hold every non-cancelled order's total
        // by the hour it was placed, paid or not: an order it doesn't have
        // yet adds its total there, and nothing else ever does.
        bump(created!.hour, 1, total);
      }
    }
    if (cancelled || !touchedToday) continue;
    moneyTaken = round2(moneyTaken + Math.max(0, (o.amountPaid ?? 0) - serverHeldPaid(view)));
    if (o.paymentStatus === 'paid' && !serverSettled(view)) {
      settledBills += 1;
      settledValue = round2(settledValue + total);
    }
  }
  orders.sort((a, b) => (a.order.createdAt < b.order.createdAt ? 1 : -1));
  return {
    newOrders,
    newOpen,
    newCompleted,
    newCancelled,
    settledBills,
    settledValue,
    moneyTaken,
    hours,
    orders,
  };
}

/** A table this device seated with an order the server may not know about yet. */
export interface LocalSeat {
  readonly orderId: string;
  /** What the till calls the order (call label, number or local reference). */
  readonly label: string;
  readonly startedAt: string;
  readonly itemCount: number;
  /** The device's running bill (the per-table bill staff may see). */
  readonly totalMinor: bigint | null;
}

/**
 * Tables with an open order on this device (OFF-04b): offline, the floor
 * and the till show them taken at once. Only open orders on a table with
 * work the server doesn't have yet: once every command is synced the
 * server's table status is the truth (an order closed online, outside the
 * outbox, never closes its local copy; it must not keep the table taken).
 */
export function localSeats(views: readonly LocalOrderView[]): Map<string, LocalSeat> {
  const out = new Map<string, LocalSeat>();
  for (const v of views) {
    const o = v.order;
    if (v.pendingCount <= 0 || !o.tableId || CLOSED.has(o.status)) continue;
    const total = Number(o.pricing?.total);
    out.set(o.tableId, {
      orderId: o.id,
      label: localOrderLabel(o),
      startedAt: o.createdAt,
      itemCount: o.items.length,
      totalMinor: Number.isFinite(total) ? BigInt(Math.round(total * 100)) : null,
    });
  }
  return out;
}

/** Nothing to add. */
export function hasLocalFigures(f: LocalDayFigures): boolean {
  return f.orders.length > 0;
}

/**
 * The average bill with this device's settled bills added, on the server's
 * own definition (whatever it divides, the server's average × its bills is
 * that numerator): `(avg × bills + added) ÷ (bills + n)`.
 */
function averageWith(
  avg: number | null | undefined,
  bills: number,
  added: number,
  addedBills: number,
): number | null {
  if (addedBills === 0) return avg ?? null;
  const total = bills + addedBills;
  return total > 0 ? round2(((avg ?? 0) * bills + added) / total) : null;
}

/**
 * Owner home's "today" with this device's unsent sales added (MANAGER+ only:
 * the route itself 403s anyone else). Only onto the same business day: a
 * snapshot from another day is returned as is.
 */
export function overlayOwnerToday(t: OwnerToday, f: LocalDayFigures, day: string): OwnerToday {
  if (!hasLocalFigures(f) || t.range.from !== day || t.range.to !== day) return t;
  const net = round2(t.netSales.value + f.settledValue);
  const bills = t.bills.value + f.settledBills;
  return {
    ...t,
    orders: t.orders + f.newOrders,
    openOrders: t.openOrders + f.newOpen,
    bills: { ...t.bills, value: bills },
    netSales: { ...t.netSales, value: net },
    averageBill: {
      ...t.averageBill,
      value: averageWith(t.averageBill.value, t.bills.value, f.settledValue, f.settledBills),
    },
    hours: t.hours.map((h) => {
      const add = f.hours.get(h.hour);
      return add ? { ...h, value: round2(h.value + add.value) } : h;
    }),
  };
}

/** A local order as a "recent orders" row on the dashboard, marked not sent. */
export interface LocalRecentOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly createdAt: string;
  readonly orderSource: string;
  readonly orderType: string;
  readonly paymentStatus: string;
  readonly status: string;
  readonly tableNumber: string | null;
  readonly notSent: true;
}

export function localRecentOrders(f: LocalDayFigures): LocalRecentOrder[] {
  return f.orders
    .filter((v) => isUnsentCreate(v))
    .map((v) => ({
      id: v.order.id,
      orderNumber: localOrderLabel(v.order),
      dailyNumber: null,
      createdAt: v.order.createdAt,
      orderSource: 'pos',
      orderType: v.order.orderType,
      paymentStatus: v.order.paymentStatus,
      status: v.order.status,
      tableNumber: v.order.tableNumber ?? null,
      notSent: true as const,
    }));
}

/**
 * The business home (`GET …/home`, every member, no money) with this
 * device's unsent orders: counts, the hour chart and the recent list. No
 * money is touched here, so STAFF screens may use it.
 */
export function overlayHome(h: HomeData, f: LocalDayFigures, day: string): HomeData {
  if (!hasLocalFigures(f) || h.range.from !== day || h.range.to !== day) return h;
  const recent = localRecentOrders(f);
  return {
    ...h,
    firstOrderAt: h.firstOrderAt ?? (f.orders[0]?.order.createdAt || null),
    orders: {
      ...h.orders,
      orders: h.orders.orders + f.newOrders,
      open: h.orders.open + f.newOpen,
      completed: h.orders.completed + f.newCompleted,
      cancelled: h.orders.cancelled + f.newCancelled,
    },
    hours: {
      ...h.hours,
      buckets: h.hours.buckets.map((b) => {
        const add = f.hours.get(b.hour);
        return add ? { ...b, orders: b.orders + add.orders } : b;
      }),
    },
    live: h.live ? { ...h.live, openOrders: h.live.openOrders + f.newOpen } : h.live,
    recentOrders: [...recent, ...h.recentOrders] as HomeData['recentOrders'],
  };
}

/** The money overview (`GET …/analytics/overview`, MANAGER+ only) with this device's unsent sales. */
type SparkPoint = OverviewData['spark'][number];
const sparkWithLocal = (d: SparkPoint, f: LocalDayFigures): SparkPoint => ({
  ...d,
  netSales: round2(d.netSales + f.settledValue),
  bills: (d.bills ?? 0) + f.settledBills,
});

export function overlayOverview(o: OverviewData, f: LocalDayFigures, day: string): OverviewData {
  if (!hasLocalFigures(f) || o.range.from !== day || o.range.to !== day) return o;
  const fig = o.figures;
  const net = round2(fig.netSales.value + f.settledValue);
  const bills = fig.bills.value + f.settledBills;
  return {
    ...o,
    figures: {
      ...fig,
      netSales: { ...fig.netSales, value: net },
      grossSales: { ...fig.grossSales, value: round2(fig.grossSales.value + f.settledValue) },
      bills: { ...fig.bills, value: bills },
      averageBill: {
        ...fig.averageBill,
        value: averageWith(fig.averageBill.value, fig.bills.value, f.settledValue, f.settledBills),
      },
      moneyTaken: { ...fig.moneyTaken, value: round2(fig.moneyTaken.value + f.moneyTaken) },
    },
    hours: o.hours.map((h) => {
      const add = f.hours.get(h.hour);
      return add ? { ...h, orders: h.orders + add.orders, value: round2(h.value + add.value) } : h;
    }),
    // UI-4h: today's spark point moves with the strip (pieces and the UPI
    // share have no device-side figure: they stay as saved).
    spark: (o.spark ?? []).map((d) => (d.date === day ? sparkWithLocal(d, f) : d)),
  };
}
