/**
 * Charts (finance-brief D13, analytics-brief §5.2, PRD 00 FND-FR-115,
 * charts-plan), drawn by Apache ECharts on canvas in the EvilCharts visual
 * language (see NOTICE.md). A separate entry (`@ocopus/ui/charts`), and the
 * engine itself is lazy chunks fetched only when a chart mounts: the core
 * (`engine/runtime.ts`) plus the parts a chart draws with
 * (`engine/chart-parts.ts`).
 *
 * Every ECharts type is allowed, pies, donuts and gauges included (charts v2,
 * 2026-10-26); GUIDE.md says which chart fits which question (pie/donut at
 * most 6 slices, gauges for one KPI against a target, never over time).
 * `EChart` is the escape hatch: any page can draw a bespoke option through the
 * same theme, lifecycle, skeleton and failure state, naming its `parts`.
 */
export { default as BarChart, type BarDatum, type BarSeries } from './BarChart.svelte';
export { default as BarList, type BarListItem } from './BarList.svelte';
export { default as StackedBar, type StackedSegment } from './StackedBar.svelte';
export { default as ComparisonBars, type ComparisonDatum } from './ComparisonBars.svelte';
export { default as TrendChart, type TrendDatum } from './TrendChart.svelte';
export { default as Heatmap, type HeatmapAxisItem, type HeatmapCell } from './Heatmap.svelte';
export { default as Sparkline } from './Sparkline.svelte';
export { default as DeltaText } from './DeltaText.svelte';
export { chartToneClass, chartToneVar, toneOfColor, type ChartTone } from './tones';
export { default as EChart } from './engine/EChart.svelte';
export { chartParts, type ChartPartName, type PartLoader } from './engine/chart-parts';
export {
  categoryAxis,
  esc,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  valueAxis,
  withAlpha,
  type ChartTheme,
  type HatchOptions,
  type PatternFill,
  type TooltipRow,
} from './engine/theme';
export {
  ariaDecal,
  dataZoomSlider,
  diverging,
  gapBorder,
  itemTooltip,
  labelBase,
  legendBase,
  markLineStyle,
  polarAxes,
  sequential,
  toneFill,
  toneText,
  visualMapBase,
  type ChartAccent,
  type DivergingOptions,
} from './engine/theme-kit';
