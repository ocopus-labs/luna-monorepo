import { financialYearStartFor } from '@ocopus/domain';
import type { TaxSettings } from '../interfaces';
import { DEFAULT_TAX_SETTINGS } from '../interfaces';

/** The business columns the tax defaults depend on. */
export const TAX_SETTINGS_ROW_SELECT = {
  settings: true,
  currency: true,
  address: true,
} as const;

export interface TaxSettingsRow {
  settings?: unknown;
  currency?: string | null;
  address?: unknown;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * `settings.tax` with every default filled in. The financial-year start a
 * business never chose is April for a clearly Indian business (address
 * country India, else INR or GST: `@ocopus/domain` `isIndianBusiness`) and
 * January elsewhere; a stored month, January included, is kept as is.
 *
 * Every reader that numbers invoices or credit notes, or shows the tax
 * settings, goes through this, so the FY label can't differ between the
 * settings page, the invoice and the credit note.
 */
export function resolveTaxSettings(row: TaxSettingsRow | null): TaxSettings {
  const settings = recordOf(row?.settings);
  const stored = recordOf(settings.tax) as Partial<TaxSettings>;
  const address = recordOf(row?.address);
  const currency =
    row?.currency ??
    (typeof settings.currency === 'string' ? settings.currency : null);
  return {
    ...DEFAULT_TAX_SETTINGS,
    ...stored,
    financialYearStart: financialYearStartFor(stored.financialYearStart, {
      country: typeof address.country === 'string' ? address.country : null,
      currency,
      taxRegime: typeof stored.regime === 'string' ? stored.regime : null,
    }),
  };
}
