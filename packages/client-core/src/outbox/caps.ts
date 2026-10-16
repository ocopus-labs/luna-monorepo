/**
 * Whether a manual discount fits this person's offline caps (OFF-04,
 * offline-write-brief §2.2, §6.7): anyone up to 20 % (or their own lower
 * cap); above it only within their grant's `discountPct` and
 * `discountMaxAmount` (a manager's own caps; OFF-07 adds approvals).
 * Percentages are of the subtotal before tax, as online. Advisory on the
 * device: the server re-checks and flags `discount_over_offline_cap`.
 */
export function discountWithinCaps(
  discount: { type: 'percentage' | 'fixed'; value: number } | null,
  subtotal: number,
  caps: { discountPct: number; discountMaxAmount: number },
): boolean {
  if (!discount || !(discount.value > 0)) return true;
  const pct =
    discount.type === 'percentage'
      ? discount.value
      : subtotal > 0
        ? (discount.value / subtotal) * 100
        : 100;
  const amount =
    discount.type === 'percentage' ? (subtotal * discount.value) / 100 : discount.value;
  if (pct <= Math.min(20, caps.discountPct) + 1e-9) return true;
  return pct <= caps.discountPct + 1e-9 && amount <= caps.discountMaxAmount + 1e-9;
}

/**
 * Money this till took offline under one grant, per tender (OFF-06,
 * offline-write-brief §8.1): the cap check before capture (cash + card + UPI
 * per device per offline period) and the MANAGER-only "offline takings"
 * line (staff never see it). Device-local and advisory: the server sums the
 * same from its own records at replay and flags what is over.
 */
export interface OfflineTakings {
  readonly grantId: string;
  readonly cash: number;
  readonly card: number;
  readonly upi: number;
}

const money2 = (n: number): number => Math.round(n * 100) / 100;
const finiteOr0 = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

/** The stored takings for `grantId`; another grant's (or nothing) starts at zero. */
export function offlineTakingsFor(stored: unknown, grantId: string): OfflineTakings {
  const v = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null;
  if (!v || v.grantId !== grantId) return { grantId, cash: 0, card: 0, upi: 0 };
  return { grantId, cash: finiteOr0(v.cash), card: finiteOr0(v.card), upi: finiteOr0(v.upi) };
}

/** Takings after one more offline payment (cash, card or UPI). */
export function addOfflineTaking(
  t: OfflineTakings,
  method: string,
  amount: number,
): OfflineTakings {
  if (!(amount > 0)) return t;
  if (method === 'cash') return { ...t, cash: money2(t.cash + amount) };
  if (method === 'card') return { ...t, card: money2(t.card + amount) };
  if (method === 'upi') return { ...t, upi: money2(t.upi + amount) };
  return t;
}

export function offlineTakingsTotal(t: OfflineTakings): number {
  return money2(t.cash + t.card + t.upi);
}

/**
 * Discounts above 20 % this device gave or a manager approved under one
 * grant (OFF-07, offline-write-brief §9): the per-period limit
 * (`limits.approvePerPeriod`) is checked against it before capture. The
 * server counts the same from its own records at replay
 * (`discount_above_staff`) and flags what is over. Device-local, a total
 * only, never shown.
 */
export interface OfflineApprovedDiscounts {
  readonly grantId: string;
  readonly amount: number;
}

/** The stored total for `grantId`; another grant's (or nothing) starts at zero. */
export function offlineApprovedDiscountsFor(
  stored: unknown,
  grantId: string,
): OfflineApprovedDiscounts {
  const v = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null;
  if (!v || v.grantId !== grantId) return { grantId, amount: 0 };
  return { grantId, amount: finiteOr0(v.amount) };
}

/** After one more discount above 20 % (its amount). */
export function addOfflineApprovedDiscount(
  t: OfflineApprovedDiscounts,
  amount: number,
): OfflineApprovedDiscounts {
  return amount > 0 ? { ...t, amount: money2(t.amount + amount) } : t;
}
