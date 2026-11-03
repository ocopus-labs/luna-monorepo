import type { OutletToday } from '@ocopus/client-core';

/** How many of the caller's other outlets the store dashboard lists (archetypes §1 Overview). */
export const OTHER_OUTLETS_SHOWN = 3;

export interface OtherOutletsView {
  /** Every other outlet, busiest first (the "See all" sheet). */
  ranked: OutletToday[];
  /** The busiest few with something today: the section's rows. */
  top: OutletToday[];
  /** Outlets with nothing today, folded into one quiet line (archetypes §4 zero rule). */
  quiet: OutletToday[];
  /** Ranked by net sales (true) or by orders (no money, or more than one currency). */
  byMoney: boolean;
  /** Whether the section hides any outlet (so "See all" is worth offering). */
  more: boolean;
}

/** Nothing today: no orders and no sales. */
export function isQuietOutlet(o: OutletToday): boolean {
  return o.orders === 0 && (o.netSales ?? 0) === 0;
}

/**
 * The store dashboard's "other outlets" section: the caller's other outlets
 * (the server already limits the list to outlets they belong to and leaves
 * money null where their role there can't see it), ranked by today's net
 * sales when every busy outlet shows money in one currency, else by orders.
 * Never a sum or comparison across currencies on the client.
 */
export function otherOutletsView(
  outlets: readonly OutletToday[],
  currentBusinessId: string,
  max = OTHER_OUTLETS_SHOWN,
): OtherOutletsView {
  const others = outlets.filter((o) => o.businessId !== currentBusinessId);
  const busy = others.filter((o) => !isQuietOutlet(o));
  const byMoney =
    busy.length > 0 &&
    busy.every((o) => o.netSales !== null) &&
    new Set(busy.map((o) => o.currency)).size === 1;
  const byName = (a: OutletToday, b: OutletToday) => a.name.localeCompare(b.name);
  const ranked = [...others].sort((a, b) => {
    const quiet = Number(isQuietOutlet(a)) - Number(isQuietOutlet(b));
    if (quiet !== 0) return quiet;
    const money = byMoney ? (b.netSales ?? 0) - (a.netSales ?? 0) : 0;
    return money || b.orders - a.orders || byName(a, b);
  });
  const top = ranked.filter((o) => !isQuietOutlet(o)).slice(0, max);
  const quiet = ranked.filter(isQuietOutlet);
  return { ranked, top, quiet, byMoney, more: others.length > top.length };
}
