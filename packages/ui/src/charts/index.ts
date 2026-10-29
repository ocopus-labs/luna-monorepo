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
// VIZ-2: the cartesian catalog (GUIDE.md says which to use).
export { default as LineChart, type LineCurve } from './LineChart.svelte';
export { default as AreaChart } from './AreaChart.svelte';
export { default as ComboChart } from './ComboChart.svelte';
export {
  default as ScatterChart,
  type ScatterGroup,
  type ScatterPoint,
} from './ScatterChart.svelte';
export {
  default as WaterfallChart,
  type WaterfallOrientation,
  type WaterfallStep,
  type WaterfallTones,
} from './WaterfallChart.svelte';
export { default as RangeChart, type RangeDatum, type RangeVariant } from './RangeChart.svelte';
// VIZ-3: part of a whole, radial and KPI charts (GUIDE.md says which to use).
export { default as DonutChart } from './DonutChart.svelte';
export { default as PieChart } from './PieChart.svelte';
export { default as WaffleChart } from './WaffleChart.svelte';
export { default as MiniDonut } from './MiniDonut.svelte';
export { default as RoseChart, type RoseDatum } from './RoseChart.svelte';
export { default as FunnelChart, type FunnelStep } from './FunnelChart.svelte';
export { default as TreemapChart, type TreemapItem } from './TreemapChart.svelte';
export { default as SunburstChart } from './SunburstChart.svelte';
export { default as RadarChart, type RadarAxis, type RadarSeries } from './RadarChart.svelte';
export { default as RadialBar, type RadialBarItem } from './RadialBar.svelte';
export { default as GaugeChart, type GaugeBand } from './GaugeChart.svelte';
export { default as ProgressRing } from './ProgressRing.svelte';
export { default as BulletChart, type BulletRow } from './BulletChart.svelte';
// VIZ-4: flows, relations and hierarchies (GUIDE.md says which to use).
export {
  default as SankeyChart,
  type FlowLink,
  type FlowNode,
  type LinkColour,
} from './SankeyChart.svelte';
export { default as ChordChart } from './ChordChart.svelte';
export {
  default as NetworkGraph,
  type NetworkGroup,
  type NetworkLayout,
  type NetworkNode,
} from './NetworkGraph.svelte';
export { default as TreeChart, type TreeDatum, type TreeLayout } from './TreeChart.svelte';
export { default as StreamChart } from './StreamChart.svelte';
// VIZ-5: time, multivariate and stats charts, and the Kpi-slot sparks (GUIDE.md says which to use).
export {
  default as MatrixHeatmap,
  type MatrixAxisItem,
  type MatrixCell,
  type MatrixState,
} from './MatrixHeatmap.svelte';
export {
  default as CalendarHeatmap,
  type CalendarDay,
  type CalendarLayout,
} from './CalendarHeatmap.svelte';
export {
  default as GanttChart,
  type GanttKind,
  type GanttLane,
  type GanttTask,
} from './GanttChart.svelte';
export {
  default as TimelineChart,
  type TimelineFrame,
  type TimelineItem,
} from './TimelineChart.svelte';
export {
  default as ParallelChart,
  type ParallelAxis,
  type ParallelGroup,
  type ParallelItem,
} from './ParallelChart.svelte';
export { default as ScatterMatrix } from './ScatterMatrix.svelte';
export {
  default as BoxPlot,
  type BoxGroup,
  type BoxOrientation,
  type BoxStats,
} from './BoxPlot.svelte';
export { default as Candlestick, type CandleDatum } from './Candlestick.svelte';
export {
  default as PictorialBar,
  type PictorialDatum,
  type PictorialSymbol,
} from './PictorialBar.svelte';
export { default as SparkArea } from './SparkArea.svelte';
export { default as SparkBar } from './SparkBar.svelte';
export { default as WinLoss } from './WinLoss.svelte';
export {
  default as ChoroplethMap,
  type GeoAsset,
  type GeoDatum,
  type GeoMapName,
} from './ChoroplethMap.svelte';
export { default as PointMap, type MapGroup, type MapPoint } from './PointMap.svelte';
export {
  default as FlowMap,
  type MapFlow,
  type MapPlace,
  type MapPlaceKind,
} from './FlowMap.svelte';
export { default as MapRankList, type MapRankRow } from './MapRankList.svelte';
export { loadGeo, GEO_URLS } from './geo/assets';
export {
  INDIA_STATES,
  indiaState,
  indiaStateByGst,
  indiaStateByLgd,
  indiaStateCode,
  type IndiaState,
} from './geo/regions';
export { default as ScaleLegend, type ScaleLegendState } from './ScaleLegend.svelte';
export type { PartChartProps } from './PartsBase.svelte';
export { groupParts, type PartDatum, type PartSlice } from './options/parts';
export { default as ChartFrame, type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
export type { ChartMark, ChartSeries, SeriesDatum } from './options/cartesian';
export { scaleTick, type ValueScale } from './options/scale';
export type { CategoryKind } from './options/labels';
export { chartToneClass, chartToneVar, toneOfColor, type ChartTone } from './tones';
export { default as EChart } from './engine/EChart.svelte';
export { chartParts, partsFor, type ChartPartName, type PartLoader } from './engine/chart-parts';
export {
  categoryAxis,
  esc,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  valueAxis,
  withAlpha,
  type ChartSize,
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
