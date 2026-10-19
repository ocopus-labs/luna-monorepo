import {
  BUSINESS_PALETTES,
  DEFAULT_BUSINESS_PALETTE,
  type BusinessPalette,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * The palette choices, in `BUSINESS_PALETTES` order (Luna first), for the
 * setup review and Settings → Appearance. The default says so, since a
 * business that never chose one gets it.
 */
const LABELS: Record<BusinessPalette, { label: string; description: () => string }> = {
  luna: { label: 'Luna', description: m.settings_palette_luna },
  ledger: { label: 'Ledger', description: m.settings_palette_ledger },
  graphite: { label: 'Graphite', description: m.settings_palette_graphite },
  stone: { label: 'Stone', description: m.settings_palette_stone },
};

export interface PaletteOption {
  readonly value: BusinessPalette;
  readonly label: string;
  readonly description: string;
}

/** Names are the palettes' own (Luna, Ledger, …); the description reads the UI language when read. */
export const PALETTE_OPTIONS: readonly PaletteOption[] = BUSINESS_PALETTES.map((value) => ({
  value,
  label: LABELS[value].label,
  get description() {
    const description = LABELS[value].description();
    return value === DEFAULT_BUSINESS_PALETTE
      ? m.settings_palette_default({ description })
      : description;
  },
}));
