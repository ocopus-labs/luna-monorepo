import { isReservedBusinessSlug } from '@ocopus/domain';

/** What the generator needs: does a business already hold this slug? */
export interface BusinessSlugLookup {
  restaurant: {
    findUnique(args: {
      where: { slug: string };
      select: { id: true };
    }): Promise<unknown>;
  };
}

/** Base for a name with no Latin letters or digits ("अपला अड्डा"). */
export const FALLBACK_SLUG_BASE = 'business';

/** `name` → lowercase ASCII words joined by `-` (may be empty). */
export function businessSlugBase(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * A free slug for a new business, from its name: `apla-adda`, then
 * `apla-adda-1`, `-2`, … A slug the guest host keeps for its own pages
 * (`RESERVED_BUSINESS_SLUGS`: `account`, `track`, `admin`, …;
 * consumer-pages-plan v2 §5.3) is treated as taken, so a business named
 * "Account" gets `account-1` and its short link `/<slug>` never collides
 * with a Luna page. A name with no Latin letters or digits gets
 * `business`, `business-1`, … (never an empty slug).
 */
export async function generateBusinessSlug(
  prisma: BusinessSlugLookup,
  name: string,
): Promise<string> {
  const base = businessSlugBase(name) || FALLBACK_SLUG_BASE;
  let slug = base;
  let counter = 1;
  while (
    isReservedBusinessSlug(slug) ||
    (await prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true },
    }))
  ) {
    slug = `${base}-${counter}`;
    counter++;
  }
  return slug;
}
