export type ChartTone =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 'warning'
  | 'destructive'
  | 'muted';

// Literal class names, so Tailwind sees every one.
const TEXT: Record<string, string> = {
  1: 'text-chart-1',
  2: 'text-chart-2',
  3: 'text-chart-3',
  4: 'text-chart-4',
  5: 'text-chart-5',
  6: 'text-chart-6',
  7: 'text-chart-7',
  8: 'text-chart-8',
  warning: 'text-warning',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground/40',
};

/** `text-chart-n` (or a status token) for a chart tone; fills use `currentColor`. */
export function chartToneClass(tone: ChartTone): string {
  return TEXT[String(tone)] ?? 'text-chart-8';
}

const VAR: Record<string, string> = {
  1: 'var(--chart-1)',
  2: 'var(--chart-2)',
  3: 'var(--chart-3)',
  4: 'var(--chart-4)',
  5: 'var(--chart-5)',
  6: 'var(--chart-6)',
  7: 'var(--chart-7)',
  8: 'var(--chart-8)',
  warning: 'var(--warning)',
  destructive: 'var(--destructive)',
  muted: 'var(--muted-foreground)',
};

/** The CSS colour of a chart tone, for chart configs and SVG fills. */
export function chartToneVar(tone: ChartTone): string {
  return VAR[String(tone)] ?? 'var(--chart-8)';
}

/**
 * A stored category colour as a tone: `chart-3` → 3. Anything else (a legacy
 * `#rrggbb`) is `null`; the caller then uses `fallback`.
 */
export function toneOfColor(color: string | null | undefined): ChartTone | null {
  const m = /^chart-([1-8])$/.exec(color ?? '');
  return m ? (Number(m[1]) as ChartTone) : null;
}
