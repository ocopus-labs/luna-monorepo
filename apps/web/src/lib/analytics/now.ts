import {
  formatMoney,
  formatTime,
  lowStockWords,
  minutesWords,
  type HomeData,
  type OverviewData,
} from '@ocopus/client-core';
import { USER_ROLES, type Vertical } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { LiveListItem } from '@ocopus/ui';
import { resourceNoun, resourceWord } from './labels';

/**
 * The home's "Now" rows (analytics-brief §6.1, M27–M30), from the server's
 * live block. A line is absent when its feature is off or the role doesn't
 * see it (the server sends `null`), never zero-filled; a line that failed
 * on the server is `value: null` with Retry. Money (the drawer's expected
 * cash) only comes from `overview`, which STAFF never request. Words are
 * messages: call `nowRows` in a `$derived` so they follow the language.
 */
export interface NowContext {
  base: string;
  timeZone: string;
  currency: string;
  role: string;
  labels: { orders: string; tables: string };
  /** The business's vertical (the live kitchen row is "In progress" outside food). */
  vertical?: Vertical;
  links: {
    orders: boolean;
    kitchen: boolean;
    tables: boolean;
    drawer: boolean;
    openDrawer: boolean;
    approvals: boolean;
    inventory: boolean;
    /** QA-F3: the stock transfers list (`inventory/transfers`). */
    transfers: boolean;
    reservations: boolean;
    team: boolean;
  };
  reports: { gst: boolean; exports: boolean };
  onRetry: () => void;
}

export interface NowRows {
  /** Desktop order (§6.1). */
  all: LiveListItem[];
  /** Mobile order: the most urgent first (kitchen, drawer, approvals, stock requests, low stock). */
  urgent: LiveListItem[];
}

const URGENT = ['kitchen', 'drawer', 'approvals', 'transfers', 'lowStock'];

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
      label: m.dash_in_kitchen({ vertical: ctx.vertical ?? 'restaurant' }),
      value:
        k.tickets === 0 ? m.dash_now_nothing_waiting() : m.dash_now_tickets({ count: k.tickets }),
      hint:
        k.tickets > 0 && k.oldestMinutes !== null
          ? m.dash_now_oldest({ age: minutesWords(k.oldestMinutes) })
          : null,
      status: late ? { word: m.dash_now_running_late(), tone: 'warning' } : null,
      href: href(ctx.links.kitchen, '/kitchen-display/orders'),
    });
  }

  rows.push({
    id: 'openOrders',
    icon: 'open-orders',
    label: m.dash_now_open_noun({ noun: resourceNoun(ctx.labels.orders) }),
    value: String(live.openOrders),
    href: href(ctx.links.orders, '/orders'),
    ...retry('orders'),
  });

  if (!accountant && (live.tables || failed.has('tables'))) {
    const t = live.tables;
    rows.push({
      id: 'tables',
      icon: 'tables',
      label: resourceWord(ctx.labels.tables),
      value: t ? m.dash_now_tables_occupied({ occupied: t.occupied, total: t.total }) : null,
      hint:
        t && t.totalSeats > 0
          ? m.dash_now_seats({ occupied: t.occupiedSeats, total: t.totalSeats })
          : null,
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
      label: m.dash_now_cash_drawer(),
      value: d
        ? d.status === 'open'
          ? m.dash_now_open_since({
              time: d.openedAt ? formatTime(d.openedAt, { timeZone: ctx.timeZone }) : '—',
            })
          : m.dash_now_closed()
        : null,
      hint: d
        ? d.status === 'open'
          ? expected !== undefined
            ? m.dash_now_expected({ amount: formatMoney(expected, ctx.currency) })
            : d.openedBy
              ? m.dash_now_opened_by({ name: d.openedBy })
              : null
          : ctx.links.openDrawer
            ? m.dash_now_open_drawer_hint()
            : d.closedAt
              ? m.dash_now_closed_at({ time: formatTime(d.closedAt, { timeZone: ctx.timeZone }) })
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
      label: m.dash_now_expense_approvals(),
      value: live.approvals
        ? n === 0
          ? m.dash_now_none_waiting()
          : m.dash_now_waiting({ count: n })
        : null,
      status: n > 0 ? { word: m.dash_now_needs_you(), tone: 'warning' } : null,
      href: href(ctx.links.approvals, '/expenses/approvals'),
      ...retry('approvals'),
    });
  }

  if (live.lowStock || failed.has('lowStock')) {
    const s = live.lowStock;
    rows.push({
      id: 'lowStock',
      icon: 'inventory',
      label: m.dash_now_low_stock(),
      value: s
        ? s.count === 0
          ? m.dash_now_all_stocked()
          : m.dash_now_out_low({ out: s.out, low: s.low })
        : null,
      hint: s && s.count > 0 ? lowStockWords(s.items) : null,
      status: s && s.count > 0 ? { word: m.dash_now_reorder(), tone: 'warning' } : null,
      // QA-F3 DSH-2: the Stock page's own tabs (Out first: it can't be sold).
      href: href(
        ctx.links.inventory,
        s && s.out > 0 ? '/inventory?status=out_of_stock' : '/inventory?status=low_stock',
      ),
      ...retry('lowStock'),
    });
  }

  // QA-F3 DSH-6: store requests waiting on this outlet (a warehouse / DC).
  if (live.transfers || failed.has('transfers')) {
    const t = live.transfers;
    const waiting = t ? t.requested + t.approved : 0;
    rows.push({
      id: 'transfers',
      icon: 'transfer',
      label: m.dash_now_transfers(),
      value: t
        ? waiting === 0
          ? m.dash_now_none_waiting()
          : m.dash_now_transfers_value({ requested: t.requested, approved: t.approved })
        : null,
      status: waiting > 0 ? { word: m.dash_now_needs_you(), tone: 'warning' } : null,
      href: href(
        ctx.links.transfers,
        `/inventory/transfers?direction=out&status=${t && t.requested === 0 && t.approved > 0 ? 'approved' : 'requested'}`,
      ),
      ...retry('transfers'),
    });
  }

  if (live.reservations || failed.has('reservations')) {
    const r = live.reservations;
    const next = r?.next;
    rows.push({
      id: 'reservations',
      icon: 'reservations',
      label: m.dash_now_next_booking(),
      value: r
        ? next
          ? [next.time, m.dash_now_guests({ count: next.partySize }), next.tableNumber]
              .filter(Boolean)
              .join(' · ')
          : m.dash_now_no_more_today()
        : null,
      hint:
        r && r.remainingToday > 1 ? m.dash_now_more_after({ count: r.remainingToday - 1 }) : null,
      href: href(ctx.links.reservations, '/tables/reservations'),
      ...retry('reservations'),
    });
  }

  if (live.onDuty || failed.has('onDuty')) {
    rows.push({
      id: 'onDuty',
      icon: 'team',
      label: m.dash_now_on_duty(),
      value: live.onDuty
        ? live.onDuty.count === 0
          ? m.dash_now_nobody_in()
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
      label: m.dash_reports(),
      value: ctx.reports.gst ? m.dash_now_gst_and_exports() : m.dash_now_exports(),
      href: ctx.reports.gst ? `${ctx.base}/gst` : `${ctx.base}/exports`,
    });
  }

  const urgent = [
    ...URGENT.map((id) => rows.find((r) => r.id === id)).filter((r): r is LiveListItem => !!r),
    ...rows.filter((r) => !URGENT.includes(r.id)),
  ];
  return { all: rows, urgent };
}
