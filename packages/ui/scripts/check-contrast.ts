#!/usr/bin/env node
/**
 * WCAG contrast check for every palette in `src/styles.css`, light and dark
 * (docs/frontend/design/theme-options.md). It reads the token blocks, resolves
 * each palette the way the cascade does (`:root` → `.dark` → the palette's
 * light block → its dark block), and checks every foreground/background pair
 * the components use against WCAG 2.2 AA:
 *
 *   - text pairs ≥ 4.5:1 (1.4.3),
 *   - non-text pairs (focus ring, input borders, primary-ink marks, chart
 *     series against the page) ≥ 3:1 (1.4.11),
 *
 * plus two distinctness checks that contrast alone can't express: the chart
 * series stay apart under simulated protanopia, deuteranopia and tritanopia,
 * and the status colours stay apart from the brand primary.
 *
 *   node scripts/check-contrast.ts          # table, exits 1 on a failure
 *
 * `test/contrast.test.ts` runs the same checks in `pnpm --filter @ocopus/ui test`.
 * Erasable TypeScript only, so Node 24 runs it without a build.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  contrast,
  distance,
  oklchToLinear,
  parseOklch,
  toHex,
  toLinear,
} from '@ocopus/domain/browser';

export type Mode = 'light' | 'dark';
export type Tokens = Record<string, string>;

export interface PairResult {
  palette: string;
  mode: Mode;
  fg: string;
  bg: string;
  ratio: number;
  min: number;
  kind: 'text' | 'ui';
  pass: boolean;
}

export interface DistinctResult {
  palette: string;
  mode: Mode;
  check: string;
  a: string;
  b: string;
  distance: number;
  min: number;
  pass: boolean;
}

/* ── Colour maths ─────────────────────────────────────────────────────── */

// One copy of the maths, shared with the guest page accent solver
// (`@ocopus/domain` color.ts; run `pnpm --filter @ocopus/domain build` once
// before calling this script directly).
export { contrast, distance, oklchToLinear, parseOklch, toHex, toLinear };

/* ── Reading styles.css ───────────────────────────────────────────────── */

function declarations(body: string): Tokens {
  const out: Tokens = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** The first top-level block whose selector list starts with `selector`. */
function block(css: string, selector: RegExp): Tokens {
  const m = new RegExp(`(?:^|\\n)${selector.source}\\s*(?:,[^{]*)?\\{([^}]*)\\}`).exec(css);
  return m ? declarations(m[1]) : {};
}

/** `{ luna: { light, dark }, ledger: … }` resolved through the cascade. */
export function readPalettes(css: string): Record<string, Record<Mode, Tokens>> {
  const root = block(css, /:root/);
  const dark = block(css, /\.dark/);
  const names = [...css.matchAll(/:root\[data-palette='([a-z]+)'\]\s*,/g)].map((m) => m[1]);
  const out: Record<string, Record<Mode, Tokens>> = {
    default: { light: root, dark: { ...root, ...dark } },
  };
  for (const name of names) {
    const pl = block(css, new RegExp(`:root\\[data-palette='${name}'\\]`));
    const pd = block(css, new RegExp(`:root\\[data-palette='${name}'\\]\\.dark`));
    out[name] = { light: { ...root, ...pl }, dark: { ...root, ...dark, ...pl, ...pd } };
  }
  return out;
}

/* ── The pairs ────────────────────────────────────────────────────────── */

/** Text on its surface: 4.5:1. `[foreground, background]`. */
export const TEXT_PAIRS: [string, string][] = [
  ['foreground', 'background'],
  ['foreground', 'canvas'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'canvas'],
  ['muted-foreground', 'muted'],
  ['muted-foreground', 'card'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ['primary-foreground', 'primary'],
  // `text-primary` (links, active labels, icons) reads `--primary-ink`.
  ['primary-ink', 'background'],
  ['primary-ink', 'card'],
  ['primary-ink', 'popover'],
  ['primary-ink', 'muted'],
  ['accent-panel-foreground', 'accent-panel'],
  ['foreground', 'accent-panel-raised'],
  ['sidebar-foreground', 'sidebar'],
  ['sidebar-accent-foreground', 'sidebar-accent'],
  ['destructive-foreground', 'destructive'],
  ['success-foreground', 'success'],
  ['info-foreground', 'info'],
  ['warning-foreground', 'warning'],
  ['destructive-soft-foreground', 'destructive-soft'],
  ['success-soft-foreground', 'success-soft'],
  ['warning-soft-foreground', 'warning-soft'],
  ['info-soft-foreground', 'info-soft'],
  // Error and status words set straight on the page (`text-destructive`, …).
  ['destructive', 'background'],
  ['destructive', 'card'],
  ['warning-ink', 'background'],
  ['warning-ink', 'card'],
  ['scan-ink', 'scan-paper'],
];

/** Controls, focus and marks against the page: 3:1. */
export const UI_PAIRS: [string, string][] = [
  ['ring', 'background'],
  ['ring', 'card'],
  ['ring', 'popover'],
  ['input', 'background'],
  ['input', 'card'],
  ['primary-ink', 'accent'],
  ['success', 'background'],
  ['destructive', 'muted'],
];

export const CHARTS = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
];

/** Chart series must read against the page (3:1) in the default palette. */
export const CHART_MIN = 3;
/** Minimum OKLab ΔE between any two of chart-1..5 under every vision type. */
export const CHART_CVD_MIN = 0.06;
/** …and between any two of all eight with typical vision. */
export const CHART_ALL_MIN = 0.08;
/** Status colours must be clearly apart from the brand primary. */
export const STATUS_PRIMARY_MIN = 0.12;
export const STATUS_PRIMARY_PALETTES = ['default', 'luna'];

export function checkPairs(palettes: Record<string, Record<Mode, Tokens>>): PairResult[] {
  const out: PairResult[] = [];
  for (const [palette, modes] of Object.entries(palettes)) {
    for (const mode of ['light', 'dark'] as Mode[]) {
      const t = modes[mode];
      const run = (pairs: [string, string][], min: number, kind: 'text' | 'ui') => {
        for (const [fg, bg] of pairs) {
          if (!t[fg] || !t[bg])
            throw new Error(`${palette} ${mode}: --${fg} or --${bg} is missing`);
          const ratio = contrast(t[fg], t[bg]);
          out.push({ palette, mode, fg, bg, ratio, min, kind, pass: ratio >= min });
        }
      };
      run(TEXT_PAIRS, 4.5, 'text');
      run(UI_PAIRS, 3, 'ui');
      run(
        CHARTS.map((c) => [c, 'background'] as [string, string]),
        CHART_MIN,
        'ui',
      );
    }
  }
  return out;
}

export function checkDistinct(palettes: Record<string, Record<Mode, Tokens>>): DistinctResult[] {
  const out: DistinctResult[] = [];
  for (const [palette, modes] of Object.entries(palettes)) {
    for (const mode of ['light', 'dark'] as Mode[]) {
      const t = modes[mode];
      for (const vision of [null, 'protanopia', 'deuteranopia', 'tritanopia']) {
        const set = vision ? CHARTS.slice(0, 5) : CHARTS;
        const min = vision ? CHART_CVD_MIN : CHART_ALL_MIN;
        for (let i = 0; i < set.length; i++)
          for (let j = i + 1; j < set.length; j++) {
            const d = distance(t[set[i]], t[set[j]], vision);
            out.push({
              palette,
              mode,
              check: `charts ${vision ?? 'typical'}`,
              a: set[i],
              b: set[j],
              distance: d,
              min,
              pass: d >= min,
            });
          }
      }
      // Luna's primary is a lime, so its greens moved to teal. Ledger's deep
      // green primary predates this check and is left as it was.
      if (!STATUS_PRIMARY_PALETTES.includes(palette)) continue;
      for (const s of ['success', 'warning', 'destructive', 'info']) {
        const d = distance(t[s], t.primary);
        out.push({
          palette,
          mode,
          check: 'status vs primary',
          a: s,
          b: 'primary',
          distance: d,
          min: STATUS_PRIMARY_MIN,
          pass: d >= STATUS_PRIMARY_MIN,
        });
      }
    }
  }
  return out;
}

export const STYLES = join(dirname(fileURLToPath(import.meta.url)), '../src/styles.css');

/* ── CLI ──────────────────────────────────────────────────────────────── */

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const palettes = readPalettes(readFileSync(STYLES, 'utf8'));
  const pairs = checkPairs(palettes);
  const distinct = checkDistinct(palettes);
  const only = process.argv[2];
  for (const r of pairs.filter((p) => !only || p.palette === only)) {
    console.log(
      `${r.palette.padEnd(9)} ${r.mode.padEnd(5)} ${r.fg.padEnd(28)} on ${r.bg.padEnd(20)} ${r.ratio
        .toFixed(2)
        .padStart(6)}  ${r.pass ? 'ok' : `FAIL < ${r.min}`}`,
    );
  }
  const worst = new Map<string, DistinctResult>();
  for (const r of distinct) {
    const key = `${r.palette} ${r.mode} ${r.check}`;
    if (!worst.has(key) || r.distance < worst.get(key)!.distance) worst.set(key, r);
  }
  for (const r of worst.values()) {
    if (only && r.palette !== only) continue;
    console.log(
      `${r.palette.padEnd(9)} ${r.mode.padEnd(5)} ${r.check.padEnd(24)} closest ${r.a}/${r.b} ΔE ${r.distance.toFixed(3)}  ${r.pass ? 'ok' : `FAIL < ${r.min}`}`,
    );
  }
  const failed = [...pairs, ...distinct].filter((r) => !r.pass);
  for (const f of failed) console.error('FAIL', JSON.stringify(f));
  console.log(failed.length ? `\n${failed.length} failing checks` : '\nAll contrast checks pass.');
  process.exit(failed.length ? 1 : 0);
}
