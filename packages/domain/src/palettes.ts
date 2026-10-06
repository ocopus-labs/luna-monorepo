/**
 * Colour palettes the web app offers; chosen per business by an owner and
 * stored as `settings.palette`. Unset means `DEFAULT_BUSINESS_PALETTE`.
 */
export const BUSINESS_PALETTES = ['ledger', 'graphite', 'stone'] as const;
export type BusinessPalette = (typeof BUSINESS_PALETTES)[number];
export const DEFAULT_BUSINESS_PALETTE: BusinessPalette = 'ledger';

export function isBusinessPalette(value: unknown): value is BusinessPalette {
  return (
    typeof value === 'string' &&
    (BUSINESS_PALETTES as readonly string[]).includes(value)
  );
}

/** The stored palette, or the default when unset or unknown. */
export function resolveBusinessPalette(value: unknown): BusinessPalette {
  return isBusinessPalette(value) ? value : DEFAULT_BUSINESS_PALETTE;
}
