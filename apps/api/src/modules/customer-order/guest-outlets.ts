import { resolveStorefrontSettings } from '@ocopus/domain';
import { publicOutletPin } from 'src/lib/storefront';

/**
 * "Other outlets" of a brand on the guest pages (MAP-4, maps-plan §5): the
 * public, active outlets of the same franchise, for a list and a map. Pure
 * over the rows the service reads.
 *
 * Only what each outlet already shows on its own guest page: its public
 * name and slug, its city when the owner shows the address, and its pin
 * when the owner shows the map (`publicOutletPin`). No phone, email, street,
 * owner or id: the guest opens the outlet's own page for the rest.
 */

/** The most outlets one list carries (a brand locator, not a directory). */
export const MAX_BRAND_OUTLETS = 100;

export interface OutletRow {
  slug: string;
  name: string;
  address: unknown;
  settings: unknown;
}

export interface PublicOutlet {
  slug: string;
  name: string;
  /** The outlet's city, when its owner shows the address on guest pages. */
  city: string | null;
  /** The outlet's pin, when its owner shows the map on guest pages. */
  pin: { lat: number; lng: number } | null;
  /** The outlet this page belongs to. */
  current: boolean;
}

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

/** The city as the outlet's own page would show it (address visibility). */
function publicCity(row: OutletRow): string | null {
  const settings = (row.settings ?? {}) as { storefront?: unknown };
  const visible = resolveStorefrontSettings(settings.storefront)
    .contactVisibility.address;
  if (!visible) return null;
  const address = (row.address ?? {}) as { city?: unknown };
  return text(address.city, 80);
}

/** The outlets as guests may see them, the current one first, then by name. */
export function publicOutlets(
  rows: readonly OutletRow[],
  currentSlug: string,
): PublicOutlet[] {
  return rows
    .map((row) => ({
      slug: row.slug,
      name: row.name,
      city: publicCity(row),
      pin: publicOutletPin(row),
      current: row.slug === currentSlug,
    }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || a.name.localeCompare(b.name),
    )
    .slice(0, MAX_BRAND_OUTLETS);
}

/** The brand's public name, while the brand itself is live (else null). */
export function publicBrand(
  franchise: { name: string; status: string; incomplete: boolean } | null,
): { name: string } | null {
  const live = franchise?.status === 'active' && !franchise.incomplete;
  return live ? { name: franchise.name } : null;
}
