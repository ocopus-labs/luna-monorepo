import { describe, expect, it } from 'vitest';
import {
  localDayFigures,
  localRecentOrders,
  localSeats,
  overlayHome,
  overlayOverview,
  overlayOwnerToday,
  serverHeldPaid,
} from '../src/offline/local-overlay';
import type { LocalOrderView } from '../src/outbox/outbox';
import type { HomeData, OverviewData } from '../src/analytics/api';
import type { OwnerToday } from '../src/owner/api';

/**
 * OFF-04b: this device's unsent work added onto the saved server figures,
 * without double counting after sync (offline-write-brief §12.6).
 */

const TZ = 'Asia/Kolkata';
const DAY = '2026-10-16';
// 11:05 and 12:30 IST on DAY.
const AT_11 = '2026-10-16T05:35:00.000Z';
const AT_12 = '2026-10-16T07:00:00.000Z';

function view(over: {
  id?: string;
  orderNumber?: string | null;
  status?: string;
  paymentStatus?: string;
  amountPaid?: number;
  total?: number;
  createdAt?: string;
  updatedAt?: string;
  pendingCount?: number;
  summaryServer?: { total: number; balanceDue: number; paymentStatus: string; status: string };
  serverCopy?: { amountPaid: number; paymentStatus: string } | null;
  localRef?: string;
}): LocalOrderView {
  const total = over.total ?? 210;
  return {
    order: {
      id: over.id ?? 'o-1',
      orderNumber: over.orderNumber ?? null,
      dailyNumber: null,
      localRef: over.localRef,
      orderType: 'takeaway',
      tableNumber: null,
      status: over.status ?? 'active',
      items: [],
      pricing: { subtotal: total, total } as never,
      discountsApplied: [],
      paymentStatus: over.paymentStatus ?? 'pending',
      balanceDue: total - (over.amountPaid ?? 0),
      amountPaid: over.amountPaid ?? 0,
      paymentIds: [],
      paymentIdsKnown: true,
      createdAt: over.createdAt ?? AT_11,
      updatedAt: over.updatedAt ?? over.createdAt ?? AT_11,
      offlineFlags: [],
      localCommands: [],
      source: over.serverCopy ? 'server' : 'local',
    },
    pendingCount: over.pendingCount ?? 2,
    summary: {
      flags: [],
      ...(over.orderNumber ? { orderNumber: over.orderNumber } : {}),
      ...(over.summaryServer ? { server: over.summaryServer } : {}),
    },
    hasServerCopy: !!over.serverCopy,
    serverCopy: over.serverCopy ?? null,
  };
}

function ownerToday(over: Partial<{ orders: number; net: number; bills: number }> = {}): OwnerToday {
  const net = over.net ?? 1000;
  const bills = over.bills ?? 4;
  return {
    asOf: '2026-10-16T05:12:00.000Z',
    range: { from: DAY, to: DAY, timeZone: TZ },
    currency: 'INR',
    orders: over.orders ?? 5,
    openOrders: 1,
    pendingOrders: 0,
    bills: { value: bills, compare: {} as never },
    netSales: { value: net, compare: {} as never },
    averageBill: { value: bills ? net / bills : null, compare: null },
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, value: 0, previousValue: 0 })),
    currentHour: 12,
    tradingHours: null,
    tables: null,
    comparison: { mode: 'same_weekday', from: '2026-10-09', to: '2026-10-09', cutoff: null },
    excluded: { count: 0, currencies: [] },
  } as unknown as OwnerToday;
}

describe('localDayFigures', () => {
  it('an order taken offline and paid in cash: one new order, one bill, its total, its money', () => {
    const f = localDayFigures([view({ paymentStatus: 'paid', amountPaid: 210, status: 'completed' })], {
      day: DAY,
      timeZone: TZ,
    });
    expect(f).toMatchObject({
      newOrders: 1,
      newCompleted: 1,
      newOpen: 0,
      settledBills: 1,
      settledValue: 210,
      moneyTaken: 210,
    });
    // 11:05 IST bucket.
    expect(f.hours.get(11)).toEqual({ orders: 1, value: 210 });
  });

  it('nothing unsent contributes nothing (after sync the server holds it)', () => {
    const synced = view({
      orderNumber: 'ORD-9',
      paymentStatus: 'paid',
      amountPaid: 210,
      pendingCount: 0,
      summaryServer: { total: 210, balanceDue: 0, paymentStatus: 'paid', status: 'completed' },
    });
    const f = localDayFigures([synced], { day: DAY, timeZone: TZ });
    expect(f.orders).toHaveLength(0);
    expect(f.newOrders + f.settledBills + f.moneyTaken + f.settledValue).toBe(0);
  });

  it('create synced, payment still unsent: not a new order, but a settled bill and its money', () => {
    const f = localDayFigures(
      [
        view({
          orderNumber: 'ORD-9',
          paymentStatus: 'paid',
          amountPaid: 210,
          pendingCount: 1,
          summaryServer: { total: 210, balanceDue: 210, paymentStatus: 'pending', status: 'active' },
        }),
      ],
      { day: DAY, timeZone: TZ },
    );
    expect(f).toMatchObject({ newOrders: 0, settledBills: 1, settledValue: 210, moneyTaken: 210 });
    // The server's hour buckets already hold this order (by time placed).
    expect(f.hours.size).toBe(0);
  });

  it('an unpaid order taken offline adds its total to the hour it was placed (as the server will)', () => {
    const f = localDayFigures([view({ total: 150 })], { day: DAY, timeZone: TZ });
    expect(f).toMatchObject({ newOrders: 1, newOpen: 1, settledBills: 0, moneyTaken: 0 });
    expect(f.hours.get(11)).toEqual({ orders: 1, value: 150 });
  });

  it('yesterday’s order settled today adds money and a bill, but nothing to today’s hours', () => {
    const f = localDayFigures(
      [
        view({
          orderNumber: 'ORD-2',
          createdAt: '2026-10-15T15:00:00.000Z',
          updatedAt: AT_12,
          paymentStatus: 'paid',
          amountPaid: 210,
          pendingCount: 1,
          summaryServer: { total: 210, balanceDue: 210, paymentStatus: 'pending', status: 'active' },
        }),
      ],
      { day: DAY, timeZone: TZ },
    );
    expect(f).toMatchObject({ newOrders: 0, settledBills: 1, moneyTaken: 210 });
    expect(f.hours.size).toBe(0);
  });

  it('an online order already part-paid on the server: only the unsent part is money', () => {
    const v = view({
      orderNumber: 'ORD-3',
      paymentStatus: 'paid',
      amountPaid: 210,
      serverCopy: { amountPaid: 100, paymentStatus: 'partial' },
      pendingCount: 1,
    });
    expect(serverHeldPaid(v)).toBe(100);
    expect(localDayFigures([v], { day: DAY, timeZone: TZ })).toMatchObject({
      newOrders: 0,
      settledBills: 1,
      moneyTaken: 110,
    });
  });

  it('a payment the server already applied (a lost response) is not counted again', () => {
    const f = localDayFigures(
      [
        view({
          orderNumber: 'ORD-4',
          paymentStatus: 'paid',
          amountPaid: 210,
          pendingCount: 1, // a KOT reprint still unsent
          summaryServer: { total: 210, balanceDue: 0, paymentStatus: 'paid', status: 'completed' },
        }),
      ],
      { day: DAY, timeZone: TZ },
    );
    expect(f).toMatchObject({ newOrders: 0, settledBills: 0, moneyTaken: 0, settledValue: 0 });
  });

  it('a cancelled offline order is counted as cancelled only; another day’s orders are left out', () => {
    const f = localDayFigures(
      [
        view({ id: 'c', status: 'cancelled', paymentStatus: 'pending' }),
        view({
          id: 'y',
          createdAt: '2026-10-15T07:00:00.000Z',
          updatedAt: '2026-10-15T07:30:00.000Z',
          paymentStatus: 'paid',
          amountPaid: 210,
        }),
      ],
      { day: DAY, timeZone: TZ },
    );
    expect(f).toMatchObject({ newOrders: 0, newCancelled: 1, settledBills: 0, moneyTaken: 0 });
    expect(f.orders.map((v) => v.order.id)).toEqual(['c']);
  });
});

describe('localSeats', () => {
  it('open orders on a table show it taken; closed or tableless ones don’t', () => {
    const onT2 = view({ id: 'a', localRef: 'A-0001' });
    (onT2.order as { tableId?: string }).tableId = 't2';
    const done = view({ id: 'b', status: 'completed' });
    (done.order as { tableId?: string }).tableId = 't3';
    const seats = localSeats([onT2, done, view({ id: 'c' })]);
    expect([...seats.keys()]).toEqual(['t2']);
    expect(seats.get('t2')).toMatchObject({ orderId: 'a', label: 'A-0001', totalMinor: 21000n });
  });

  it('a fully synced order no longer holds the table (closed online, local copy still open)', () => {
    const synced = view({ id: 's', status: 'active', pendingCount: 0 });
    (synced.order as { tableId?: string }).tableId = 't1';
    expect(localSeats([synced]).size).toBe(0);
  });
});

describe('overlays onto the saved server figures', () => {
  const paidOffline = view({
    id: 'n1',
    paymentStatus: 'paid',
    amountPaid: 210,
    status: 'completed',
    createdAt: AT_12,
    localRef: 'A-0007',
  });

  it('Owner home: orders, bills, net sales, average and the hour chart move; then no double count after sync', () => {
    const before = ownerToday({ orders: 5, net: 1000, bills: 4 });
    const shown = overlayOwnerToday(
      before,
      localDayFigures([paidOffline], { day: DAY, timeZone: TZ }),
      DAY,
    );
    expect(shown.orders).toBe(6);
    expect(shown.bills.value).toBe(5);
    expect(shown.netSales.value).toBe(1210);
    expect(shown.averageBill.value).toBe(242);
    expect(shown.hours[12].value).toBe(210);
    // The saved snapshot itself is untouched.
    expect(before.orders).toBe(5);

    // Sync: the server now counts it; the local row has nothing unsent.
    const after = ownerToday({ orders: 6, net: 1210, bills: 5 });
    const synced = { ...paidOffline, pendingCount: 0 };
    const again = overlayOwnerToday(
      after,
      localDayFigures([synced], { day: DAY, timeZone: TZ }),
      DAY,
    );
    expect(again.orders).toBe(6);
    expect(again.netSales.value).toBe(1210);
    expect(again.bills.value).toBe(5);
  });

  it('a snapshot from another day is shown as it is', () => {
    const yesterday = { ...ownerToday(), range: { from: '2026-10-15', to: '2026-10-15', timeZone: TZ } };
    const f = localDayFigures([paidOffline], { day: DAY, timeZone: TZ });
    expect(overlayOwnerToday(yesterday as OwnerToday, f, DAY)).toBe(yesterday);
  });

  it('the home (no money) gets counts, the hour bars and a “not sent” recent row', () => {
    const home = {
      range: { from: DAY, to: DAY, timeZone: TZ },
      firstOrderAt: '2026-10-16T03:00:00.000Z',
      orders: { orders: 5, open: 1, completed: 4, cancelled: 0 },
      hours: {
        buckets: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, previousOrders: 0 })),
        comparison: {} as never,
        currentHour: 12,
        tradingHours: null,
      },
      live: { openOrders: 1 },
      recentOrders: [{ id: 'srv', orderNumber: 'ORD-1' }],
    } as unknown as HomeData;
    const f = localDayFigures([paidOffline], { day: DAY, timeZone: TZ });
    const shown = overlayHome(home, f, DAY);
    expect(shown.orders).toMatchObject({ orders: 6, completed: 5, open: 1 });
    expect(shown.hours.buckets[12].orders).toBe(1);
    expect(shown.recentOrders[0]).toMatchObject({ id: 'n1', orderNumber: 'A-0007', notSent: true });
    expect(shown.recentOrders).toHaveLength(2);
    // No money field is added to the staff-visible home.
    expect(JSON.stringify(localRecentOrders(f))).not.toMatch(/210|amount|total/);
  });

  it('the money overview: net, gross, bills, average and money taken', () => {
    const overview = {
      range: { from: DAY, to: DAY, timeZone: TZ },
      figures: {
        netSales: { value: 1000, compare: {} },
        grossSales: { value: 1100, compare: {} },
        bills: { value: 4, compare: {} },
        averageBill: { value: 250, compare: null },
        moneyTaken: { value: 900, pending: {} },
        refunds: { value: 0, compare: {} },
        discounts: 0,
        tax: 0,
        taxableValue: 0,
        serviceCharge: 0,
      },
      hours: Array.from({ length: 24 }, (_, hour) => ({
        hour,
        orders: 0,
        value: 0,
        previousOrders: 0,
        previousValue: 0,
      })),
    } as unknown as OverviewData;
    const shown = overlayOverview(
      overview,
      localDayFigures([paidOffline], { day: DAY, timeZone: TZ }),
      DAY,
    );
    expect(shown.figures.netSales.value).toBe(1210);
    expect(shown.figures.grossSales.value).toBe(1310);
    expect(shown.figures.bills.value).toBe(5);
    expect(shown.figures.averageBill.value).toBe(242);
    expect(shown.figures.moneyTaken.value).toBe(1110);
    expect(shown.hours[12]).toMatchObject({ orders: 1, value: 210 });
  });
});
