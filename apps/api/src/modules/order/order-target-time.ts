/**
 * Default kitchen target time for a new order (BE-DR-05).
 *
 * The KDS and the order page flag an order "Late" once the clock passes its
 * `estimatedCompletionTime`. The POS creates orders without
 * `estimatedMinutes`, so without a default no POS order could ever be late.
 *
 * Choice, in order:
 *  1. `estimatedMinutes` from the request, when it is a positive number;
 *  2. the longest menu `preparationTime` across the order's lines (lines are
 *     cooked in parallel, so the slowest dish sets the pace); an item without
 *     a prep time contributes nothing;
 *  3. {@link DEFAULT_ORDER_TARGET_MINUTES}: 15 minutes, the KDS "critical"
 *     band, so an order with no prep data goes late exactly when its ticket
 *     turns critical.
 *
 * Bounded to 1..1440 minutes so a bad menu value can't produce a target
 * days away.
 */
export const DEFAULT_ORDER_TARGET_MINUTES = 15;
const MAX_TARGET_MINUTES = 1440;

export function defaultTargetMinutes(
  requested: number | null | undefined,
  lineMenuItemIds: readonly string[],
  menuItems: ReadonlyArray<{ id: string; preparationTime?: number | null }>,
): number {
  const clamp = (m: number) =>
    Math.min(MAX_TARGET_MINUTES, Math.max(1, Math.round(m)));

  if (typeof requested === 'number' && Number.isFinite(requested)) {
    if (requested > 0) return clamp(requested);
  }

  const prepById = new Map<string, number>();
  for (const item of menuItems) {
    const prep = Number(item.preparationTime);
    if (Number.isFinite(prep) && prep > 0) prepById.set(item.id, prep);
  }
  let longest = 0;
  for (const id of lineMenuItemIds) {
    longest = Math.max(longest, prepById.get(id) ?? 0);
  }
  return clamp(longest > 0 ? longest : DEFAULT_ORDER_TARGET_MINUTES);
}
