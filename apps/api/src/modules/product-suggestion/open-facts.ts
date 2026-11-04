import { parseNetQuantity, type NetQuantity } from '@ocopus/domain';

/**
 * The Open Food Facts family (scan-product-suggestion): three public
 * product databases on the same v2 API, asked in this order. Their data is
 * ODbL and their photos CC BY-SA; every suggestion carries the credit.
 */
export const OPEN_FACTS_SOURCES = [
  {
    id: 'open_food_facts',
    name: 'Open Food Facts',
    origin: 'https://world.openfoodfacts.org',
    imageHosts: ['images.openfoodfacts.org', 'static.openfoodfacts.org'],
  },
  {
    id: 'open_beauty_facts',
    name: 'Open Beauty Facts',
    origin: 'https://world.openbeautyfacts.org',
    imageHosts: ['images.openbeautyfacts.org', 'static.openbeautyfacts.org'],
  },
  {
    id: 'open_products_facts',
    name: 'Open Products Facts',
    origin: 'https://world.openproductsfacts.org',
    imageHosts: [
      'images.openproductsfacts.org',
      'static.openproductsfacts.org',
    ],
  },
] as const;

export type OpenFactsSource = (typeof OPEN_FACTS_SOURCES)[number];
export type ProductSourceId = OpenFactsSource['id'];

/** Only these fields are asked for (and so ever read). */
export const OPEN_FACTS_FIELDS = [
  'product_name',
  'product_name_en',
  'product_name_hi',
  'brands',
  'quantity',
  'categories_tags',
  'image_front_url',
  'image_url',
].join(',');

/** The photo licence of the whole family. */
export const OPEN_FACTS_PHOTO_LICENSE = 'CC BY-SA';

export function productUrl(source: OpenFactsSource, code: string): string {
  return `${source.origin}/api/v2/product/${encodeURIComponent(code)}?fields=${OPEN_FACTS_FIELDS}`;
}

export interface ProductSuggestionCredit {
  /** Who to credit: "Open Food Facts contributors". */
  readonly text: string;
  /** The photo licence ("CC BY-SA"); the data itself is ODbL. */
  readonly license: string;
  /** The product's public page. */
  readonly url: string;
}

export interface ProductSuggestion {
  readonly source: ProductSourceId;
  readonly sourceName: string;
  readonly name: string;
  readonly brand: string | null;
  /** The label's own text ("400 g e"). */
  readonly quantity: string | null;
  /** The quantity as a weight or volume, when it is one. */
  readonly netQuantity: NetQuantity | null;
  /** The most specific category, in English ("Instant noodles"). */
  readonly categoryHint: string | null;
  /** Every English category, most specific first (for matching ours). */
  readonly categoryTerms: string[];
  readonly imageUrl: string | null;
  readonly credit: ProductSuggestionCredit;
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

/** Taxonomy tags are lower-case slugs; a capitalised one ("en:Hazelnutx") is typed free text. */
const TAXONOMY_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** `en:instant-noodles` → `Instant noodles`; null for other languages and free text. */
function englishTerm(tag: unknown): string | null {
  if (typeof tag !== 'string' || !tag.startsWith('en:')) return null;
  const slug = tag.slice(3);
  if (!TAXONOMY_SLUG.test(slug)) return null;
  const words = slug.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The English categories, most specific (last) first, at most 10. */
function categoryTerms(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const terms = [...(tags as unknown[])].reverse().map(englishTerm);
  return [...new Set(terms.filter((t): t is string => t !== null))].slice(
    0,
    10,
  );
}

/** An https URL with no credentials or port; else null. */
function plainHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const extras = url.username || url.password || url.port;
  return url.protocol === 'https:' && !extras ? url : null;
}

/** A photo URL on the source's own image host, https only; else null. */
export function sourceImage(
  source: OpenFactsSource,
  raw: unknown,
): string | null {
  const url = plainHttpsUrl(raw);
  const hosts: readonly string[] = source.imageHosts;
  return url && hosts.includes(url.hostname) ? url.toString() : null;
}

/** True when `raw` is a photo URL of any source in the family. */
export function isOpenFactsImage(raw: string): boolean {
  return OPEN_FACTS_SOURCES.some((s) => sourceImage(s, raw) !== null);
}

/** At most the first two brands ("Nutella, Ferrero"). */
function brandOf(raw: unknown): string | null {
  const brands = text(raw, 200);
  if (!brands) return null;
  const first = brands
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2);
  return first.join(', ').slice(0, 100) || null;
}

/** The product of a v2 answer that found one (`status: 1`), else null. */
function productOf(body: unknown): Record<string, unknown> | null {
  const b = (body ?? {}) as { status?: unknown; product?: unknown };
  const product = b.status === 1 ? b.product : null;
  return product && typeof product === 'object'
    ? (product as Record<string, unknown>)
    : null;
}

/**
 * One source's v2 answer as a suggestion, or `null` when it names no
 * product (status 0, no name).
 */
export function suggestionFrom(
  source: OpenFactsSource,
  code: string,
  body: unknown,
): ProductSuggestion | null {
  const p = productOf(body);
  const name = p && (text(p.product_name_en, 100) ?? text(p.product_name, 100));
  if (!p || !name) return null;
  const quantity = text(p.quantity, 40);
  const terms = categoryTerms(p.categories_tags);
  return {
    source: source.id,
    sourceName: source.name,
    name,
    brand: brandOf(p.brands),
    quantity,
    netQuantity: parseNetQuantity(quantity),
    categoryHint: terms[0] ?? null,
    categoryTerms: terms,
    imageUrl:
      sourceImage(source, p.image_front_url) ??
      sourceImage(source, p.image_url),
    credit: {
      text: `${source.name} contributors`,
      license: OPEN_FACTS_PHOTO_LICENSE,
      url: `${source.origin}/product/${encodeURIComponent(code)}`,
    },
  };
}
