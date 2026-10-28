import type { HqPurchasing, HqPurchasingCurrency, HqPurchasingOutlet } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import {
  allZero,
  countText,
  moneyText,
  type Bucket,
  type IconName,
  type MiniSegment,
  type RowAction,
} from '@ocopus/ui';
import { AGEING_BUCKETS, ageingBucketLabel } from '$lib/inventory/payables';
import { outletHref } from './oversight';

/**
 * UI-4a HQ › Purchasing view model (the Report reference, archetypes §1):
 * which outlets have anything open, the context bars of the summary tiles
 * and the one outlet a tile's action can open. The server sends every
 * amount (per outlet, and per currency in `currencies`); nothing here adds
 * money across outlets or currencies. Counts are summed, which is safe.
 */

export type PuFilter = 'all' | 'attention' | 'warehouses';

/** An outlet with nothing open, owed or waiting: folded into the footnote. */
export function isQuiet(o: HqPurchasingOutlet): boolean {
  return (
    o.openPos === 0 &&
    o.draftPos === 0 &&
    o.receiptsToBill === 0 &&
    o.suppliersOwed === 0 &&
    allZero([o.balance, o.advances])
  );
}

export function needsAttention(o: HqPurchasingOutlet): boolean {
  return o.awaitingApproval > 0 || o.overduePos > 0 || o.suppliersOverdue > 0;
}

export function visibleOutlets(
  outlets: readonly HqPurchasingOutlet[],
  filter: PuFilter,
): HqPurchasingOutlet[] {
  return outlets.filter(
    (o) =>
      !isQuiet(o) &&
      (filter === 'all' ||
        (filter === 'attention' && needsAttention(o)) ||
        (filter === 'warehouses' && o.kind === 'warehouse')),
  );
}

/** Nothing anywhere: the page is a first-run state, not a wall of zeros. */
export function isFirstRun(d: HqPurchasing): boolean {
  return d.outlets.length > 0 && d.outlets.every(isQuiet) && d.centralPos.length === 0;
}

/** The counts behind the summary, over some outlets (one currency's, or all). */
export interface PuCounts {
  openPos: number;
  latePos: number;
  receipts: number;
  approvals: number;
  suppliersLate: number;
  outletsLate: number;
  oldestReceipt: string | null;
  posByState: HqPurchasingOutlet['posByState'];
  receiptsByAge: HqPurchasingOutlet['receiptsByAge'];
  /** The outlets waiting for an approval (named on the tile when one). */
  approvalsAt: HqPurchasingOutlet[];
}

export function puCounts(outlets: readonly HqPurchasingOutlet[]): PuCounts {
  const sum = (f: (o: HqPurchasingOutlet) => number) => outlets.reduce((s, o) => s + f(o), 0);
  const oldest =
    outlets
      .map((o) => o.oldestReceiptToBill)
      .filter((d): d is string => !!d)
      .sort()[0] ?? null;
  return {
    openPos: sum((o) => o.openPos),
    latePos: sum((o) => o.overduePos),
    receipts: sum((o) => o.receiptsToBill),
    approvals: sum((o) => o.awaitingApproval),
    suppliersLate: sum((o) => o.suppliersOverdue),
    outletsLate: outlets.filter((o) => o.suppliersOverdue > 0).length,
    oldestReceipt: oldest,
    posByState: {
      awaiting: sum((o) => o.posByState.awaiting),
      sent: sum((o) => o.posByState.sent),
      partlyReceived: sum((o) => o.posByState.partlyReceived),
      late: sum((o) => o.posByState.late),
    },
    receiptsByAge: {
      thisWeek: sum((o) => o.receiptsByAge.thisWeek),
      weeks1to4: sum((o) => o.receiptsByAge.weeks1to4),
      older: sum((o) => o.receiptsByAge.older),
    },
    approvalsAt: outlets.filter((o) => o.awaitingApproval > 0),
  };
}

/** Whole days from a calendar date (`YYYY-MM-DD`) to `asOf`. */
export function daysSince(asOf: string, date: string | null): number {
  if (!date) return 0;
  return Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(`${date}T00:00:00`)) / 86_400_000));
}

const num = (v: string | number | null | undefined) => Number(v ?? 0);
const short = (v: string | null | undefined, currency: string) =>
  moneyText(v ?? '0', currency)?.short ?? '';

function moneyPart(
  id: string,
  label: string,
  value: string,
  currency: string,
  tone: MiniSegment['tone'],
  hatched = false,
): MiniSegment {
  return { id, label, value: num(value), display: short(value, currency), tone, hatched };
}

function countPart(
  id: string,
  label: string,
  value: number,
  tone: MiniSegment['tone'],
  hatched = false,
): MiniSegment {
  return { id, label, value, display: countText(value), tone, hatched };
}

/** What is owed by days past due; not-yet-due hatched, late from warning to destructive. */
export function ageingBuckets(c: HqPurchasingCurrency): Bucket[] {
  const tone: Record<(typeof AGEING_BUCKETS)[number], Bucket['tone']> = {
    not_due: 1,
    d0_30: 'warning',
    d31_60: 6,
    d61_90: 'destructive',
    d90_plus: 4,
  };
  return AGEING_BUCKETS.map((b) => {
    const t = moneyText(c.ageing[b], c.currency);
    return {
      id: b,
      label: ageingBucketLabel(b),
      value: num(c.ageing[b]),
      display: t?.short ?? '',
      exact: t?.exact,
      tone: tone[b],
      hatched: b === 'not_due',
    };
  });
}

/** Unbilled receipts by age: money for a currency, or counts. */
export function receiptSegments(
  c: HqPurchasingCurrency | null,
  counts: PuCounts,
): MiniSegment[] {
  const labels = [m.hq_pu_age_week(), m.hq_pu_age_weeks(), m.hq_pu_age_older()] as const;
  if (c) {
    const r = c.receiptsByAge;
    return [
      moneyPart('week', labels[0], r.thisWeek, c.currency, 1, true),
      moneyPart('weeks', labels[1], r.weeks1to4, c.currency, 1),
      moneyPart('older', labels[2], r.older, c.currency, 'warning'),
    ];
  }
  const r = counts.receiptsByAge;
  return [
    countPart('week', labels[0], r.thisWeek, 1, true),
    countPart('weeks', labels[1], r.weeks1to4, 1),
    countPart('older', labels[2], r.older, 'warning'),
  ];
}

/** Open purchase orders by state: money for a currency, or counts. */
export function poSegments(c: HqPurchasingCurrency | null, counts: PuCounts): MiniSegment[] {
  const labels = [
    m.hq_pu_stat_to_approve(),
    m.hq_pu_state_sent(),
    m.hq_pu_state_partly(),
    m.hq_pu_state_late(),
  ] as const;
  if (c) {
    const p = c.posByState;
    return [
      moneyPart('awaiting', labels[0], p.awaiting, c.currency, 3, true),
      moneyPart('sent', labels[1], p.sent, c.currency, 1, true),
      moneyPart('partly', labels[2], p.partlyReceived, c.currency, 1),
      moneyPart('late', labels[3], p.late, c.currency, 'warning'),
    ];
  }
  const p = counts.posByState;
  return [
    countPart('awaiting', labels[0], p.awaiting, 3, true),
    countPart('sent', labels[1], p.sent, 1, true),
    countPart('partly', labels[2], p.partlyReceived, 1),
    countPart('late', labels[3], p.late, 'warning'),
  ];
}

/** Advances split by age: recent hatched, over 30 days in warning. */
export function advanceSegments(c: HqPurchasingCurrency): MiniSegment[] {
  const recent = String(Math.max(0, num(c.advances) - num(c.advancesOver30Days)));
  return [
    moneyPart('recent', m.hq_pu_adv_under(), recent, c.currency, 1, true),
    moneyPart('old', m.hq_pu_adv_over(), c.advancesOver30Days, c.currency, 'warning'),
  ];
}

/**
 * The page's one answer (archetypes §0.1): what is owed when anything is;
 * else what was received and not billed (so ₹0 owed never hides the goods
 * waiting for a bill); else what is on order.
 */
export type PuLead = 'owed' | 'toBill' | 'onOrder';
export function leadOf(c: HqPurchasingCurrency): PuLead {
  if (num(c.balance) !== 0 || num(c.overdue) > 0) return 'owed';
  if (num(c.receiptsToBillValue) > 0) return 'toBill';
  return 'onOrder';
}

/**
 * Where a tile's action goes: the one outlet that has the thing (opened
 * at its own screen when the caller manages it), else the outlet table.
 */
export function actionHref(
  outlets: readonly HqPurchasingOutlet[],
  has: (o: HqPurchasingOutlet) => boolean,
  path: string,
): string {
  const with_ = outlets.filter(has);
  const only = with_.length === 1 ? outletHref(with_[0]!.link, path) : null;
  return only ?? '#by-outlet';
}

/** The outlet's own screens the caller may open, as row-menu items. */
export function outletActions(o: HqPurchasingOutlet): RowAction[] {
  const items: { label: string; href: string | null; icon: IconName }[] = [
    { label: m.hq_pu_open_pos(), href: outletHref(o.link, '/inventory/purchase-orders'), icon: 'receipts' },
    { label: m.hq_pu_open_payables(), href: outletHref(o.link, '/inventory/payables'), icon: 'payments' },
    ...(o.receiptsToBill > 0
      ? [{ label: m.hq_pu_open_bills(), href: outletHref(o.link, '/inventory/bills'), icon: 'books' as const }]
      : []),
  ];
  return items.flatMap((i) => (i.href ? [{ label: i.label, href: i.href, icon: i.icon }] : []));
}
