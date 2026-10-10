import { zonedWallClockToUtc } from 'src/lib/common/utils/date.util';
import { classifyMrrChange, type MrrKind } from './mrr';
import { PLATFORM_TIME_ZONE } from './period';

/**
 * Platform revenue metrics (platform-admin brief §7, P1–P8) as pure
 * functions over the `subscription_mrr_events` ledger. Everything here is
 * integer paise in one currency bucket (INR at launch); callers filter the
 * ledger to a currency first and never add buckets.
 *
 * **The ledger is replayed, not trusted row by row.** Per business, events
 * are ordered by `(occurredAt, createdAt)` and each event's "before" is the
 * previous event's "after" in that order (0 for the first), so a webhook
 * applied out of order can never make movement disagree with the MRR
 * snapshots. Kinds are re-derived from the replayed values with the same
 * `classifyMrrChange` the writer uses.
 *
 * **Instants.** `MRR(T)` is the state after every event with
 * `occurredAt < T`. A window `[a, b)` holds the events with
 * `a ≤ occurredAt < b`, so the windows and the snapshots at their edges
 * partition the ledger exactly: `MRR(b) − MRR(a) = net new over [a, b)`
 * (the parity `metrics.spec.ts` proves). "Now" is `T = now + 1 ms`.
 *
 * **Plan moves** (§3.2 "Move this plan to…") write a pair of events with
 * cause `billing.plan_moved` on one subscription: the old business drops to
 * 0, the new one rises by the same amount. They are the same customer, so
 * the pair is reported as `transfers` (normally 0) instead of churn + new,
 * and churn/retention follow the subscription to its new business.
 */

export const PLAN_MOVED_CAUSE = 'billing.plan_moved';

export interface LedgerEvent {
  id: string;
  restaurantId: string | null;
  subscriptionId: string | null;
  mrrAfterPaise: number;
  occurredAt: Date;
  createdAt: Date;
  cause: string | null;
}

/** One replayed ledger step. */
export interface ReplayedEvent extends LedgerEvent {
  business: string;
  before: number;
  after: number;
  kind: MrrKind | null;
  /** One half of a plan move: reported as a transfer, not churn or new. */
  transfer: boolean;
}

export interface Movement {
  new: number;
  expansion: number;
  contraction: number;
  churn: number;
  reactivation: number;
  /** Plan moves between an owner's businesses (signed; normally 0). */
  transfers: number;
  /** New + Expansion + Reactivation − Contraction − Churn + transfers. */
  netNew: number;
}

/** The ledger key of a business (an event outliving its business keeps its subscription). */
export function businessKey(e: {
  id: string;
  restaurantId: string | null;
  subscriptionId: string | null;
}): string {
  if (e.restaurantId) return e.restaurantId;
  if (e.subscriptionId) return `sub:${e.subscriptionId}`;
  return `event:${e.id}`;
}

const byTime = (a: LedgerEvent, b: LedgerEvent) =>
  a.occurredAt.getTime() - b.occurredAt.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Replay the ledger: per-business before/after and kinds, in time order. */
export function replayLedger(events: readonly LedgerEvent[]): ReplayedEvent[] {
  const sorted = [...events].sort(byTime);
  const last = new Map<string, number>();
  const paid = new Set<string>();
  const out: ReplayedEvent[] = [];
  for (const e of sorted) {
    const business = businessKey(e);
    const before = last.get(business) ?? 0;
    const after = Math.max(0, Math.trunc(e.mrrAfterPaise));
    const kind = classifyMrrChange(before, after, paid.has(business));
    last.set(business, after);
    if (after > 0) paid.add(business);
    out.push({
      ...e,
      business,
      before,
      after,
      kind,
      transfer: e.cause === PLAN_MOVED_CAUSE,
    });
  }
  return out;
}

/**
 * Successor map from plan moves: the business a moved subscription landed
 * on → the business it came from (followed to the first), so churn and
 * retention see one customer.
 */
export function moveAliases(
  replayed: readonly ReplayedEvent[],
): Map<string, string> {
  const from = new Map<string, string>();
  const to = new Map<string, string>();
  for (const e of replayed) {
    if (!e.transfer || !e.subscriptionId) continue;
    const key = `${e.subscriptionId}|${e.occurredAt.getTime()}`;
    if (e.after === 0 && e.before > 0) from.set(key, e.business);
    else if (e.after > 0) to.set(key, e.business);
  }
  const alias = new Map<string, string>();
  for (const [key, dest] of to) {
    const src = from.get(key);
    if (src && src !== dest) alias.set(dest, src);
  }
  return alias;
}

function rootOf(alias: Map<string, string>, business: string): string {
  let b = business;
  for (let i = 0; i < 32 && alias.has(b); i++) b = alias.get(b)!;
  return b;
}

/** Each business's MRR at instant `t` (events strictly before `t`). */
export function mrrByBusinessAt(
  replayed: readonly ReplayedEvent[],
  t: Date,
): Map<string, number> {
  const out = new Map<string, number>();
  const cut = t.getTime();
  for (const e of replayed) {
    if (e.occurredAt.getTime() >= cut) break;
    out.set(e.business, e.after);
  }
  return out;
}

const sum = (m: Map<string, number>) => {
  let s = 0;
  for (const v of m.values()) s += v;
  return s;
};

/** P1 MRR and P3 paying businesses at `t`. */
export function mrrAt(
  replayed: readonly ReplayedEvent[],
  t: Date,
): { mrrPaise: number; payingBusinesses: number } {
  const m = mrrByBusinessAt(replayed, t);
  let paying = 0;
  for (const v of m.values()) if (v > 0) paying++;
  return { mrrPaise: sum(m), payingBusinesses: paying };
}

export const emptyMovement = (): Movement => ({
  new: 0,
  expansion: 0,
  contraction: 0,
  churn: 0,
  reactivation: 0,
  transfers: 0,
  netNew: 0,
});

/** P2 movement over `[a, b)`. */
export function movementBetween(
  replayed: readonly ReplayedEvent[],
  a: Date,
  b: Date,
): Movement {
  const m = emptyMovement();
  const lo = a.getTime();
  const hi = b.getTime();
  for (const e of replayed) {
    const t = e.occurredAt.getTime();
    if (t < lo) continue;
    if (t >= hi) break;
    const delta = e.after - e.before;
    if (delta === 0) continue;
    if (e.transfer) {
      m.transfers += delta;
      continue;
    }
    switch (e.kind) {
      case 'new':
        m.new += delta;
        break;
      case 'reactivation':
        m.reactivation += delta;
        break;
      case 'expansion':
        m.expansion += delta;
        break;
      case 'contraction':
        m.contraction += -delta;
        break;
      case 'churn':
        m.churn += -delta;
        break;
    }
  }
  m.netNew =
    m.new +
    m.expansion +
    m.reactivation -
    m.contraction -
    m.churn +
    m.transfers;
  return m;
}

export interface ChurnedBusiness {
  /** The ledger key (a restaurant id, or `sub:<id>` if the business is gone). */
  business: string;
  mrrStartPaise: number;
  /** When it last dropped to 0 inside the month. */
  churnedAt: Date | null;
}

export interface ChurnFigures {
  payingAtStart: number;
  payingAtEnd: number;
  mrrStartPaise: number;
  mrrEndPaise: number;
  movement: Movement;
  /** P4: logo churn rate (0..1), null when nobody paid at the start. */
  logoChurnRate: number | null;
  /**
   * Churn + contraction in the window from the start cohort only (P5's
   * numerator), so P5 never counts a business that started and left inside
   * the month and can't pass 100 %.
   */
  startCohortLossPaise: number;
  /** P5: start-cohort (churn + contraction) ÷ MRR at start, null when MRR at start is 0. */
  grossMrrChurnRate: number | null;
  /** P6: start-cohort MRR at the end ÷ MRR at start, null when MRR at start is 0. */
  netMrrRetention: number | null;
  /** Businesses paying at the start and not at the end. */
  churned: ChurnedBusiness[];
}

/**
 * P4–P6 for the window `[start, end)` (a calendar month in practice). The
 * start cohort is everyone paying at `start`; a business that leaves and
 * returns inside the window is still paying at `end`, so it isn't churned.
 * Net retention is `Σ cohort MRR(end) ÷ Σ cohort MRR(start)`, which equals
 * `(MRR start + expansion + reactivation − contraction − churn of the cohort)
 * ÷ MRR start` by telescoping. Plan moves follow the subscription.
 */
export function churnBetween(
  replayed: readonly ReplayedEvent[],
  start: Date,
  end: Date,
): ChurnFigures {
  const alias = moveAliases(replayed.filter((e) => e.occurredAt < end));
  const fold = (m: Map<string, number>) => {
    const out = new Map<string, number>();
    for (const [b, v] of m) {
      const root = rootOf(alias, b);
      out.set(root, (out.get(root) ?? 0) + v);
    }
    return out;
  };
  const atStart = fold(mrrByBusinessAt(replayed, start));
  const atEnd = fold(mrrByBusinessAt(replayed, end));
  const movement = movementBetween(replayed, start, end);

  const cohort = [...atStart.entries()].filter(([, v]) => v > 0);
  const mrrStartPaise = cohort.reduce((s, [, v]) => s + v, 0);
  let cohortEnd = 0;
  const churned: ChurnedBusiness[] = [];
  for (const [b, v] of cohort) {
    const e = atEnd.get(b) ?? 0;
    cohortEnd += e;
    if (e === 0)
      churned.push({ business: b, mrrStartPaise: v, churnedAt: null });
  }
  if (churned.length) {
    const idx = new Map(churned.map((c) => [c.business, c]));
    for (const e of replayed) {
      if (e.occurredAt < start || e.occurredAt >= end) continue;
      if (e.after !== 0) continue;
      const c = idx.get(rootOf(alias, e.business));
      if (c) c.churnedAt = e.occurredAt;
    }
    churned.sort((x, y) => y.mrrStartPaise - x.mrrStartPaise);
  }
  let payingAtEnd = 0;
  for (const v of atEnd.values()) if (v > 0) payingAtEnd++;

  const inCohort = new Set(cohort.map(([b]) => b));
  let startCohortLossPaise = 0;
  for (const e of replayed) {
    if (e.occurredAt < start) continue;
    if (e.occurredAt >= end) break;
    if (e.transfer || !inCohort.has(rootOf(alias, e.business))) continue;
    if (e.kind === 'churn' || e.kind === 'contraction') {
      startCohortLossPaise += e.before - e.after;
    }
  }

  const allStart = sum(atStart);
  return {
    payingAtStart: cohort.length,
    payingAtEnd,
    mrrStartPaise: allStart,
    mrrEndPaise: sum(atEnd),
    movement,
    logoChurnRate: cohort.length ? churned.length / cohort.length : null,
    startCohortLossPaise,
    grossMrrChurnRate:
      mrrStartPaise > 0 ? startCohortLossPaise / mrrStartPaise : null,
    netMrrRetention: mrrStartPaise > 0 ? cohortEnd / mrrStartPaise : null,
    churned,
  };
}

/** P7 ARPB: MRR ÷ paying businesses, to the paisa; null with nobody paying. */
export function arpbPaise(mrrPaise: number, paying: number): number | null {
  return paying > 0 ? Math.round(mrrPaise / paying) : null;
}

// ── Trials (P8) ─────────────────────────────────────────────────────────

export const TRIAL_CONVERSION_DAYS = 7;

export interface TrialRow {
  restaurantId: string;
  trialStart: Date | null;
  trialEnd: Date;
}

export interface TrialConversion {
  /** Trials ending in the window. */
  ended: number;
  /** Of those, decided: trial end + 7 days has passed. */
  decided: number;
  converted: number;
  /** Still inside the 7-day window, won or not: not in the rate yet. */
  pending: number;
  /** converted ÷ decided, null when nothing is decided. */
  rate: number | null;
}

/**
 * P8 trial conversion: of the trials ending in the window, those whose
 * business was paying at some point from the trial's start to 7 days after
 * its end (buying during the trial counts). A trial whose 7 days haven't
 * passed yet is `pending`, kept out of the rate rather than counted as lost.
 */
export function trialConversion(
  trials: readonly TrialRow[],
  replayed: readonly ReplayedEvent[],
  now: Date,
): TrialConversion {
  const grace = TRIAL_CONVERSION_DAYS * 86_400_000;
  const positive = new Map<string, number[]>();
  for (const e of replayed) {
    if (e.after <= 0) continue;
    const list = positive.get(e.business) ?? [];
    list.push(e.occurredAt.getTime());
    positive.set(e.business, list);
  }
  let decided = 0;
  let converted = 0;
  let pending = 0;
  for (const t of trials) {
    const deadline = t.trialEnd.getTime() + grace;
    const from = (t.trialStart ?? t.trialEnd).getTime();
    // Undecided until its 7 days are up, whatever happened so far: counting
    // early winners but not early losers would inflate a recent range.
    if (deadline > now.getTime()) {
      pending++;
      continue;
    }
    const paidInWindow = (positive.get(t.restaurantId) ?? []).some(
      (x) => x >= from && x < deadline,
    );
    const payingAtStart =
      (mrrByBusinessAt(replayed, new Date(from)).get(t.restaurantId) ?? 0) > 0;
    decided++;
    if (paidInWindow || payingAtStart) converted++;
  }
  return {
    ended: trials.length,
    decided,
    converted,
    pending,
    rate: decided > 0 ? converted / decided : null,
  };
}

// ── IST months ──────────────────────────────────────────────────────────

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isMonthKey(v: unknown): v is string {
  return typeof v === 'string' && MONTH_KEY.test(v);
}

/** `[YYYY-MM-01 00:00 IST, next month 00:00 IST)`. */
export function istMonthWindow(key: string): { start: Date; end: Date } {
  const m = MONTH_KEY.exec(key);
  if (!m) throw new Error(`Not a month key: ${key}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return {
    start: zonedWallClockToUtc(y, mo, 1, PLATFORM_TIME_ZONE),
    end: zonedWallClockToUtc(
      mo === 12 ? y + 1 : y,
      mo === 12 ? 1 : mo + 1,
      1,
      PLATFORM_TIME_ZONE,
    ),
  };
}

const istMonthFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLATFORM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
});

/** The IST month key containing `instant`. */
export function istMonthKey(instant: Date): string {
  const parts = istMonthFormatter.formatToParts(instant);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return `${y}-${m}`;
}

/** Month keys from `from` to `to`, inclusive. */
export function monthKeys(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m === 13) {
      m = 1;
      y++;
    }
  }
  return out;
}

export function shiftMonthKey(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}
