/**
 * Marketing tokens (marketing-brief §3.0 reference lock: sunday / Shopify POS
 * monochrome). White canvas, near-black ink, mid-grey muted text, light
 * hairlines. The primary CTA is a near-black pill. Ledger green (the app's
 * primary) is only for links, focus, the eyebrow and the Popular marker.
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
  accent: 'oklch(0.42 0.09 158)', // Ledger green
  'accent-text': 'oklch(0.42 0.09 158)',
};

const dark: ToneTokens = {
  bg: 'oklch(0.185 0.004 85)',
  'bg-2': 'oklch(0.23 0.004 85)',
  fg: 'oklch(0.985 0.002 85)',
  'fg-muted': 'oklch(0.76 0.004 85)',
  rule: 'oklch(0.32 0.004 85)',
  cta: 'oklch(1 0 0)',
  'on-cta': 'oklch(0.185 0.004 85)',
  accent: 'oklch(0.78 0.11 156)',
  'accent-text': 'oklch(0.8 0.11 156)',
};

export const TONES: Readonly<Record<Tone, ToneTokens>> = { light, dark };

const declarations = (t: ToneTokens) =>
  Object.entries(t)
    .map(([k, v]) => `--${k}:${v}`)
    .join(';');

/**
 * The tones with the brand's accent override (`BRAND.accent`) applied: its
 * `light` value on the light tone, `dark` on the ink band.
 */
export function tonesWith(accent?: { light: string; dark: string }): Readonly<Record<Tone, ToneTokens>> {
  if (!accent) return TONES;
  return {
    light: { ...light, accent: accent.light, 'accent-text': accent.light },
    dark: { ...dark, accent: accent.dark, 'accent-text': accent.dark },
  };
}

/** The brand's own palette (`BRAND.colors`), for the logo tile: the same in both tones. */
export type BrandPalette = Readonly<Record<'ink' | 'lime' | 'chalk' | 'slate', { readonly oklch: string }>>;

/** The `<style>` the layout inlines: `:root` is light, `[data-tone=dark]` switches. */
export function tokensCss(accent?: { light: string; dark: string }, colors?: BrandPalette): string {
  const t = tonesWith(accent);
  const brand = colors
    ? Object.entries(colors)
        .map(([k, v]) => `;--brand-${k}:${v.oklch}`)
        .join('')
    : ';--brand-ink:var(--fg);--brand-lime:var(--bg)';
  return `:root{${declarations(t.light)}${brand};color-scheme:light}[data-tone="dark"]{${declarations(t.dark)};color-scheme:dark}`;
}
