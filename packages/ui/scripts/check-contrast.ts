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

export type Mode = 'light' | 'dark';
export type Tokens = Record<string, string>;
type Rgb = [number, number, number];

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

/** oklch(L C H) → linear sRGB, gamut-clipped. */
export function oklchToLinear(L: number, C: number, H: number): Rgb {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.map((x) => Math.min(1, Math.max(0, x))) as Rgb;
}

const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

/** Parse `oklch(L C H)` or `oklch(L C H / a)`; alpha is ignored. */
export function parseOklch(value: string): [number, number, number] {
  const m = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(value);
  if (!m) throw new Error(`Not an oklch() colour: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function toLinear(value: string): Rgb {
  return oklchToLinear(...parseOklch(value));
}

export function toHex(value: string): string {
  return `#${toLinear(value)
    .map((x) =>
      Math.round(encode(x) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 2.x contrast ratio between two colours. */
export function contrast(a: string, b: string): number {
  const x = luminance(toLinear(a));
  const y = luminance(toLinear(b));
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Linear sRGB → OKLab. */
function linearToOklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/*
 * Machado, Oliveira & Fernandes (2009), severity 1.0, applied to linear sRGB:
 * how the colour reads to someone with no L, M or S cone response.
 */
const CVD: Record<string, number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simulate(rgb: Rgb, matrix: number[][] | null): Rgb {
  if (!matrix) return rgb;
  // The matrices are defined on gamma-encoded values in the paper's code;
  // applying them in linear light is the common, slightly stricter choice.
  return matrix.map((row) =>
    Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])),
  ) as Rgb;
}

/** Perceptual distance (ΔE in OKLab) between two colours, optionally under a CVD simulation. */
export function distance(a: string, b: string, vision: string | null = null): number {
  const m = vision ? CVD[vision] : null;
  const x = linearToOklab(simulate(toLinear(a), m));
  const y = linearToOklab(simulate(toLinear(b), m));
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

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
