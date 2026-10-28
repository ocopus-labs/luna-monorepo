import {
  withAlpha,
  type ChartTheme,
  type HatchOptions,
  type PatternFill,
} from '../../src/charts/engine/theme';

/**
 * A `ChartTheme` without a DOM or canvas, for asserting option objects: every
 * token resolves to a fixed `rgba()`, hatch and dot fills are tagged objects
 * so a test can tell which shapes are hatched and with what settings.
 */
const TOKENS: Record<string, string> = {
  'var(--chart-1)': 'rgba(100,160,20,1)',
  'var(--chart-2)': 'rgba(20,100,160,1)',
  'var(--chart-3)': 'rgba(160,20,100,1)',
  'var(--primary)': 'rgba(200,240,60,1)',
  'var(--primary-ink)': 'rgba(80,110,20,1)',
  'var(--warning)': 'rgba(240,160,20,1)',
  'var(--warning-ink)': 'rgba(150,80,10,1)',
  'var(--destructive)': 'rgba(220,40,40,1)',
  'var(--foreground)': 'rgba(10,10,10,1)',
  'var(--muted-foreground)': 'rgba(110,110,110,1)',
  'var(--border)': 'rgba(220,220,220,1)',
  'var(--background)': 'rgba(250,250,250,1)',
};

export type FakeFill = { kind: 'hatch' | 'dots'; colour: string; options?: HatchOptions };

export function fakeTheme(o: { motion?: boolean } = {}): ChartTheme {
  const color = (css: string) => TOKENS[css] ?? 'rgba(1,2,3,1)';
  return {
    color,
    alpha: withAlpha,
    hatch: (colour, options) => ({ kind: 'hatch', colour, options }) as unknown as PatternFill,
    dots: (colour) => ({ kind: 'dots', colour }) as unknown as PatternFill,
    foreground: color('var(--foreground)'),
    muted: color('var(--muted-foreground)'),
    border: color('var(--border)'),
    background: color('var(--background)'),
    font: 'Test Sans',
    // 6 px a character: deterministic label fitting in tests.
    textWidth: (text) => text.length * 6,
    motion: o.motion ?? true,
  };
}
