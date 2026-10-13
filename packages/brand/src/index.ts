/**
 * The brand, as one swappable token (marketing-brief §4.3, D3).
 *
 * The product is **Luna**, made by **Ocopus Labs**. Everything user-facing
 * that names the product or the company, links to it or gives a contact
 * address reads `BRAND` (or `resolveBrand()` for build-time env overrides).
 * Changing the brand is the one-line `BRAND = BRANDS.<key>` switch below plus
 * a re-shoot of the app screenshots. `brand-guard` fails a build that
 * hardcodes a brand name outside this package.
 *
 * The domain is not chosen yet: the `luna` preset keeps the placeholder
 * `example.in` origins and emails (overridable per deploy with
 * PUBLIC_SITE_URL / PUBLIC_APP_URL / PUBLIC_SUPPORT_EMAIL / PUBLIC_SALES_EMAIL).
 */

export interface Brand {
  /** The product name as it appears in copy ("Luna"). */
  readonly name: string;
  /**
   * The company that makes the product, for © lines, legal and footer copy,
   * "by …" credits, email footers and the seller-of-record display.
   */
  readonly company: string;
  /**
   * The endorsed name, `"<name> by <company>"` ("Luna by Ocopus Labs"), for
   * an endorsement: footers, the © area, about screens, email footers,
   * author/publisher metadata. Headings and titles use plain `name`.
   */
  readonly endorsed: string;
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
  /**
   * Optional OKLCH accent override for when the brand has its own colour:
   * links, focus and accent text, so `light` must read on a white page
   * (≥ 4.5:1) and `dark` on an ink one.
   */
  readonly accent?: { readonly light: string; readonly dark: string };
  /** The brand's own palette, for its logo, icons and chrome (not a business's palette). */
  readonly colors?: BrandColors;
}

/** Hex from the logo sheet; `oklch` is the same colour for the CSS tokens. */
export interface BrandColor {
  readonly hex: string;
  readonly oklch: string;
}

export interface BrandColors {
  /** Near-black: text, the app-icon tile. */
  readonly ink: BrandColor;
  /**
   * The signature accent. A fill only: behind Ink text or on Ink grounds
   * (14.1:1). Never text or a thin line on white or Chalk (1.3:1).
   */
  readonly lime: BrandColor;
  /** Warm off-white: light grounds, text on Ink. */
  readonly chalk: BrandColor;
  /** Mid grey: secondary marks. 4.3:1 on Ink, 4.2:1 on white: large text only. */
  readonly slate: BrandColor;
}

/** Luna's palette (logo sheet, 2026-10-13). */
export const LUNA_COLORS: BrandColors = {
  ink: { hex: '#151719', oklch: 'oklch(0.203 0.005 248.1)' },
  lime: { hex: '#C9F36A', oklch: 'oklch(0.907 0.17 124)' },
  chalk: { hex: '#F5F5F0', oklch: 'oklch(0.969 0.007 106.5)' },
  slate: { hex: '#777D83', oklch: 'oklch(0.587 0.012 248)' },
};

const TAGLINE = 'Billing, kitchen tickets and tables for restaurants in India.';

/** A preset with its endorsed name derived, so no copy spells it out. */
function preset<const T extends Omit<Brand, 'endorsed'>>(b: T): T & { readonly endorsed: string } {
  return { ...b, endorsed: `${b.name} by ${b.company}` };
}

/** Every preset. `luna` is live; `placeholder` stays for tests and previews. */
export const BRANDS = {
  /** Visibly neutral, so nobody mistakes it for a decision. */
  placeholder: preset({
    name: 'Product name',
    company: 'Company name',
    wordmark: null,
    mark: 'mark.svg',
    domain: 'example.in',
    siteUrl: 'https://example.in',
    appUrl: 'https://app.example.in',
    tagline: TAGLINE,
    supportEmail: 'support@example.in',
  }),
  /** The product. Logo files: `assets/` (scripts/build-assets.mjs). */
  luna: preset({
    name: 'Luna',
    company: 'Ocopus Labs',
    wordmark: 'wordmark.svg',
    mark: 'mark.svg',
    // TODO(domain): the domain isn't chosen yet. These stay on the placeholder
    // until it is; deploys override them with PUBLIC_SITE_URL / PUBLIC_APP_URL /
    // PUBLIC_SUPPORT_EMAIL / PUBLIC_SALES_EMAIL.
    domain: 'example.in',
    siteUrl: 'https://example.in',
    appUrl: 'https://app.example.in',
    tagline: TAGLINE,
    supportEmail: 'support@example.in',
    // From Lime, the same values as the Luna palette's `--primary-ink` in
    // @ocopus/ui: Lime itself fails as text on white (1.3:1), so on light
    // grounds it is the darkened lime-olive; on dark grounds Lime itself.
    accent: { light: 'oklch(0.47 0.115 130)', dark: LUNA_COLORS.lime.oklch },
    colors: LUNA_COLORS,
  }),
} satisfies Record<string, Brand>;

export type BrandKey = keyof typeof BRANDS;

/** ← The one-line brand switch. */
export const BRAND: Brand = BRANDS.luna;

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
 * working names, the shortlist candidates that weren't picked, and every
 * preset name that isn't the placeholder (so "Luna" too: copy reads
 * `BRAND.name`). Bare "ocopus" was the working product name; the guard still
 * lets the company name ("Ocopus Labs") and the `@ocopus/` package scope
 * through (see `scripts/brand-guard.mjs`).
 */
export const GUARDED_BRAND_NAMES: readonly string[] = [
  'ocopus',
  'RestaurantPro',
  'Orvia',
  'Menova',
  ...Object.entries(BRANDS)
    .filter(([key]) => key !== 'placeholder')
    .map(([, b]) => b.name),
];

/**
 * Phrases that start with a guarded name but are allowed: the company names
 * ("Ocopus Labs"). The guard skips a guarded name when one of these follows.
 */
export const GUARD_ALLOWED_PHRASES: readonly string[] = [
  ...new Set(Object.values(BRANDS).map((b) => b.company)),
];
