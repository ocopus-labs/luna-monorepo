/**
 * RX-71 (K6, retail-erp-plan §6 M2b, §9): the starter item library. Curated
 * common items per kind of shop, each with its HSN/SAC and its GST rate as
 * of GST 2.0 (22 Sep 2025), so a new shop picks what it sells instead of
 * typing it. Names are English with Hindi and Marathi stored as the item's
 * translations (as menu translations are, `menu-translations.ts`).
 *
 * The API reads it to create the items (`POST …/menu/starter-library`): the
 * client sends ids and optional prices only, never an HSN or a rate, so the
 * tax data on a created item is always this file's. The web reads it from
 * the `@ocopus/domain/starter-library` subpath (its own chunk, loaded when
 * the picker opens). India GST only: the API refuses a non-INR business.
 *
 * Versioned: bump `STARTER_LIBRARY_VERSION` on any change to an item's HSN,
 * rate, rule or note. An item id never changes meaning; a removed item's id
 * is never reused. Sources: `./sources.ts`, `docs/tax/starter-library-gst.md`.
 */
import type { MenuTextTranslations } from '../menu-translations';
import { APPAREL_PACK } from './packs/apparel';
import { CAFE_PACK } from './packs/cafe';
import { ELECTRONICS_PACK } from './packs/electronics';
import { KIRANA_PACK } from './packs/kirana';
import { PHARMACY_PACK } from './packs/pharmacy';
import { RESTAURANT_PACK } from './packs/restaurant';
import { STATIONERY_PACK } from './packs/stationery';
import type {
  StarterCategory,
  StarterItem,
  StarterNames,
  StarterPack,
} from './types';

export * from './types';
export { STARTER_GST_SOURCES } from './sources';
export { starterPacksFor, offersStarterLibrary } from './offer';

export const STARTER_LIBRARY_VERSION = 1;

/** Items one request may add (the largest pack is under this). */
export const STARTER_LIBRARY_MAX_ITEMS = 300;

export const STARTER_LIBRARY: readonly StarterPack[] = [
  KIRANA_PACK,
  APPAREL_PACK,
  PHARMACY_PACK,
  CAFE_PACK,
  RESTAURANT_PACK,
  ELECTRONICS_PACK,
  STATIONERY_PACK,
];

export interface StarterEntry {
  readonly pack: StarterPack;
  readonly item: StarterItem;
  readonly category: StarterCategory;
}

const ENTRIES: ReadonlyMap<string, StarterEntry> = new Map(
  STARTER_LIBRARY.flatMap((pack) =>
    pack.items.map((item) => {
      const category = pack.categories.find((c) => c.key === item.category);
      if (!category) throw new Error(`Starter item ${item.id}: unknown category ${item.category}`);
      return [item.id, { pack, item, category }] as const;
    }),
  ),
);

/** An item by id, with its pack and category; null for an unknown id. */
export function starterEntry(id: string): StarterEntry | null {
  return ENTRIES.get(id) ?? null;
}

export function starterPack(id: string): StarterPack | null {
  return STARTER_LIBRARY.find((p) => p.id === id) ?? null;
}

/** `{ hi: { name }, mr: { name } }`, as an item or category stores it. */
export function starterTranslations(names: StarterNames): MenuTextTranslations {
  return { hi: { name: names.hi }, mr: { name: names.mr } };
}

/** The name in a UI language (English for anything but hi/mr). */
export function starterName(names: StarterNames, locale: string): string {
  return locale === 'hi' ? names.hi : locale === 'mr' ? names.mr : names.name;
}

/** A style code for an item made into variants: its slug, upper case, ≤ 12. */
export function starterStyleCode(item: Pick<StarterItem, 'id'>): string {
  const slug = item.id.slice(item.id.indexOf('.') + 1);
  return slug.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12);
}
