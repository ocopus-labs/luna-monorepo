import { BUSINESS_PALETTES, DEFAULT_BUSINESS_PALETTE, type BusinessPalette } from '@ocopus/domain/browser';

/**
 * The palette choices, in `BUSINESS_PALETTES` order (Luna first), for the
 * setup review and Settings → Appearance. The default says so, since a
 * business that never chose one gets it.
 */
const LABELS: Record<BusinessPalette, { label: string; description: string }> = {
  luna: { label: 'Luna', description: 'Lime on ink and chalk' },
  ledger: { label: 'Ledger', description: 'Deep green on soft green-grey' },
  graphite: { label: 'Graphite', description: 'Ink blue on cool grey' },
  stone: { label: 'Stone', description: 'Near-black on warm stone' },
};

export interface PaletteOption {
  readonly value: BusinessPalette;
  readonly label: string;
  readonly description: string;
}

export const PALETTE_OPTIONS: readonly PaletteOption[] = BUSINESS_PALETTES.map((value) => ({
  value,
  label: LABELS[value].label,
  description:
    value === DEFAULT_BUSINESS_PALETTE
      ? `${LABELS[value].description} · Default`
      : LABELS[value].description,
}));
