import { formatCount, formatMoney, type HqPeriod } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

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
