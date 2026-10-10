/**
 * Charts (finance-brief D13, analytics-brief §5.2, PRD 00 FND-FR-115), on the
 * vendored EvilCharts SV bar and area charts with the LayerChart provider
 * (`./evilcharts`, MIT, see NOTICE.md).
 * A separate entry (`@ocopus/ui/charts`) so LayerChart only loads on routes
 * that draw a chart. No pies, donuts or gauges.
 */
export { default as BarChart, type BarDatum, type BarSeries } from './BarChart.svelte';
export { default as BarList, type BarListItem } from './BarList.svelte';
export { default as StackedBar, type StackedSegment } from './StackedBar.svelte';
export {
  default as ComparisonBars,
  type ComparisonDatum,
} from './ComparisonBars.svelte';
export { default as TrendChart, type TrendDatum } from './TrendChart.svelte';
export {
  default as Heatmap,
  type HeatmapAxisItem,
  type HeatmapCell,
} from './Heatmap.svelte';
export { default as Sparkline } from './Sparkline.svelte';
export { default as DeltaText } from './DeltaText.svelte';
export { chartToneClass, chartToneVar, toneOfColor, type ChartTone } from './tones';
