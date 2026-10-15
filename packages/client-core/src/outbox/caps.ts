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
