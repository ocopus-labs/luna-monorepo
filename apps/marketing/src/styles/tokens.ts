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
  bg: 'oklch(0.969 0.007 106.5)', // Chalk #F5F5F0: the v2 canvas
  'bg-2': 'oklch(1 0 0)', // white: cards, frames and plan cards on Chalk
  fg: 'oklch(0.203 0.005 248.1)', // Ink #151719
  'fg-muted': 'oklch(0.46 0.006 248)', // a darker Slate: Slate itself is 3.8:1 on Chalk
  rule: 'oklch(0.9 0.007 106)', // hairlines on Chalk
  cta: 'oklch(0.203 0.005 248.1)',
  'on-cta': 'oklch(1 0 0)',
  accent: 'oklch(0.47 0.115 130)', // the app's primary-ink (lime-olive)
  'accent-text': 'oklch(0.47 0.115 130)',
};

const dark: ToneTokens = {
  bg: 'oklch(0.203 0.005 248.1)', // Ink
  'bg-2': 'oklch(0.25 0.006 248)',
  fg: 'oklch(0.985 0.002 85)',
  'fg-muted': 'oklch(0.76 0.004 85)',
  rule: 'oklch(0.33 0.006 248)',
  cta: 'oklch(1 0 0)',
  'on-cta': 'oklch(0.203 0.005 248.1)',
  accent: 'oklch(0.907 0.17 124)', // the brand lime
  'accent-text': 'oklch(0.907 0.17 124)',
};

export const TONES: Readonly<Record<Tone, ToneTokens>> = { light, dark };

const declarations = (t: ToneTokens) =>
  Object.entries(t)
    .map(([k, v]) => `--${k}:${v}`)
    .join(';');

/**
 * The tones with the brand's accent override (`BRAND.accent`) applied: its
 * `light` value on the light tone, `dark` on the ink band (where it is also
 * the CTA fill).
 */
export function tonesWith(accent?: { light: string; dark: string }): Readonly<Record<Tone, ToneTokens>> {
  if (!accent) return TONES;
  return {
    light: { ...light, accent: accent.light, 'accent-text': accent.light },
    // On the ink band the CTA is the brand's own fill (Lime behind Ink text,
    // 14:1), the one place the signature colour is a surface on the site.
    dark: { ...dark, accent: accent.dark, 'accent-text': accent.dark, cta: accent.dark },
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
