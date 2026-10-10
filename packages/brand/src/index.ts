/**
 * The brand, as one swappable token (marketing-brief §4.3, D3).
 *
 * The product name isn't chosen yet. Everything user-facing that names the
 * product, links to it or gives a contact address reads `BRAND` (or
 * `resolveBrand()` for build-time env overrides). Changing the brand is the
 * one-line `BRAND = BRANDS.<key>` switch below plus a re-shoot of the app
 * screenshots. `brand-guard` fails a build that hardcodes a brand name
 * outside this package.
 */

export interface Brand {
  /** The product name as it appears in copy ("Product name" until chosen). */
  readonly name: string;
  /**
   * An SVG wordmark in `packages/brand/assets`, or `null` to generate one from
   * the marketing display face at build (so a name change needs no designer).
   */
  readonly wordmark: string | null;
  /** Square logomark SVG in `packages/brand/assets` (favicon, OG image). */
  readonly mark: string;
  /** Bare domain, no scheme (`example.in`). */
  readonly domain: string;
  /** Marketing site origin, no trailing slash. */
  readonly siteUrl: string;
  /** Web app origin, no trailing slash. */
  readonly appUrl: string;
  /** One sentence, used in the footer and metadata. */
  readonly tagline: string;
  readonly supportEmail: string;
  /** Falls back to `supportEmail` when unset (brief Q13). */
  readonly salesEmail?: string;
  /** Optional OKLCH accent override for when the final brand has its own colour. */
  readonly accent?: { readonly light: string; readonly dark: string };
}

const TAGLINE = 'Billing, kitchen tickets and tables for restaurants in India.';

/** Every preset. Only `placeholder` is live until a name is chosen. */
export const BRANDS = {
  /** Visibly neutral, so nobody mistakes it for a decision. */
  placeholder: {
    name: 'Product name',
    wordmark: null,
    mark: 'mark.svg',
    domain: 'example.in',
    siteUrl: 'https://example.in',
    appUrl: 'https://app.example.in',
    tagline: TAGLINE,
    supportEmail: 'support@example.in',
  },
  /** Shortlist candidate (trademark and domain check pending). */
  orvia: {
    name: 'Orvia',
    wordmark: null,
    mark: 'mark.svg',
    domain: 'orvia.in',
    siteUrl: 'https://orvia.in',
    appUrl: 'https://app.orvia.in',
    tagline: TAGLINE,
    supportEmail: 'support@orvia.in',
    salesEmail: 'sales@orvia.in',
  },
  /** Shortlist candidate (trademark and domain check pending). */
  menova: {
    name: 'Menova',
    wordmark: null,
    mark: 'mark.svg',
    domain: 'menova.in',
    siteUrl: 'https://menova.in',
    appUrl: 'https://app.menova.in',
    tagline: TAGLINE,
    supportEmail: 'support@menova.in',
    salesEmail: 'sales@menova.in',
  },
} as const satisfies Record<string, Brand>;

export type BrandKey = keyof typeof BRANDS;

/** ← The one-line brand switch. */
export const BRAND: Brand = BRANDS.placeholder;

/** Build env that may override a brand's URLs and emails (staging, previews). */
export interface BrandEnv {
  readonly PUBLIC_BRAND?: string;
  readonly PUBLIC_SITE_URL?: string;
  readonly PUBLIC_APP_URL?: string;
  readonly PUBLIC_SUPPORT_EMAIL?: string;
  readonly PUBLIC_SALES_EMAIL?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function origin(raw: string, key: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} must be an absolute URL, got "${raw}"`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${key} must be http(s), got "${raw}"`);
  }
  return url.origin;
}

function email(raw: string, key: string): string {
  const v = raw.trim();
  if (!EMAIL.test(v)) throw new Error(`${key} must be an email address, got "${raw}"`);
  return v;
}

const set = (v: string | undefined): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * The brand with build-env overrides applied and validated. `PUBLIC_BRAND`
 * picks a preset (default: `BRAND`); the URL and email vars override it. An
 * invalid value throws, so a bad deploy fails the build instead of shipping a
 * broken link.
 */
export function resolveBrand(env: BrandEnv = {}, base: Brand = BRAND): Brand {
  let brand: Brand = base;
  if (set(env.PUBLIC_BRAND)) {
    const key = env.PUBLIC_BRAND.trim() as BrandKey;
    if (!(key in BRANDS)) {
      throw new Error(`PUBLIC_BRAND must be one of ${Object.keys(BRANDS).join(', ')}`);
    }
    brand = BRANDS[key];
  }
  const siteUrl = set(env.PUBLIC_SITE_URL)
    ? origin(env.PUBLIC_SITE_URL, 'PUBLIC_SITE_URL')
    : origin(brand.siteUrl, 'siteUrl');
  const appUrl = set(env.PUBLIC_APP_URL)
    ? origin(env.PUBLIC_APP_URL, 'PUBLIC_APP_URL')
    : origin(brand.appUrl, 'appUrl');
  const supportEmail = email(
    set(env.PUBLIC_SUPPORT_EMAIL) ? env.PUBLIC_SUPPORT_EMAIL : brand.supportEmail,
    'PUBLIC_SUPPORT_EMAIL',
  );
  const salesRaw = set(env.PUBLIC_SALES_EMAIL) ? env.PUBLIC_SALES_EMAIL : brand.salesEmail;
  return {
    ...brand,
    siteUrl,
    appUrl,
    supportEmail,
    ...(salesRaw ? { salesEmail: email(salesRaw, 'PUBLIC_SALES_EMAIL') } : {}),
  };
}

/** Sales address, falling back to support (brief Q13). */
export const salesEmailOf = (brand: Brand): string => brand.salesEmail ?? brand.supportEmail;

/**
 * Names the guard refuses outside this package (case-insensitive): the old
 * working names and every preset that isn't the placeholder.
 */
export const GUARDED_BRAND_NAMES: readonly string[] = [
  'ocopus',
  'RestaurantPro',
  ...Object.entries(BRANDS)
    .filter(([key]) => key !== 'placeholder')
    .map(([, b]) => b.name),
];
