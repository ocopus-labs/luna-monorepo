<script lang="ts" module>
  import type {
    BoxGroup as BoxGroupOf,
    BoxOrientation as BoxOrientationOf,
    BoxStats as BoxStatsOf,
  } from './options/boxplot';

  export type BoxGroup = BoxGroupOf;
  export type BoxOrientation = BoxOrientationOf;
  export type BoxStats = BoxStatsOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import { boxExtent, boxLines, boxOption, boxOutliers, boxRows } from './options/boxplot';
  import type { ValueScale } from './options/scale';

  /**
   * How spread out a figure is per group (VIZ-5): bill size per outlet or
   * per weekday, ticket time per kitchen station, basket size per channel.
   * Use it when the average hides the story (two outlets with the same
   * average bill, one steady and one swinging); for low-to-high per period
   * use `RangeChart`, for two figures per item `ScatterChart`.
   *
   * Pass raw `samples` (the five figures and the outliers are computed,
   * Tukey's 1.5 × the middle half) or the server's `stats`. Every group is
   * named on its axis; the boxes lie down when the names can't fit
   * (`orientation="auto"`). The legend says what the box, the line and the
   * dots mean; the table and the read-out give the five figures, the count
   * and the outliers in the caller's `scale` (one currency). Draws with
   * `stats` + `scatter`.
   */
  interface Props {
    label: string;
    description?: string;
    groups: readonly BoxGroup[];
    scale?: ValueScale;
    tone?: ChartAccent;
    orientation?: BoxOrientation;
    /** What a sample is, for the count ("Bills"). */
    countLabel?: string;
    /** Header of the groups' column in the table ("Outlet"). */
    groupLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    groups,
    scale,
    tone = 3,
    orientation = 'auto',
    countLabel,
    groupLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-64',
    class: className,
  }: Props = $props();

  const parts = [chartParts.stats, chartParts.scatter];
  const words = $derived({
    max: m.ui_chart_box_max(),
    q3: m.ui_chart_box_q3(),
    median: m.ui_chart_median(),
    q1: m.ui_chart_box_q1(),
    min: m.ui_chart_box_min(),
    count: countLabel ?? m.ui_chart_count(),
    outliers: m.ui_chart_outliers(),
  });
  const model = $derived(boxRows(groups));
  const outliers = $derived(
    model.rows.length ? boxOutliers(model.rows, boxExtent(model.rows)) : { dots: [], edges: [] },
  );
  const note = $derived(leftOutNote(model.leftOut.map((label) => ({ label }))));
  const legend = $derived<ChartLegendItem[]>([
    { key: 'box', label: m.ui_chart_box_middle(), colour: toneFill(tone) },
    { key: 'median', label: m.ui_chart_median(), colour: toneFill(tone), mark: 'line' },
    ...(outliers.dots.length
      ? [{ key: 'out', label: m.ui_chart_outliers(), colour: toneFill(tone), mark: 'dot' as const }]
      : []),
    ...(outliers.edges.length
      ? [{ key: 'past', label: m.ui_chart_outliers_past(), colour: toneFill(tone) }]
      : []),
  ]);

  function readout(i: number): string {
    const r = model.rows[i];
    if (!r) return '';
    const lines = boxLines(r.stats, words, scale).map((l) => `${l.label} ${l.value}`);
    return [r.group.longLabel ?? r.group.label, ...lines].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return boxOption(t, { rows: model.rows, words, scale, tone, orientation, width: size.width });
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={model.rows.length === 0}
  count={model.rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{groupLabel ?? m.ui_chart_group()}</th>
          {#each Object.values(words) as w (w)}<th scope="col">{w}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each model.rows as r (r.group.id)}
          {@const lines = boxLines(r.stats, words, scale)}
          <tr>
            <th scope="row">{r.group.longLabel ?? r.group.label}</th>
            {#each Object.values(words) as w (w)}
              <td>{lines.find((l) => l.label === w)?.value ?? '0'}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
