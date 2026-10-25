/**
 * CAT-9 (foundations plan §3.6, risk R10): variants are the one catalog
 * change an old client can't handle. A till built before CAT-9 doesn't know
 * an item is sold by variant, so it would sell it at the item price; the
 * server refuses that line (`variant_required`) anyway, and `GET …/menu`
 * hides the problem before it happens: a client that doesn't declare the
 * CAT-9 wire (`x-ocopus-app-version` below {@link VARIANTS_MIN_APP_VERSION})
 * gets every item with variants as unavailable, without its variants.
 *
 * The header carries an integer wire level, not the store version: every
 * client-core client (web, Android, desktop) sends {@link APP_WIRE_VERSION},
 * and the desktop hub sends it from Rust. Anything that sends nothing (an
 * old build, a script, a third party) is treated as level 1.
 */

/** The request header a client declares its wire level in. */
export const APP_VERSION_HEADER = 'x-ocopus-app-version';

/**
 * The wire level this build speaks. 1 = before CAT-9 (implicit: nothing
 * sent); 2 = CAT-9 variants. Bump only for a wire change old clients
 * can't read, and gate it like {@link VARIANTS_MIN_APP_VERSION}.
 */
export const APP_WIRE_VERSION = 2;

/** The first wire level that understands item variants. */
export const VARIANTS_MIN_APP_VERSION = 2;

/** The wire level a header value declares (absent / garbage = 1). */
export function appWireVersion(header: unknown): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string' && typeof raw !== 'number') return 1;
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/** Whether a client with this header value can sell variants. */
export function clientSupportsVariants(header: unknown): boolean {
  return appWireVersion(header) >= VARIANTS_MIN_APP_VERSION;
}

type Loose = Record<string, unknown>;

const isObj = (v: unknown): v is Loose => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether a wire item (`GET …/menu`) is sold by variant. */
export function wireItemHasVariants(item: unknown): boolean {
  return isObj(item) && Array.isArray(item.variants) && item.variants.length > 0;
}

/**
 * An item as an old client must see it: no variants, and unavailable when it
 * had any (it can't be sold without one). Items without variants come back
 * as the same object.
 */
export function maskVariantItem<T>(item: T): T {
  if (!wireItemHasVariants(item)) return item;
  const copy: Loose = { ...(item as Loose), isAvailable: false };
  delete copy.variants;
  delete copy.variantAxes;
  return copy as T;
}

/**
 * {@link maskVariantItem} over a `{ items: [...] }` response (a menu, an
 * items page). A response without variant items comes back as the same
 * object.
 */
export function maskVariantMenu<T>(menu: T): T {
  if (!isObj(menu) || !Array.isArray(menu.items)) return menu;
  if (!menu.items.some(wireItemHasVariants)) return menu;
  return { ...menu, items: menu.items.map(maskVariantItem) } as T;
}

/** The menu for a client declaring `header`: masked below the CAT-9 wire. */
export function menuForClient<T>(menu: T, header: unknown): T {
  return clientSupportsVariants(header) ? menu : maskVariantMenu(menu);
}
