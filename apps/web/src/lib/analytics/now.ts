import {
  formatMoney,
  formatTime,
  lowStockWords,
  minutesWords,
  type HomeData,
  type OverviewData,
} from '@ocopus/client-core';
import { USER_ROLES } from '@ocopus/domain/browser';
import type { LiveListItem } from '@ocopus/ui';

/**
 * The home's "Now" rows (analytics-brief §6.1, M27–M30), from the server's
 * live block. A line is absent when its feature is off or the role doesn't
 * see it (the server sends `null`), never zero-filled; a line that failed
 * on the server is `value: null` with Retry. Money (the drawer's expected
 * cash) only comes from `overview`, which STAFF never request.
 */
export interface NowContext {
  base: string;
  timeZone: string;
  currency: string;
  role: string;
  labels: { orders: string; tables: string };
  links: {
    orders: boolean;
    kitchen: boolean;
    tables: boolean;
    drawer: boolean;
    openDrawer: boolean;
    approvals: boolean;
    inventory: boolean;
    reservations: boolean;
    team: boolean;
  };
  reports: { gst: boolean; exports: boolean };
  onRetry: () => void;
}

export interface NowRows {
  /** Desktop order (§6.1). */
  all: LiveListItem[];
  /** Mobile order: the four most urgent first (kitchen, drawer, approvals, low stock). */
  urgent: LiveListItem[];
}

const URGENT = ['kitchen', 'drawer', 'approvals', 'lowStock'];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function nowRows(
  home: HomeData,
  overview: OverviewData | null | undefined,
  ctx: NowContext,
): NowRows {
  const live = home.live;
  const failed = new Set(home.errors.map((e) => e.line));
  const href = (ok: boolean, path: string) => (ok ? `${ctx.base}${path}` : null);
  const retry = (line: string) => (failed.has(line) ? { value: null, onRetry: ctx.onRetry } : null);
  const accountant = ctx.role === USER_ROLES.ACCOUNTANT;
  const rows: LiveListItem[] = [];

  if (!accountant && live.kitchen) {
    const k = live.kitchen;
    const late = k.oldestMinutes !== null && k.oldestMinutes >= k.slaMinutes;
    rows.push({
      id: 'kitchen',
      icon: 'kitchen',
      label: 'In the kitchen',
      value: k.tickets === 0 ? 'Nothing waiting' : plural(k.tickets, 'ticket', 'tickets'),
      hint:
        k.tickets > 0 && k.oldestMinutes !== null
          ? `Oldest ${minutesWords(k.oldestMinutes)}`
          : null,
      status: late ? { word: 'Running late', tone: 'warning' } : null,
      href: href(ctx.links.kitchen, '/kitchen-display/orders'),
    });
  }

  rows.push({
    id: 'openOrders',
    icon: 'open-orders',
    label: `Open ${ctx.labels.orders.toLowerCase()}`,
    value: String(live.openOrders),
    href: href(ctx.links.orders, '/orders'),
    ...retry('orders'),
  });

  if (!accountant && (live.tables || failed.has('tables'))) {
    const t = live.tables;
    rows.push({
      id: 'tables',
      icon: 'tables',
      label: ctx.labels.tables,
      value: t ? `${t.occupied} of ${t.total} occupied` : null,
      hint: t && t.totalSeats > 0 ? `${t.occupiedSeats} of ${t.totalSeats} seats` : null,
      href: href(ctx.links.tables, '/tables'),
      ...retry('tables'),
    });
  }

  if (live.drawer || failed.has('drawer')) {
    const d = live.drawer;
    const expected = overview?.drawer?.expectedAmount;
    rows.push({
      id: 'drawer',
      icon: 'cash',
      label: 'Cash drawer',
      value: d
        ? d.status === 'open'
          ? `Open since ${d.openedAt ? formatTime(d.openedAt, { timeZone: ctx.timeZone }) : '—'}`
          : 'Closed'
        : null,
      hint: d
        ? d.status === 'open'
          ? expected !== undefined
            ? `Expected ${formatMoney(expected, ctx.currency)}`
            : d.openedBy
              ? `Opened by ${d.openedBy}`
              : null
          : ctx.links.openDrawer
            ? 'Open the drawer to take cash'
            : d.closedAt
              ? `Closed at ${formatTime(d.closedAt, { timeZone: ctx.timeZone })}`
              : null
        : null,
      href: href(ctx.links.drawer, '/cash-drawer'),
      ...retry('drawer'),
    });
  }

  if (live.approvals || failed.has('approvals')) {
    const n = live.approvals?.pending ?? 0;
    rows.push({
      id: 'approvals',
      icon: 'approval',
      label: 'Expense approvals',
      value: live.approvals ? (n === 0 ? 'None waiting' : `${n} waiting`) : null,
      status: n > 0 ? { word: 'Needs you', tone: 'warning' } : null,
      href: href(ctx.links.approvals, '/expenses/approvals'),
      ...retry('approvals'),
    });
  }

  if (live.lowStock || failed.has('lowStock')) {
    const s = live.lowStock;
    rows.push({
      id: 'lowStock',
      icon: 'inventory',
      label: 'Low stock',
      value: s ? (s.count === 0 ? 'All stocked' : plural(s.count, 'item', 'items')) : null,
      hint: s && s.count > 0 ? lowStockWords(s.items) : null,
      status: s && s.count > 0 ? { word: 'Reorder', tone: 'warning' } : null,
      href: href(ctx.links.inventory, '/inventory?status=low'),
      ...retry('lowStock'),
    });
  }

  if (live.reservations || failed.has('reservations')) {
    const r = live.reservations;
    const next = r?.next;
    rows.push({
      id: 'reservations',
      icon: 'reservations',
      label: 'Next booking',
      value: r
        ? next
          ? [next.time, plural(next.partySize, 'guest', 'guests'), next.tableNumber]
              .filter(Boolean)
              .join(' · ')
          : 'No more today'
        : null,
      hint: r && r.remainingToday > 1 ? `${r.remainingToday - 1} more after this today` : null,
      href: href(ctx.links.reservations, '/tables/reservations'),
      ...retry('reservations'),
    });
  }

  if (live.onDuty || failed.has('onDuty')) {
    rows.push({
      id: 'onDuty',
      icon: 'team',
      label: 'On duty',
      value: live.onDuty
        ? live.onDuty.count === 0
          ? 'Nobody clocked in'
          : String(live.onDuty.count)
        : null,
      href: href(ctx.links.team, '/team/attendance'),
      ...retry('onDuty'),
    });
  }

  if (accountant && (ctx.reports.gst || ctx.reports.exports)) {
    rows.push({
      id: 'reports',
      icon: 'reports',
      label: 'Reports',
      value: ctx.reports.gst ? 'GST return and exports' : 'Exports',
      href: ctx.reports.gst ? `${ctx.base}/gst` : `${ctx.base}/exports`,
    });
  }

  const urgent = [
    ...URGENT.map((id) => rows.find((r) => r.id === id)).filter((r): r is LiveListItem => !!r),
    ...rows.filter((r) => !URGENT.includes(r.id)),
  ];
  return { all: rows, urgent };
}
