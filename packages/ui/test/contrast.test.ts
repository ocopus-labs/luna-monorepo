import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkDistinct,
  checkPairs,
  contrast,
  readPalettes,
  STYLES,
  parseOklch,
  toHex,
} from '../scripts/check-contrast';
import { BASE_PALETTE_SURFACES, BUSINESS_PALETTES } from '@ocopus/domain/browser';

const palettes = readPalettes(readFileSync(STYLES, 'utf8'));
const fmt = (r: { palette: string; mode: string }, what: string) =>
  `${r.palette} ${r.mode} ${what}`;

describe('palette contrast (WCAG 2.2 AA)', () => {
  it('reads the default and every named palette, light and dark', () => {
    expect(Object.keys(palettes).sort()).toEqual([
      'default',
      'graphite',
      'ledger',
      'luna',
      'stone',
    ]);
  });

  it('the default (:root / .dark) is Luna', () => {
    for (const mode of ['light', 'dark'] as const) {
      const d = palettes.default[mode];
      const l = palettes.luna[mode];
      for (const k of Object.keys(l)) expect(d[k], `${mode} --${k}`).toBe(l[k]);
    }
  });

  it('every text pair is ≥ 4.5:1 and every control/focus/chart pair ≥ 3:1', () => {
    const failed = checkPairs(palettes)
      .filter((r) => !r.pass)
      .map((r) => fmt(r, `--${r.fg} on --${r.bg} ${r.ratio.toFixed(2)} < ${r.min}`));
    expect(failed).toEqual([]);
  });

  it('chart series stay apart (incl. colour-blind simulations); status stays off the lime', () => {
    const failed = checkDistinct(palettes)
      .filter((r) => !r.pass)
      .map((r) => fmt(r, `${r.check} ${r.a}/${r.b} ΔE ${r.distance.toFixed(3)} < ${r.min}`));
    expect(failed).toEqual([]);
  });

  it('Luna is built on the brand: Ink, Lime, Chalk', () => {
    const { light, dark } = palettes.luna;
    expect(toHex(light.primary)).toBe('#c9f36a'); // Lime fill
    expect(toHex(light['primary-foreground'])).toBe('#151719'); // Ink text on it
    expect(toHex(light.foreground)).toBe('#151719');
    expect(toHex(dark.background)).toBe('#151719');
    expect(toHex(dark.foreground)).toBe('#f5f5f0'); // Chalk
    // The lime is never a mark on a light surface: primary-ink takes over.
    expect(contrast(light.primary, light.background)).toBeLessThan(1.5);
    expect(contrast(light['primary-ink'], light.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('the guest accent solver reads the same surfaces as this stylesheet (@ocopus/domain BASE_PALETTE_SURFACES)', () => {
    for (const name of BUSINESS_PALETTES) {
      for (const mode of ['light', 'dark'] as const) {
        const css = palettes[name][mode];
        const table = BASE_PALETTE_SURFACES[name][mode];
        for (const [token, c] of Object.entries(table)) {
          expect(parseOklch(css[token]), `${name} ${mode} --${token}`).toEqual([c.l, c.c, c.h]);
        }
      }
    }
  });
});
