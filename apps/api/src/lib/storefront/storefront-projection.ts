import {
  deriveAccentTokens,
  projectStorefront,
  projectStorefrontTheme,
  resolveStorefrontSettings,
  storefrontMapPoint,
  type AccentTokens,
  type BusinessPalette,
  type PublicStorefront,
  type StorefrontBusinessSource,
  type StorefrontPlan,
  type StorefrontSurface,
} from '@ocopus/domain';

/**
 * The guest pages' `storefront` slice (guest-customization-plan §6.3),
 * embedded in the payloads they already fetch (online config, table info,
 * tracker, privacy notice). Pure CPU over the business row those reads
 * already select: no query of its own.
 */

/** Accent solves kept in process; the result depends only on (hex, base). */
const ACCENT_MEMO_MAX = 1000;
const accentMemo = new Map<string, AccentTokens | null>();

/**
 * `deriveAccentTokens`, memoised (an LRU of {@link ACCENT_MEMO_MAX}): the
 * OKLCH solve runs once per colour and base, not on every guest request.
 */
export function memoAccentTokens(
  hex: string,
  base: BusinessPalette,
): AccentTokens | null {
  const key = `${hex}|${base}`;
  if (accentMemo.has(key)) {
    const hit = accentMemo.get(key) ?? null;
    // Refresh recency.
    accentMemo.delete(key);
    accentMemo.set(key, hit);
    return hit;
  }
  const tokens = deriveAccentTokens(hex, base);
  accentMemo.set(key, tokens);
  if (accentMemo.size > ACCENT_MEMO_MAX) {
    // The first key is the least recently used.
    for (const oldest of accentMemo.keys()) {
      accentMemo.delete(oldest);
      break;
    }
  }
  return tokens;
}

/** For tests: the memo's current size, and a reset. */
export const accentMemoForTests = {
  size: () => accentMemo.size,
  clear: () => accentMemo.clear(),
};

/**
 * The full public slice for one guest surface. `plan` is what the business's
 * plan lets the page show (`storefrontPlanOf` its access state): without
 * `guest-page-themes` the themed keys publish as defaults (pricing v3 §3.5).
 */
export function publicStorefront(
  business: StorefrontBusinessSource,
  surface: StorefrontSurface,
  plan: StorefrontPlan,
  now: Date = new Date(),
): PublicStorefront {
  return projectStorefront(business, surface, now, memoAccentTokens, plan);
}

/** The order tracker: theme and social links only. */
export function trackerStorefront(
  business: StorefrontBusinessSource,
  plan: StorefrontPlan,
): Pick<PublicStorefront, 'theme' | 'social' | 'languages'> {
  const p = projectStorefront(
    business,
    'online',
    new Date(),
    memoAccentTokens,
    plan,
  );
  // i18n PR 4: the guest languages, so the tracker speaks the guest's.
  return { theme: p.theme, social: p.social, languages: p.languages };
}

/** The guest privacy notice: the theme and the guest languages (i18n PR 4). */
export function themeOnlyStorefront(
  business: StorefrontBusinessSource,
  plan: StorefrontPlan,
): Pick<PublicStorefront, 'theme' | 'languages'> {
  return projectStorefrontTheme(business, memoAccentTokens, plan);
}

/**
 * The outlet's map pin as guests may see it (CX7, the tracker map): only
 * when the owner shows the map on their guest pages (Settings › Guest
 * pages › contact; on by default), else null. The same point the business
 * page's map shows, never more.
 */
export function publicOutletPin(business: {
  address?: unknown;
  settings?: unknown;
}): { lat: number; lng: number } | null {
  const settings = (business.settings ?? {}) as { storefront?: unknown };
  if (!resolveStorefrontSettings(settings.storefront).contactVisibility.map) {
    return null;
  }
  return storefrontMapPoint(business.address);
}
