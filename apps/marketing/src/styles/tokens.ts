/**
 * "Service Ticket" tokens (marketing-brief §3.2). The day arc is four
 * surfaces, not a theme toggle: `day` (thermal-roll cream), `dusk` (warm
 * paper), `night` (ink-green kitchen black) and `rush`, the night surface at
 * the kitchen beat. Every section declares its phase with `data-phase`; the
 * CSS custom properties below switch with it. `test/contrast.test.ts`
 * checks every text and UI pair in every phase against WCAG 2.2 AA.
 *
 * `heat` and `chili` are state colours only (time pressure, late), never a
 * CTA. By day, heat is only ever a fill under ink text (it is too light to
 * stand alone on paper); the state always has a text label too. One green
 * CTA per viewport.
 */

export type Phase = 'day' | 'dusk' | 'night' | 'rush';

export interface PhaseTokens {
  readonly paper: string;
  readonly 'paper-2': string;
  readonly ink: string;
  readonly 'ink-muted': string;
  readonly rule: string;
  /** CTA fill, links, focus ring. */
  readonly accent: string;
  /** Text on an accent fill. */
  readonly 'on-accent': string;
  /** Link and accent text on `paper`. */
  readonly 'accent-text': string;
  readonly heat: string;
  readonly chili: string;
  /** Text on a heat fill (the rush clock, a warning chip). */
  readonly 'on-heat': string;
  /** Text on a chili fill (the late chip). */
  readonly 'on-chili': string;
}

const day: PhaseTokens = {
  paper: 'oklch(0.975 0.012 85)',
  'paper-2': 'oklch(0.945 0.016 85)',
  ink: 'oklch(0.2 0.02 160)',
  'ink-muted': 'oklch(0.45 0.015 160)',
  rule: 'oklch(0.86 0.012 85)',
  accent: 'oklch(0.40 0.085 158)',
  'on-accent': 'oklch(0.985 0.008 85)',
  'accent-text': 'oklch(0.40 0.085 158)',
  heat: 'oklch(0.72 0.16 60)',
  chili: 'oklch(0.55 0.19 28)',
  'on-heat': 'oklch(0.2 0.02 160)',
  'on-chili': 'oklch(0.985 0.008 85)',
};

const dusk: PhaseTokens = {
  ...day,
  paper: 'oklch(0.93 0.03 70)',
  'paper-2': 'oklch(0.9 0.035 68)',
  'ink-muted': 'oklch(0.42 0.02 150)',
  rule: 'oklch(0.8 0.03 70)',
  accent: 'oklch(0.38 0.085 158)',
  'accent-text': 'oklch(0.37 0.085 158)',
};

const night: PhaseTokens = {
  paper: 'oklch(0.165 0.008 160)',
  'paper-2': 'oklch(0.2 0.01 160)',
  ink: 'oklch(0.97 0.01 85)',
  'ink-muted': 'oklch(0.72 0.01 85)',
  rule: 'oklch(0.3 0.01 160)',
  accent: 'oklch(0.66 0.135 156)',
  'on-accent': 'oklch(0.165 0.008 160)',
  'accent-text': 'oklch(0.72 0.135 156)',
  heat: 'oklch(0.78 0.15 65)',
  chili: 'oklch(0.68 0.17 28)',
  'on-heat': 'oklch(0.165 0.008 160)',
  'on-chili': 'oklch(0.165 0.008 160)',
};

const rush: PhaseTokens = {
  ...night,
  paper: 'oklch(0.14 0.01 160)',
  'paper-2': 'oklch(0.185 0.012 160)',
};

export const PHASES: Readonly<Record<Phase, PhaseTokens>> = { day, dusk, night, rush };

/** The phase's custom properties as a CSS declaration block. */
export function phaseCss(t: PhaseTokens): string {
  return Object.entries(t)
    .map(([k, v]) => `--${k}:${v}`)
    .join(';');
}

/** The `<style>` the layout inlines: `:root` is day, `[data-phase]` switches. */
export function tokensCss(accent?: { light: string; dark: string }): string {
  const withAccent = (p: Phase): PhaseTokens => {
    const t = PHASES[p];
    if (!accent) return t;
    const a = p === 'day' || p === 'dusk' ? accent.light : accent.dark;
    return { ...t, accent: a, 'accent-text': a };
  };
  const rules = (Object.keys(PHASES) as Phase[]).map(
    (p) => `[data-phase="${p}"]{${phaseCss(withAccent(p))};color-scheme:${p === 'day' || p === 'dusk' ? 'light' : 'dark'}}`,
  );
  return `:root{${phaseCss(withAccent('day'))}}${rules.join('')}`;
}
