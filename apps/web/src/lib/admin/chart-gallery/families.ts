import type { Component } from 'svelte';

/**
 * VIZ-7 chart gallery (charts plan §6): every `@ocopus/ui/charts` component,
 * grouped by family, on literal sample data. Super admin only (it lives
 * under `/admin`, which 404s for anyone else). Each family is its own lazy
 * chunk, so the page shows the same per-family loading a real dashboard
 * does, and only the families scrolled to load their engine parts.
 *
 * The "when to use" lines are the GUIDE's (`packages/ui/src/charts/GUIDE.md`,
 * "Start from the question" and the per-family tables); keep them in step.
 */

/** How the gallery shows each chart: the page theme, or light beside dark. */
export type GalleryView = 'light' | 'dark' | 'both';

export const GALLERY_VIEWS: readonly { value: GalleryView; label: string }[] = [
  { value: 'both', label: 'Light and dark' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function galleryView(raw: string | null): GalleryView {
  return raw === 'light' || raw === 'dark' ? raw : 'both';
}

export interface GalleryComponent {
  readonly name: string;
  /** One line: the question it answers (GUIDE.md). */
  readonly use: string;
}

export interface GalleryFamily {
  readonly id: string;
  readonly title: string;
  /** The series PR that added it. */
  readonly release: string;
  /** The engine parts it loads (GUIDE.md "Pay only for what you draw"). */
  readonly parts: string;
  readonly components: readonly GalleryComponent[];
  readonly load: () => Promise<{ default: Component<{ view: GalleryView }> }>;
}

export const GALLERY_FAMILIES: readonly GalleryFamily[] = [
  {
    id: 'kit',
    title: 'Dashboard kit',
    release: 'VIZ-1',
    parts: 'cartesian; the rest are markup',
    components: [
      { name: 'TrendChart', use: 'How one figure moved over time, with last period as a ghost.' },
      {
        name: 'ComparisonBars',
        use: 'This period against the last, bucket by bucket (the hour chart).',
      },
      { name: 'BarList', use: 'A ranking: which items, which staff, which outlets.' },
      { name: 'StackedBar', use: 'The parts of one total on one line, in markup.' },
      { name: 'Heatmap', use: 'When in the week or day: weekday × hour, in markup.' },
      { name: 'Sparkline', use: 'The shape of a trend inside a Kpi tile.' },
      { name: 'DeltaText', use: 'The change against a comparison, in words with a direction.' },
    ],
    load: () => import('./FamilyKit.svelte'),
  },
  {
    id: 'cartesian',
    title: 'Cartesian',
    release: 'VIZ-2',
    parts: 'cartesian (+ markers, zoom, breaks when used); scatter',
    components: [
      { name: 'LineChart', use: 'A few figures over time (sales per outlet), at most 4 lines.' },
      { name: 'AreaChart', use: 'What a total is made of over time; percent for the mix.' },
      { name: 'BarChart', use: 'A few series per category; diverging for above or below zero.' },
      { name: 'ComboChart', use: 'Bars read against a line in the same unit (the 7-day average).' },
      {
        name: 'ScatterChart',
        use: 'Whether two figures move together; size makes it a bubble chart.',
      },
      {
        name: 'WaterfallChart',
        use: 'How one figure becomes another, step by step (gross → net).',
      },
      { name: 'RangeChart', use: 'How wide the spread is per period, with the median.' },
    ],
    load: () => import('./FamilyCartesian.svelte'),
  },
  {
    id: 'parts',
    title: 'Part of a whole',
    release: 'VIZ-3',
    parts: 'radial; custom (waffle, treemap); hierarchy (sunburst)',
    components: [
      { name: 'DonutChart', use: 'Parts of one total, at most 6, with the total in the centre.' },
      { name: 'PieChart', use: 'The same, when there is no total worth showing.' },
      { name: 'WaffleChart', use: 'A share people can count (38 of 100), pending hatched.' },
      { name: 'MiniDonut', use: "A figure's parts inside a Kpi tile (56 px, markup)." },
      { name: 'TreemapChart', use: 'Many parts (8 to 40) of one total; tap a group to drill in.' },
      { name: 'SunburstChart', use: 'Which group, and what inside it, at a glance.' },
      { name: 'FunnelChart', use: 'Steps that narrow (views → paid), with the conversion.' },
    ],
    load: () => import('./FamilyParts.svelte'),
  },
  {
    id: 'radial',
    title: 'Radial and KPI',
    release: 'VIZ-3',
    parts: 'radial; cartesian + scatter (bullet)',
    components: [
      { name: 'GaugeChart', use: 'One KPI against its target, with bands in words.' },
      { name: 'ProgressRing', use: 'How far along one figure is; kpi size for a Kpi tile.' },
      { name: 'BulletChart', use: 'Many figures, each against its target, on one axis.' },
      { name: 'RadialBar', use: 'At most 6 items against their own targets, as rings.' },
      { name: 'RadarChart', use: 'A profile across 3 to 8 measures, 1 to 3 profiles.' },
      { name: 'RoseChart', use: 'A figure around a cycle (orders by hour of day).' },
    ],
    load: () => import('./FamilyRadial.svelte'),
  },
  {
    id: 'flow',
    title: 'Flows, relations and hierarchies',
    release: 'VIZ-4',
    parts: 'flow; hierarchy (tree)',
    components: [
      { name: 'SankeyChart', use: 'Where it went: sales channel → payment mode, HQ → outlets.' },
      { name: 'TreeChart', use: 'What sits under what: menu → section → category → item.' },
      { name: 'StreamChart', use: 'How a mix of 5 to 8 series shifts over many periods.' },
      {
        name: 'NetworkGraph',
        use: 'What goes with what (ordered together), when a ranked list won’t do.',
      },
      { name: 'ChordChart', use: 'Rarely: two-way exchange between a few places.' },
    ],
    load: () => import('./FamilyFlow.svelte'),
  },
  {
    id: 'time',
    title: 'Time grids',
    release: 'VIZ-5',
    parts: 'custom; time + cartesian (timeline)',
    components: [
      { name: 'MatrixHeatmap', use: 'A figure per row × column: size × colour sell-through.' },
      {
        name: 'CalendarHeatmap',
        use: 'Which days were strong or quiet, in the outlet’s own days.',
      },
      { name: 'GanttChart', use: 'Who or what is busy when: shifts, chairs, alterations.' },
      { name: 'TimelineChart', use: 'Who leads, and when that changed, period by period.' },
    ],
    load: () => import('./FamilyTime.svelte'),
  },
  {
    id: 'stats',
    title: 'Multivariate, stats and sparks',
    release: 'VIZ-5',
    parts: 'multi; scatter; stats; sparks are markup',
    components: [
      { name: 'ParallelChart', use: 'The shape of many items across 3 to 7 measures.' },
      { name: 'ScatterMatrix', use: 'Which two measures move together, pair by pair.' },
      { name: 'BoxPlot', use: 'Spread, not just the average: bill size per outlet.' },
      { name: 'Candlestick', use: 'Open, high, low, close per period: a raw material’s price.' },
      { name: 'PictorialBar', use: 'Small counts people count: staff on the floor vs needed.' },
      { name: 'SparkArea', use: 'The shape of a trend in a Kpi tile, gaps kept.' },
      { name: 'SparkBar', use: 'Micro bars in a Kpi tile, today so far hatched.' },
      { name: 'WinLoss', use: 'Above or below a mark, period by period, in a Kpi tile.' },
    ],
    load: () => import('./FamilyStats.svelte'),
  },
  {
    id: 'geo',
    title: 'Maps',
    release: 'VIZ-6',
    parts: 'geo (+ the GeoJSON asset, fetched)',
    components: [
      { name: 'ChoroplethMap', use: 'A figure per state, district or country (Survey of India).' },
      { name: 'PointMap', use: 'How much, where: outlets or customers by city, clustered.' },
      { name: 'FlowMap', use: 'What moved from where to where: DC → stores, HQ → outlets.' },
    ],
    load: () => import('./FamilyGeo.svelte'),
  },
];

const USE = new Map(GALLERY_FAMILIES.flatMap((f) => f.components.map((c) => [c.name, c.use])));

/** The GUIDE's "when to use" line for a component. */
export function useLine(name: string): string {
  return USE.get(name) ?? '';
}

export const GALLERY_COMPONENT_COUNT = GALLERY_FAMILIES.reduce(
  (n, f) => n + f.components.length,
  0,
);
