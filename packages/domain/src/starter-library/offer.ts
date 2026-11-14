import type { StarterPackId } from './types';

/**
 * RX-71: which starter packs a business is offered. Its own module (no item
 * data), so a screen can decide whether to show "Add from starter library"
 * without loading the library: `@ocopus/domain/browser` exports it.
 */
const RETAIL_ORDER: Readonly<Record<string, readonly StarterPackId[]>> = {
  clothing: ['apparel', 'kirana', 'pharmacy', 'electronics', 'stationery'],
  electronics: ['electronics', 'kirana', 'stationery', 'apparel', 'pharmacy'],
  grocery: ['kirana', 'stationery', 'pharmacy', 'apparel', 'electronics'],
};
const RETAIL_DEFAULT: readonly StarterPackId[] = [
  'kirana',
  'pharmacy',
  'stationery',
  'apparel',
  'electronics',
];

/**
 * CQ-17b: a restaurant opens on the Indian restaurant pack (the cafe's
 * drinks and snacks second); a cafe, food truck or bar the other way round.
 */
const BY_TYPE: Readonly<Record<string, readonly StarterPackId[]>> = {
  cafe: ['cafe', 'restaurant'],
  restaurant: ['restaurant', 'cafe'],
  food_truck: ['cafe', 'restaurant'],
  bar: ['cafe', 'restaurant'],
  clinic: ['pharmacy'],
  other: [...RETAIL_DEFAULT, 'cafe', 'restaurant'],
};

/**
 * The packs a business is offered, its own first: a shop's subtype picks
 * the first (a clothing store opens on apparel), and every retail shop may
 * add from the other retail packs (a general store sells a bit of all). A
 * service business (salon, spa, gym) gets none.
 */
export function starterPacksFor(
  type: string | null | undefined,
  subType?: string | null,
): StarterPackId[] {
  if (type === 'retail') return [...(RETAIL_ORDER[subType ?? ''] ?? RETAIL_DEFAULT)];
  return [...(BY_TYPE[type ?? ''] ?? [])];
}


/** Whether to offer the library at all: an Indian (INR) business with a pack. */
export function offersStarterLibrary(
  business: { readonly type?: string | null; readonly currency?: string | null },
  subType?: string | null,
): boolean {
  return (business.currency ?? 'INR') === 'INR' && starterPacksFor(business.type, subType).length > 0;
}
