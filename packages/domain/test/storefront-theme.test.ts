import { describe, expect, it } from 'vitest';
import {
  ACCENT_STATUS_MIN_DISTANCE,
  ACCENT_TEXT_MIN,
  ACCENT_UI_MIN,
  BASE_PALETTE_SURFACES,
  BUSINESS_PALETTES,
  accentWarnings,
  contrastOklch,
  deriveAccentTokens,
  hexToLinear,
  linearToHex,
  linearToOklch,
  normaliseAccentHex,
  oklchToLinear,
  type AccentModeTokens,
  type Oklch,
} from '../src/index';

const hexOf = (c: Oklch) => linearToHex(oklchToLinear(c.l, c.c, c.h));

function assertModeAA(t: AccentModeTokens, base: (typeof BUSINESS_PALETTES)[number], mode: 'light' | 'dark', label: string) {
  const s = BASE_PALETTE_SURFACES[base][mode];
  const fail = (pair: string, r: number, min: number) => `${label} ${base} ${mode} ${pair} ${r.toFixed(2)} < ${min}`;
  const check = (pair: string, a: Oklch, b: Oklch, min: number) => {
    const r = contrastOklch(a, b);
    expect(r, fail(pair, r, min)).toBeGreaterThanOrEqual(min);
  };
  check('primary-foreground/primary', t.primaryForeground, t.primary, ACCENT_TEXT_MIN);
  for (const surface of ['background', 'card', 'popover', 'muted'] as const) {
    check(`primary-ink/${surface}`, t.primaryInk, s[surface], ACCENT_TEXT_MIN);
    check(`ring/${surface}`, t.ring, s[surface], ACCENT_UI_MIN);
  }
  check('accent-foreground/accent', t.accentForeground, t.accent, ACCENT_TEXT_MIN);
  check('primary-ink/accent', t.primaryInk, t.accent, ACCENT_UI_MIN);
}

describe('colour maths', () => {
  it('round-trips hex through OKLCH', () => {
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffd400', '#7a3e9d', '#808080']) {
      const rgb = hexToLinear(hex)!;
      const c = linearToOklch(rgb);
      expect(hexOf(c)).toBe(hex);
    }
  });

  it('refuses anything but #rrggbb', () => {
    for (const bad of ['#fff', 'red', 'ffd400', '#ffd40', '#ffd4000', 'rgb(1,2,3)', '', null, 42]) {
      expect(normaliseAccentHex(bad)).toBeNull();
    }
    expect(normaliseAccentHex(' #FFD400 ')).toBe('#ffd400');
  });
});

describe('deriveAccentTokens — WCAG AA over a hue × lightness × chroma sweep, every base, light and dark', () => {
  // 360° in 15° steps × 5 lightnesses × 3 chromas, in gamut (chroma clamped
  // by converting through sRGB), against all four bases.
  const sweep: string[] = [];
  for (let h = 0; h < 360; h += 15)
    for (const l of [0.25, 0.45, 0.6, 0.75, 0.92])
      for (const c of [0.04, 0.12, 0.25]) sweep.push(hexOf({ l, c, h }));
  const extremes = ['#ffd400', '#f5f5f5', '#ffffff', '#000000', '#808080', '#00ff00', '#ff0000', '#0000ff'];

  for (const base of BUSINESS_PALETTES) {
    it(`${base}: every derived pair passes`, () => {
      for (const hex of [...new Set([...sweep, ...extremes])]) {
        const t = deriveAccentTokens(hex, base);
        // A compliant set exists for every sweep colour (fallback null only where impossible).
        expect(t, `${hex} on ${base}`).not.toBeNull();
        assertModeAA(t!.light, base, 'light', hex);
        assertModeAA(t!.dark, base, 'dark', hex);
      }
    });
  }

  it('keeps the owner colour as the fill and darkens only the ink in light mode', () => {
    const t = deriveAccentTokens('#ffd400', 'luna')!;
    expect(hexOf(t.light.primary)).toBe('#ffd400');
    expect(hexOf(t.dark.primary)).toBe('#ffd400');
    expect(t.light.primaryInk.l).toBeLessThan(t.light.primary.l);
    expect(t.light.primaryInk.h).toBeCloseTo(t.light.primary.h, 0);
    expect(t.light.ring).toEqual(t.light.primaryInk);
  });

  it('a dark accent already readable on light keeps its own lightness for ink', () => {
    const t = deriveAccentTokens('#1e3a8a', 'luna')!;
    expect(t.light.primaryInk.l).toBeCloseTo(t.light.primary.l, 2);
    expect(t.dark.primaryInk.l).toBeGreaterThan(t.dark.primary.l);
  });

  it('returns numbers with fixed precision (stable CSS, stable memo keys)', () => {
    const t = deriveAccentTokens('#7a3e9d', 'stone')!;
    for (const mode of [t.light, t.dark])
      for (const c of Object.values(mode)) {
        expect(Number.isFinite(c.l) && Number.isFinite(c.c) && Number.isFinite(c.h)).toBe(true);
        expect(Math.round(c.l * 1e4) / 1e4).toBe(c.l);
        expect(Math.round(c.h * 100) / 100).toBe(c.h);
      }
  });

  it('is null for an invalid hex or base', () => {
    expect(deriveAccentTokens('#fff', 'luna')).toBeNull();
    expect(deriveAccentTokens('#ffd400', 'nope' as 'luna')).toBeNull();
  });
});

describe('accentWarnings — near a status colour', () => {
  it('warns for a red close to destructive and a teal close to success', () => {
    expect(accentWarnings('#c62828', 'luna')).toEqual(['accent_near_status']);
    const success = BASE_PALETTE_SURFACES.luna.light.success;
    expect(accentWarnings(hexOf(success), 'luna')).toEqual(['accent_near_status']);
  });

  it('stays quiet for a clearly different accent', () => {
    expect(accentWarnings('#ffd400', 'luna')).toEqual([]);
    expect(accentWarnings('#1e3a8a', 'graphite')).toEqual([]);
    expect(ACCENT_STATUS_MIN_DISTANCE).toBe(0.12);
  });
});
