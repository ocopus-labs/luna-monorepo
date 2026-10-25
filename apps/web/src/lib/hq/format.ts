import { formatCount, formatMoney, type HqChange, type HqPeriod } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { Stat } from '@ocopus/ui';

/**
 * RX-38 Brand HQ display rules (franchise-plan §5). Money is always shown in
 * its own currency: the API sends one block per currency and nothing here
 * adds across them. A null money field means the caller's role doesn't see
 * revenue; it is never drawn as zero.
 */

/** A money figure, or "—" when the role can't see it. */
export function money(amount: number | string | null | undefined, currency: string): string {
  return amount === null || amount === undefined ? '—' : formatMoney(amount, currency);
}

/** Base-unit quantities come as 3 dp strings ("12.000"): trailing zeros dropped. */
export function quantity(v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(n);
}

export function hasQuantity(v: string | null | undefined): boolean {
  return !!v && Number(v) !== 0;
}

export type ChangeTone = 'success' | 'destructive' | 'neutral';

export interface ChangeView {
  /** "+12.5%", "−3%", "New" (no base), "0%". */
  text: string;
  tone: ChangeTone;
  direction: 'up' | 'down' | 'flat';
  /** No base to compare with (the outlet sold nothing last time). */
  isNew: boolean;
}

/** A change against the comparison window; `downIsGood` for refunds. */
export function changeView(c: HqChange | null | undefined, downIsGood = false): ChangeView | null {
  if (!c) return null;
  if (c.changePct === null) {
    return c.change === 0
      ? { text: '0%', tone: 'neutral', direction: 'flat', isNew: false }
      : { text: m.hq_change_new(), tone: 'neutral', direction: 'up', isNew: true };
  }
  const pct = c.changePct;
  const direction = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const good = direction === 'flat' ? null : (direction === 'up') !== downIsGood;
  const abs = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(Math.abs(pct));
  return {
    text: direction === 'up' ? `+${abs}%` : direction === 'down' ? `−${abs}%` : '0%',
    tone: good === null ? 'neutral' : good ? 'success' : 'destructive',
    direction,
    isNew: false,
  };
}

/** The StatStrip delta for a change. */
export function statDelta(c: HqChange | null | undefined, downIsGood = false): Stat['delta'] {
  const v = changeView(c, downIsGood);
  return v ? { text: v.text, tone: v.tone, direction: v.direction } : null;
}

export function share(pct: number | null | undefined): string {
  return pct === null || pct === undefined
    ? '—'
    : `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(pct)}%`;
}

export const count = (n: number): string => formatCount(n);

export function periodLabel(p: HqPeriod): string {
  switch (p) {
    case 'today':
      return m.hq_period_today();
    case 'yesterday':
      return m.hq_period_yesterday();
    case 'week':
      return m.hq_period_week();
    case 'month':
      return m.hq_period_month();
    case 'quarter':
      return m.hq_period_quarter();
  }
}

export function roleLabel(role: string): string {
  return role === 'franchise_owner'
    ? m.hq_role_owner()
    : role === 'area_manager'
      ? m.hq_role_area_manager()
      : m.hq_role_viewer();
}
