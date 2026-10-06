/**
 * Per-business palette (owner setting). Mirrors `@ocopus/domain`
 * `packages/domain/src/palettes.ts` from PR #45 (`BUSINESS_PALETTES`,
 * `BusinessPalette`, `DEFAULT_BUSINESS_PALETTE`, `isBusinessPalette`,
 * `resolveBusinessPalette`) with the same names; switch to the package import
 * once #45 is in dev. A manager must never send `palette` (403
 * `ROLE_REQUIRED`, and nothing in that request is saved).
 */
export const BUSINESS_PALETTES = ['ledger', 'graphite', 'stone'] as const;
export type BusinessPalette = (typeof BUSINESS_PALETTES)[number];
export const DEFAULT_BUSINESS_PALETTE: BusinessPalette = 'ledger';

export function isBusinessPalette(value: unknown): value is BusinessPalette {
  return typeof value === 'string' && (BUSINESS_PALETTES as readonly string[]).includes(value);
}

/** A palette value, or the default when absent or unknown. */
export function resolveBusinessPalette(value: unknown): BusinessPalette {
  return isBusinessPalette(value) ? value : DEFAULT_BUSINESS_PALETTE;
}

/** `settings.palette` from any business payload; the default when absent or unknown. */
export function paletteOf(raw: unknown): BusinessPalette {
  const settings =
    raw && typeof raw === 'object' ? (raw as { settings?: unknown }).settings : undefined;
  const value =
    settings && typeof settings === 'object'
      ? (settings as { palette?: unknown }).palette
      : undefined;
  return isBusinessPalette(value) ? value : DEFAULT_BUSINESS_PALETTE;
}
