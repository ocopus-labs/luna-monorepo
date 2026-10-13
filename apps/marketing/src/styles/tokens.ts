/**
 * Marketing tokens (marketing-brief §3.0 reference lock: sunday / Shopify POS
 * monochrome). White canvas, near-black ink, mid-grey muted text, light
 * hairlines. The primary CTA is a near-black pill. The accent follows the
 * app's default palette: on white it is the lime-olive `primary-ink` (the brand
 * lime itself is ~1.3:1 on white, so it can't be text or a focus ring), on
 * the ink band it is the lime. It is only for links, focus, the eyebrow and
 * the Popular marker.
 * `dark` is the one ink band (the final CTA). `test/contrast.test.ts` checks
 * every pair against WCAG 2.2 AA.
 */

export type Tone = 'light' | 'dark';

export interface ToneTokens {
  /** Page surface. */
  readonly bg: string;
  /** Recessed surface: screenshot backdrops, the table header. */
  readonly 'bg-2': string;
  readonly fg: string;
  readonly 'fg-muted': string;
  /** Hairlines between sections and rows. */
  readonly rule: string;
  /** The primary CTA fill (a near-black pill on white). */
  readonly cta: string;
  readonly 'on-cta': string;
  /** Focus ring, eyebrow, the Popular marker. */
  readonly accent: string;
  /** Links and accent text on `bg`. */
  readonly 'accent-text': string;
}

const light: ToneTokens = {
  bg: 'oklch(1 0 0)', // #fff
  'bg-2': 'oklch(0.982 0.003 85)', // warm near-white band
  fg: 'oklch(0.185 0.004 85)', // near-black ink
  'fg-muted': 'oklch(0.53 0.003 60)', // ≈ #6e6d6c
  rule: 'oklch(0.928 0.006 264)', // ≈ #e5e7eb
  cta: 'oklch(0.185 0.004 85)',
  'on-cta': 'oklch(1 0 0)',
  accent: 'oklch(0.47 0.115 130)', // the app's primary-ink (lime-olive)
  'accent-text': 'oklch(0.47 0.115 130)',
};

const dark: ToneTokens = {
  bg: 'oklch(0.185 0.004 85)',
  'bg-2': 'oklch(0.23 0.004 85)',
  fg: 'oklch(0.985 0.002 85)',
  'fg-muted': 'oklch(0.76 0.004 85)',
  rule: 'oklch(0.32 0.004 85)',
  cta: 'oklch(1 0 0)',
  'on-cta': 'oklch(0.185 0.004 85)',
  accent: 'oklch(0.907 0.17 124)', // the brand lime
  'accent-text': 'oklch(0.907 0.17 124)',
};

export const TONES: Readonly<Record<Tone, ToneTokens>> = { light, dark };

const declarations = (t: ToneTokens) =>
  Object.entries(t)
    .map(([k, v]) => `--${k}:${v}`)
    .join(';');

/** The `<style>` the layout inlines: `:root` is light, `[data-tone=dark]` switches. */
export function tokensCss(accent?: { light: string; dark: string }): string {
  const l = accent ? { ...light, accent: accent.light, 'accent-text': accent.light } : light;
  return `:root{${declarations(l)};color-scheme:light}[data-tone="dark"]{${declarations(dark)};color-scheme:dark}`;
}
