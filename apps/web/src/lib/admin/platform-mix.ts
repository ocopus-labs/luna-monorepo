import type { AdminPlatformMix } from '@ocopus/client-core';
import type { FunnelStep, GeoDatum, PartDatum } from '@ocopus/ui/charts';
import { indiaStateCode } from '@ocopus/ui/charts';
import { countTotal } from './counts';

/**
 * The Overview's business-base charts (UI-4g): counts from
 * `GET /admin/metrics/platform-mix`, shaped for `DonutChart`,
 * `ChoroplethMap` and `FunnelChart`. Counts only; nothing is summed
 * across currencies (there is no money here).
 */

const fmt = new Intl.NumberFormat('en-IN');
const businesses = (n: number) => `${fmt.format(n)} ${n === 1 ? 'business' : 'businesses'}`;

/** Every business that isn't deleted: the plans' counts added up (counts, never money). */
export function businessesTotal(rows: AdminPlatformMix['byPlan']): number {
  return countTotal(rows, (r) => r.businesses);
}

export function planMixParts(rows: AdminPlatformMix['byPlan']): PartDatum[] {
  return rows
    .filter((r) => r.businesses > 0)
    .map((r) => ({
      id: r.slug,
      label: r.name,
      value: r.businesses,
      display: businesses(r.businesses),
    }));
}

/**
 * Businesses per state on the Survey of India map. Addresses say "MH",
 * "Maharashtra" or "maharashtra": each is mapped to its ISO id and summed.
 * Blank or unknown states are counted in `unknown` (the section footnote).
 */
export function stateMix(rows: AdminPlatformMix['byState']): {
  data: GeoDatum[];
  unknown: number;
} {
  const by = new Map<string, number>();
  let unknown = 0;
  for (const r of rows) {
    const id = r.state ? indiaStateCode(r.state) : null;
    if (!id) unknown += r.businesses;
    else by.set(id, (by.get(id) ?? 0) + r.businesses);
  }
  return {
    data: [...by].map(([place, n]) => ({
      place,
      value: n,
      display: businesses(n),
      short: fmt.format(n),
    })),
    unknown,
  };
}

/** Created → first sale → paying: each step inside the one before. */
export function funnelSteps(f: AdminPlatformMix['funnel']): FunnelStep[] {
  if (f.created === 0) return [];
  return [
    {
      id: 'created',
      label: 'Created a business',
      value: f.created,
      display: businesses(f.created),
    },
    {
      id: 'sale',
      label: 'Made a first sale',
      value: f.firstSale,
      display: businesses(f.firstSale),
    },
    { id: 'paying', label: 'Paying', value: f.paying, display: businesses(f.paying) },
  ];
}
