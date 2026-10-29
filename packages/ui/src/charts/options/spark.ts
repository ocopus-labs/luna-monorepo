/**
 * Geometry of the Kpi-slot sparks (VIZ-5: `SparkArea`, `SparkBar`,
 * `WinLoss`). They are plain SVG/markup (no engine chunk, so a grid of six
 * tiles costs nothing), and their shapes are computed here as pure data:
 * `test/chart-options-time.test.ts`.
 */

export interface SparkPoint {
  x: number;
  y: number;
}

/** Finite figures only (a missing day is a gap, not a zero). */
const finite = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/**
 * The line and area of a spark in a `w × h` box, oldest first: one path
 * segment per run of figures (a missing figure breaks the line), the area
 * closed down to the box floor (or to zero, when figures go below it).
 */
export function sparkPaths(values: readonly (number | null)[], w: number, h: number) {
  const known = values.filter(finite);
  if (known.length < 2)
    return { line: '', area: '', last: null as SparkPoint | null, zero: null as number | null };
  const hi = Math.max(...known);
  const lo = Math.min(...known);
  const span = hi - lo || 1;
  const pad = 2;
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * w : w / 2);
  const y = (v: number) => pad + ((hi - v) / span) * (h - pad * 2);
  const runs: SparkPoint[][] = [];
  let run: SparkPoint[] = [];
  values.forEach((v, i) => {
    if (finite(v)) run.push({ x: x(i), y: y(v) });
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  });
  if (run.length) runs.push(run);
  const base = lo < 0 ? y(0) : h;
  const d = (pts: SparkPoint[]) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${r(p.x)} ${r(p.y)}`).join(' ');
  const line = runs.map(d).join(' ');
  const area = runs
    .filter((p) => p.length > 1)
    .map(
      (p) => `${d(p)} L${r(p[p.length - 1]?.x ?? 0)} ${r(base)} L${r(p[0]?.x ?? 0)} ${r(base)} Z`,
    )
    .join(' ');
  const lastRun = runs[runs.length - 1];
  return { line, area, last: lastRun?.[lastRun.length - 1] ?? null, zero: lo < 0 ? y(0) : null };
}

const r = (n: number) => Math.round(n * 100) / 100;

export interface SparkBar {
  i: number;
  /** Top and height in % of the box. */
  top: number;
  height: number;
  below: boolean;
  /** Not final yet (today so far): hatched. */
  pending: boolean;
  highlight: boolean;
  gap: boolean;
}

/** The bars of a `SparkBar`: the last `pending` ones hatched, `highlight` in the full tone. */
export function sparkBars(
  values: readonly (number | null)[],
  o: { pending?: number; highlight?: number } = {},
): SparkBar[] {
  const known = values.filter(finite);
  const hi = Math.max(0, ...known);
  const lo = Math.min(0, ...known);
  const span = hi - lo || 1;
  const pending = Math.max(0, o.pending ?? 0);
  const hl = o.highlight ?? values.length - 1 - pending;
  return values.map((v, i) => {
    const val = finite(v) ? v : 0;
    return {
      i,
      top: ((hi - Math.max(val, 0)) / span) * 100,
      height: (Math.abs(val) / span) * 100,
      below: val < 0,
      pending: i >= values.length - pending,
      highlight: i === hl,
      gap: !finite(v),
    };
  });
}

export type WinLossMark = 'up' | 'down' | 'even' | 'none';

/** Each period above (`up`), below (`down`) or on (`even`) its mark; `none` without a figure. */
export function winLoss(values: readonly (number | null)[], mark = 0): WinLossMark[] {
  return values.map((v) => (!finite(v) ? 'none' : v > mark ? 'up' : v < mark ? 'down' : 'even'));
}

/** How many periods were up, down and counted. */
export function winLossCounts(marks: readonly WinLossMark[]) {
  return {
    up: marks.filter((m) => m === 'up').length,
    down: marks.filter((m) => m === 'down').length,
    total: marks.filter((m) => m !== 'none').length,
  };
}
