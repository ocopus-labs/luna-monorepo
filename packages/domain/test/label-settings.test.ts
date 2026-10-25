import { describe, expect, it } from 'vitest';
import {
  BUSINESS_SETTINGS_FIELD_SECTIONS,
  DEFAULT_LABEL_SETTINGS,
  LABEL_SETTINGS_LIMITS,
  SETTINGS_SECTIONS,
  labelSettingsOf,
  labelSizeMeasure,
} from '../src';

describe('label settings (RX-14)', () => {
  it('is its own settings section, saved through PATCH …/settings', () => {
    expect(SETTINGS_SECTIONS).toContain('labels');
    expect(BUSINESS_SETTINGS_FIELD_SECTIONS.labels).toBe('labels');
  });

  it('defaults when unset or malformed', () => {
    expect(labelSettingsOf(null)).toEqual(DEFAULT_LABEL_SETTINGS);
    expect(labelSettingsOf({ labels: 'x' })).toEqual(DEFAULT_LABEL_SETTINGS);
    expect(
      labelSettingsOf({ labels: { makerRole: 'wizard', printMaker: 'yes', netQuantity: ' ' } }),
    ).toEqual(DEFAULT_LABEL_SETTINGS);
  });

  it('reads what was saved, trimmed and capped', () => {
    const s = labelSettingsOf({
      labels: {
        makerRole: 'importer',
        makerName: '  Trendz Retail  ',
        makerAddress: 'A'.repeat(500),
        careEmail: 'care@trendz.in',
        carePhone: '020 4000 1000',
        countryOfOrigin: 'Bangladesh',
        printMaker: false,
        packaged: true,
        netQuantity: '1 U',
        showPrice: false,
        sizeChart: { M: 'Chest 102 cm', ' ': 'x', L: 7, XL: 'Chest 112 cm' },
      },
    });
    expect(s.makerRole).toBe('importer');
    expect(s.makerName).toBe('Trendz Retail');
    expect(s.makerAddress).toHaveLength(LABEL_SETTINGS_LIMITS.address);
    expect(s.printMaker).toBe(false);
    expect(s.packaged).toBe(true);
    expect(s.netQuantity).toBe('1 U');
    expect(s.showPrice).toBe(false);
    expect(s.sizeChart).toEqual({ M: 'Chest 102 cm', XL: 'Chest 112 cm' });
  });

  it('caps the size chart', () => {
    const chart = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`S${i}`, `${i} cm`]));
    expect(Object.keys(labelSettingsOf({ labels: { sizeChart: chart } }).sizeChart)).toHaveLength(
      LABEL_SETTINGS_LIMITS.sizeChartEntries,
    );
  });

  it('finds a size measurement case-insensitively', () => {
    const s = { sizeChart: { M: 'Chest 102 cm' } };
    expect(labelSizeMeasure(s, 'm')).toBe('Chest 102 cm');
    expect(labelSizeMeasure(s, 'L')).toBeNull();
    expect(labelSizeMeasure(s, null)).toBeNull();
  });
});
