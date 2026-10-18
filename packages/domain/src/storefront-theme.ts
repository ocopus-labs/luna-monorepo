/**
 * Guest page accent (guest-customization-plan §4.4): one owner colour,
 * turned into a token set that passes WCAG 2.2 AA on the chosen base palette
 * in light and dark. Guest surfaces only; the staff app keeps
 * `settings.palette`.
 *
 * Everything here is numbers (`Oklch`), never CSS text: the web formats the
 * one style attribute from these numbers, clamped, so no owner string ever
 * reaches CSS.
 */

import {
  clampChroma,
  contrastLinear,
  distanceLinear,
  hexToLinear,
  linearToOklch,
  oklchToLinear,
  type Oklch,
  type Rgb,
} from './color';
import { BUSINESS_PALETTES, type BusinessPalette } from './palettes';

export type ThemeMode = 'light' | 'dark';

/** The base palette tokens the accent is solved against. */
export interface BaseSurfaceTokens {
  readonly background: Oklch;
  readonly card: Oklch;
  readonly popover: Oklch;
  readonly muted: Oklch;
  readonly foreground: Oklch;
  readonly destructive: Oklch;
  readonly success: Oklch;
}

const o = (l: number, c: number, h: number): Oklch => ({ l, c, h });

/**
 * The surfaces of each palette, copied from `packages/ui/src/styles.css`
 * (`[data-palette=…]` light and dark blocks). `packages/ui/test/contrast.test.ts`
 * fails when the stylesheet and this table disagree.
 */
export const BASE_PALETTE_SURFACES: Readonly<
  Record<BusinessPalette, Readonly<Record<ThemeMode, BaseSurfaceTokens>>>
> = {
  luna: {
    light: {
      background: o(0.983, 0.003, 106),
      card: o(0.997, 0.002, 106),
      popover: o(0.997, 0.002, 106),
      muted: o(0.957, 0.005, 106),
      foreground: o(0.203, 0.005, 248),
      destructive: o(0.53, 0.17, 27),
      success: o(0.5, 0.095, 172),
    },
    dark: {
      background: o(0.203, 0.005, 248),
      card: o(0.222, 0.006, 248),
      popover: o(0.25, 0.006, 248),
      muted: o(0.25, 0.006, 248),
      foreground: o(0.969, 0.007, 106),
      destructive: o(0.68, 0.15, 25),
      success: o(0.74, 0.105, 172),
    },
  },
  ledger: {
    light: {
      background: o(0.985, 0.004, 160),
      card: o(0.995, 0.004, 160),
      popover: o(0.995, 0.004, 160),
      muted: o(0.958, 0.006, 160),
      foreground: o(0.205, 0.006, 160),
      destructive: o(0.53, 0.17, 27),
      success: o(0.5, 0.11, 155),
    },
    dark: {
      background: o(0.155, 0.008, 160),
      card: o(0.172, 0.008, 160),
      popover: o(0.205, 0.008, 160),
      muted: o(0.205, 0.008, 160),
      foreground: o(0.985, 0.005, 160),
      destructive: o(0.68, 0.15, 25),
      success: o(0.74, 0.12, 155),
    },
  },
  graphite: {
    light: {
      background: o(0.985, 0.004, 260),
      card: o(0.995, 0.004, 260),
      popover: o(0.995, 0.004, 260),
      muted: o(0.958, 0.006, 260),
      foreground: o(0.205, 0.006, 260),
      destructive: o(0.53, 0.17, 27),
      success: o(0.5, 0.11, 155),
    },
    dark: {
      background: o(0.155, 0.009, 260),
      card: o(0.172, 0.009, 260),
      popover: o(0.205, 0.009, 260),
      muted: o(0.205, 0.009, 260),
      foreground: o(0.985, 0.005, 260),
      destructive: o(0.68, 0.15, 25),
      success: o(0.74, 0.12, 155),
    },
  },
  stone: {
    light: {
      background: o(0.985, 0.002, 70),
      card: o(0.995, 0.002, 70),
      popover: o(0.995, 0.002, 70),
      muted: o(0.958, 0.004, 70),
      foreground: o(0.205, 0.004, 70),
      destructive: o(0.53, 0.17, 27),
      success: o(0.5, 0.11, 155),
    },
    dark: {
      background: o(0.155, 0.004, 70),
      card: o(0.172, 0.004, 70),
      popover: o(0.205, 0.004, 70),
      muted: o(0.205, 0.004, 70),
      foreground: o(0.985, 0.002, 70),
      destructive: o(0.68, 0.15, 25),
      success: o(0.74, 0.12, 155),
    },
  },
};

/** One mode's derived tokens (CSS custom property names in the comments). */
export interface AccentModeTokens {
  /** `--primary`: the fill (buttons, cart pill). The owner's colour as given. */
  readonly primary: Oklch;
  /** `--primary-foreground`: text on the fill, ≥ 4.5:1. */
  readonly primaryForeground: Oklch;
  /** `--primary-ink`: links and active labels, ≥ 4.5:1 on every text surface. */
  readonly primaryInk: Oklch;
  /** `--ring`: the focus ring (= primary-ink, so ≥ 3:1 holds with room). */
  readonly ring: Oklch;
  /** `--accent`: a soft tint of the hue. */
  readonly accent: Oklch;
  /** `--accent-foreground`: text on the tint, ≥ 4.5:1. */
  readonly accentForeground: Oklch;
}

export interface AccentTokens {
  readonly light: AccentModeTokens;
  readonly dark: AccentModeTokens;
}

/** WCAG AA for text (1.4.3). */
export const ACCENT_TEXT_MIN = 4.5;
/** WCAG AA for non-text marks (1.4.11). */
export const ACCENT_UI_MIN = 3;
/** Solve to a hair above the minimum so rounding never drops below it. */
const SOLVE_MARGIN = 0.05;
/**
 * An accent closer than this (OKLab ΔE) to `destructive` or `success` gets a
 * warning (not a block): an "add" button that reads as an error confuses.
 * Same threshold as the palettes' `STATUS_PRIMARY_MIN`.
 */
export const ACCENT_STATUS_MIN_DISTANCE = 0.12;

export const ACCENT_HEX_PATTERN = /^#[0-9a-f]{6}$/;

/** `#RRGGBB` → lowercase, or null for anything else (no 3-digit form, no names). */
export function normaliseAccentHex(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const v = input.trim().toLowerCase();
  return ACCENT_HEX_PATTERN.test(v) ? v : null;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
/** Fixed precision, so the tokens (and the CSS built from them) are stable. */
function fix(c: Oklch): Oklch {
  return { l: round(c.l, 4), c: round(c.c, 4), h: round(c.h, 2) };
}
/** In gamut at this lightness (chroma reduced as needed), then fixed. */
function at(l: number, c: number, h: number): Oklch {
  return fix({ l, c: clampChroma(l, c, h), h });
}
const lin = (c: Oklch): Rgb => oklchToLinear(c.l, c.c, c.h);
const minContrast = (c: Oklch, surfaces: readonly Oklch[]) =>
  Math.min(...surfaces.map((s) => contrastLinear(lin(c), lin(s))));

const WHITE = o(1, 0, 0);
const BLACK = o(0, 0, 0);

/**
 * The lightness closest to `start` (same hue, chroma clamped to gamut) whose
 * contrast against every surface is ≥ `min`, walking towards black (`down`)
 * or white (`up`). Null when no lightness passes.
 */
function solveLightness(
  start: number,
  chroma: number,
  hue: number,
  surfaces: readonly Oklch[],
  min: number,
  direction: 'down' | 'up',
): Oklch | null {
  const target = min + SOLVE_MARGIN;
  const step = 0.0025;
  for (let i = 0; i <= 400; i++) {
    const l = direction === 'down' ? start - i * step : start + i * step;
    if (l < 0 || l > 1) break;
    const c = at(l, chroma, hue);
    if (minContrast(c, surfaces) >= target) return c;
  }
  return null;
}

/** Text on a fill: the base's ink or white, else pure black or white. */
function foregroundOn(fill: Oklch, ink: Oklch, light: Oklch): Oklch | null {
  const target = ACCENT_TEXT_MIN + SOLVE_MARGIN;
  const ranked = [ink, light]
    .map((c) => ({ c, r: contrastLinear(lin(c), lin(fill)) }))
    .sort((a, b) => b.r - a.r);
  if (ranked[0].r >= target) return fix(ranked[0].c);
  const bw = [BLACK, WHITE]
    .map((c) => ({ c, r: contrastLinear(lin(c), lin(fill)) }))
    .sort((a, b) => b.r - a.r);
  return bw[0].r >= target ? bw[0].c : null;
}

function modeTokens(source: Oklch, base: BusinessPalette, mode: ThemeMode): AccentModeTokens | null {
  const s = BASE_PALETTE_SURFACES[base][mode];
  const textSurfaces = [s.background, s.card, s.popover, s.muted];
  const primary = fix(source);
  const darkInk = BASE_PALETTE_SURFACES[base].light.foreground;
  const lightInk = BASE_PALETTE_SURFACES[base].dark.foreground;
  const primaryForeground = foregroundOn(primary, darkInk, lightInk);
  if (!primaryForeground) return null;

  const dir = mode === 'light' ? 'down' : 'up';
  const primaryInk = solveLightness(source.l, source.c, source.h, textSurfaces, ACCENT_TEXT_MIN, dir);
  if (!primaryInk) return null;

  // The soft tint mirrors Luna's own (light 0.955 / dark 0.30, low chroma).
  const accent =
    mode === 'light'
      ? at(0.955, Math.min(source.c * 0.35, 0.055), source.h)
      : at(0.3, Math.min(source.c * 0.3, 0.045), source.h);
  const accentForeground = solveLightness(
    mode === 'light' ? 0.45 : 0.85,
    Math.min(source.c, 0.12),
    source.h,
    [accent],
    ACCENT_TEXT_MIN,
    dir,
  );
  if (!accentForeground) return null;
  // primary-ink is also a mark on the tint (3:1).
  if (contrastLinear(lin(primaryInk), lin(accent)) < ACCENT_UI_MIN) return null;

  return { primary, primaryForeground, primaryInk, ring: primaryInk, accent, accentForeground };
}

/**
 * The guest token set for an accent on a base palette, light and dark, or
 * null when the hex is invalid or no compliant set exists (then the page
 * renders the base palette's own primary and the settings screen says so).
 */
export function deriveAccentTokens(hex: string, base: BusinessPalette): AccentTokens | null {
  const normal = normaliseAccentHex(hex);
  if (!normal || !(BUSINESS_PALETTES as readonly string[]).includes(base)) return null;
  const rgb = hexToLinear(normal);
  if (!rgb) return null;
  const source = linearToOklch(rgb);
  const light = modeTokens(source, base, 'light');
  const dark = modeTokens(source, base, 'dark');
  return light && dark ? { light, dark } : null;
}

export const ACCENT_WARNINGS = ['accent_near_status'] as const;
export type AccentWarning = (typeof ACCENT_WARNINGS)[number];

/**
 * Warnings for an accent (never a block): `accent_near_status` when it sits
 * within {@link ACCENT_STATUS_MIN_DISTANCE} of the base's `destructive` or
 * `success`, in light or dark.
 */
export function accentWarnings(hex: string, base: BusinessPalette): AccentWarning[] {
  const normal = normaliseAccentHex(hex);
  const rgb = normal ? hexToLinear(normal) : null;
  if (!rgb || !(BUSINESS_PALETTES as readonly string[]).includes(base)) return [];
  for (const mode of ['light', 'dark'] as const) {
    const s = BASE_PALETTE_SURFACES[base][mode];
    for (const status of [s.destructive, s.success]) {
      if (distanceLinear(rgb, lin(status)) < ACCENT_STATUS_MIN_DISTANCE) {
        return ['accent_near_status'];
      }
    }
  }
  return [];
}
