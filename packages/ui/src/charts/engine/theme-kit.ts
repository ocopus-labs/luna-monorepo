/**
 * Option fragments for the chart families beyond bar and line (charts-plan
 * §3), in the same EvilCharts language as `./theme.ts` and the UI system's
 * rules (docs/frontend/design/archetypes.md §1):
 *
 * - tokens only: every colour comes through `t.color('var(--…)')`;
 * - sequential ramps are one tone at stepped alpha, never a rainbow;
 *   diverging ramps run `destructive` ↔ a chart tone through a faint neutral;
 * - hatching means "not yet / comparison" (`t.hatch`), never decoration;
 * - lime (`primary`) marks only what matters, and lime or warning *text* on
 *   a canvas uses the `primary-ink` / `warning-ink` tokens (`toneText`), which
 *   meet AA in light mode and are the plain accents in dark;
 * - adjacent shapes (slices, tiles, nodes) are separated by a 1 px gap of the
 *   page colour (`gapBorder`), not by borders.
 *
 * Plain data, no runtime import: unit-tested in `test/chart-options.test.ts`.
 */
import { chartToneVar, type ChartTone } from '../tones';
import { tooltipBase, type ChartTheme } from './theme';

/** A chart tone, or the brand accent (`primary`, the lime). */
export type ChartAccent = ChartTone | 'primary';

const xs = (t: ChartTheme) => ({ fontSize: 12, fontFamily: t.font });

/** The CSS colour of a tone used as a fill (bars, slices, lines). */
export function toneFill(tone: ChartAccent): string {
  return tone === 'primary' ? 'var(--primary)' : chartToneVar(tone);
}

/**
 * The CSS colour of a tone used as **text** (a value label, a centre total):
 * lime and warning switch to their `-ink` tokens; other tones read as they are.
 */
export function toneText(tone: ChartAccent): string {
  if (tone === 'primary') return 'var(--primary-ink)';
  if (tone === 'warning') return 'var(--warning-ink)';
  return chartToneVar(tone);
}

/** Muted xs labels (pie labels, axis names, treemap captions). */
export function labelBase(t: ChartTheme) {
  return { color: t.muted, ...xs(t) };
}

/** The 1 px page-colour gap between adjacent shapes, instead of a border. */
export function gapBorder(t: ChartTheme, width = 1) {
  return { borderColor: t.background, borderWidth: width };
}

/** The EvilCharts tooltip card for item triggers (pie, treemap, sankey, map). */
export function itemTooltip(t: ChartTheme) {
  return { ...tooltipBase(t), trigger: 'item' as const };
}

/** The ECharts legend as small square swatches in muted xs text, scrolling. */
export function legendBase(t: ChartTheme) {
  return {
    show: true,
    type: 'scroll' as const,
    left: 0,
    bottom: 0,
    icon: 'roundRect',
    itemWidth: 10,
    itemHeight: 10,
    itemGap: 16,
    textStyle: labelBase(t),
    inactiveColor: t.alpha(t.muted, 0.35),
    pageIconColor: t.muted,
    pageIconInactiveColor: t.alpha(t.muted, 0.35),
    pageIconSize: 10,
    pageTextStyle: labelBase(t),
  };
}

/**
 * A sequential ramp: one tone at `steps` stepped alphas, faint to full
 * (heatmap cells, choropleth, treemap depth). Never a rainbow.
 */
export function sequential(t: ChartTheme, tone: ChartAccent, steps = 5): string[] {
  const c = t.color(toneFill(tone));
  const n = Math.max(2, Math.round(steps));
  const low = 0.15;
  return Array.from({ length: n }, (_, i) =>
    t.alpha(c, +(low + ((1 - low) * i) / (n - 1)).toFixed(3)),
  );
}

export interface DivergingOptions {
  /** Tone of the low end (default `destructive`). */
  negative?: ChartAccent;
  /** Tone of the high end (default chart tone 1). */
  positive?: ChartAccent;
  /** Steps on each side of the neutral middle (default 3). */
  steps?: number;
}

/**
 * A diverging ramp, low → neutral → high: the negative tone fading out, a
 * faint muted middle, the positive tone fading in (variance, ± change).
 * Length `2 × steps + 1`.
 */
export function diverging(t: ChartTheme, o: DivergingOptions = {}): string[] {
  const { negative = 'destructive', positive = 1, steps = 3 } = o;
  const n = Math.max(1, Math.round(steps));
  const side = (tone: ChartAccent) => {
    const c = t.color(toneFill(tone));
    return Array.from({ length: n }, (_, i) => t.alpha(c, +(1 - (0.75 * i) / n).toFixed(3)));
  };
  return [...side(negative), t.alpha(t.muted, 0.12), ...side(positive).reverse()];
}

/** Polar axes (radial bars): no rules or ticks, muted labels, dashed rings. */
export function polarAxes(t: ChartTheme) {
  const split = {
    lineStyle: { color: t.alpha(t.border, 0.5), type: [3, 3] as number[], width: 1 },
  };
  return {
    angleAxis: {
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: labelBase(t),
      splitLine: split,
    },
    radiusAxis: {
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: labelBase(t),
      splitLine: split,
    },
  };
}

/** Zoom: wheel/pinch inside the grid plus a slim, quiet slider under it. */
export function dataZoomSlider(t: ChartTheme, tone: ChartAccent = 1) {
  const c = t.color(toneFill(tone));
  return [
    { type: 'inside' as const, throttle: 50 },
    {
      type: 'slider' as const,
      height: 16,
      bottom: 0,
      borderColor: 'transparent',
      backgroundColor: t.alpha(t.muted, 0.08),
      fillerColor: t.alpha(c, 0.15),
      dataBackground: {
        lineStyle: { color: t.alpha(t.muted, 0.4), width: 1 },
        areaStyle: { color: t.alpha(t.muted, 0.1) },
      },
      selectedDataBackground: {
        lineStyle: { color: c, width: 1 },
        areaStyle: { color: t.alpha(c, 0.15) },
      },
      handleStyle: { color: t.background, borderColor: t.alpha(t.muted, 0.6) },
      moveHandleSize: 0,
      textStyle: labelBase(t),
      showDetail: false,
    },
  ];
}

/**
 * A target / average line: dashed, muted, never interactive, with an
 * optional xs pill label at its end. Pass it as a series' `markLine`.
 */
export function markLineStyle(t: ChartTheme, label?: string) {
  return {
    silent: true,
    symbol: 'none',
    lineStyle: { color: t.muted, type: [4, 4] as number[], width: 1, opacity: 0.8 },
    label: {
      show: !!label,
      ...(label ? { formatter: label } : {}),
      position: 'insideEndTop' as const,
      color: t.foreground,
      ...xs(t),
      fontSize: 11,
      backgroundColor: t.background,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 999,
      padding: [2, 6],
    },
    emphasis: { disabled: true },
  };
}

/**
 * A hidden visual map that colours by value along a ramp (`sequential` or
 * `diverging`); the chart's own legend or table states the scale in words.
 */
export function visualMapBase(t: ChartTheme, ramp: readonly string[], min = 0, max = 1) {
  return {
    show: false,
    min,
    max,
    calculable: false,
    inRange: { color: [...ramp] },
    textStyle: labelBase(t),
  };
}

/**
 * Colour-blind mode (one `decal` prop on a component): ECharts aria decals
 * drawn as the EvilCharts hatch, a thin stripe at −45° in the page's ink,
 * so series stay apart without relying on colour.
 */
export function ariaDecal(t: ChartTheme) {
  const ink = t.alpha(t.foreground, 0.28);
  return {
    enabled: true,
    decal: {
      show: true,
      decals: [
        {
          symbol: 'rect',
          dashArrayX: [1, 0],
          dashArrayY: [2, 5],
          rotation: -Math.PI / 4,
          color: ink,
        },
        { symbol: 'circle', dashArrayX: [[1, 5]], dashArrayY: [1, 5], symbolSize: 0.9, color: ink },
        {
          symbol: 'rect',
          dashArrayX: [1, 0],
          dashArrayY: [2, 5],
          rotation: Math.PI / 4,
          color: ink,
        },
        { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [1, 4], rotation: 0, color: ink },
      ],
    },
  };
}
