/**
 * The chart parts (charts-plan §3): each loader is a dynamic `import()` of one
 * family under `./parts`, so Vite splits every family into its own chunk,
 * shared by every component of that family. `EChart` awaits the loaders it is
 * given and calls their `register()` before `init`, so a page pays only for
 * the series it draws. The core (`./runtime`: canvas renderer, grid, tooltip,
 * axis pointer, aria) is always loaded.
 *
 * A component asks for exactly what its option uses, e.g. a bar chart with a
 * target line `[chartParts.cartesian, chartParts.markers]`. Registering a part
 * twice is free. Nothing here imports ECharts, so this module stays out of
 * every chart chunk.
 */

/** A lazily loaded chart part: resolves to a module with `register()`. */
export type PartLoader = () => Promise<{ register: () => void }>;

export const chartParts = {
  /** bar, line (the base of the cartesian family) */
  cartesian: () => import('./parts/cartesian'),
  /** scatter, effectScatter (bubbles, outlet points) */
  scatter: () => import('./parts/scatter'),
  /** boxplot, candlestick, pictorialBar */
  stats: () => import('./parts/stats'),
  /** engine heatmap + visualMap */
  heatmap: () => import('./parts/heatmap'),
  /** visualMap alone (choropleth, colour by value) */
  visualMap: () => import('./parts/visualMap'),
  /** custom series (waffle, Gantt) */
  custom: () => import('./parts/custom'),
  /** markLine, markPoint, markArea (targets, averages, annotations) */
  markers: () => import('./parts/markers'),
  /** the ECharts legend (plain + scroll) */
  legend: () => import('./parts/legend'),
  /** dataZoom (inside + slider) and brush */
  zoom: () => import('./parts/zoom'),
  /** axis breaks (a cut value axis: waterfall totals far above their steps) */
  breaks: () => import('./parts/breaks'),
  /** pie / donut / rose, gauge, funnel, radar, polar */
  radial: () => import('./parts/radial'),
  /** treemap, sunburst, tree */
  hierarchy: () => import('./parts/hierarchy'),
  /** sankey, graph, chord, themeRiver + singleAxis */
  sankey: () => import('./parts/sankey'),
  graph: () => import('./parts/graph'),
  chord: () => import('./parts/chord'),
  stream: () => import('./parts/stream'),
  /** calendar, matrix, timeline */
  time: () => import('./parts/time'),
  /** parallel coordinates */
  multi: () => import('./parts/multi'),
  /** geo, map, lines (GeoJSON fetched by the caller, never bundled) */
  geo: () => import('./parts/geo'),
} satisfies Record<string, PartLoader>;

export type ChartPartName = keyof typeof chartParts;

/**
 * Loads the core and the given parts in parallel, registers the parts, and
 * returns the core's `initChart`. Rejects when any chunk fails to load
 * (offline before it was cached, a deploy in between): `EChart` then shows
 * its failure state.
 */
export async function loadEngine(
  parts: readonly PartLoader[],
): Promise<(host: HTMLElement) => import('echarts/core').EChartsType> {
  const [runtime, modules] = await Promise.all([
    import('./runtime'),
    Promise.all(parts.map((load) => load())),
  ]);
  for (const part of modules) part.register();
  return runtime.initChart;
}

/**
 * The loaders a catalog component asks for: its base family plus the
 * opt-in parts its props turn on (target lines need `markers`, `zoom` needs
 * `zoom`, a cut axis `breaks`). A chart without those pays nothing for them.
 */
export function partsFor(
  base: readonly ChartPartName[],
  extra: { markers?: boolean; zoom?: boolean; breaks?: boolean } = {},
): PartLoader[] {
  const names: ChartPartName[] = [...base];
  if (extra.markers) names.push('markers');
  if (extra.zoom) names.push('zoom');
  if (extra.breaks) names.push('breaks');
  return [...new Set(names)].map((n) => chartParts[n]);
}
