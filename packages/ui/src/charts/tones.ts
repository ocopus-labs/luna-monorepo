export type ChartTone = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 'warning' | 'muted';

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
  muted: 'text-muted-foreground/40',
};

/** `text-chart-n` (or a status token) for a chart tone; fills use `currentColor`. */
export function chartToneClass(tone: ChartTone): string {
  return TEXT[String(tone)] ?? 'text-chart-8';
}
