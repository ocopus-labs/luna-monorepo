<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { ChartSeries, SeriesDatum } from './options/cartesian';

  /**
   * The text equivalent of a category chart: a row per category, a column
   * per series, the caller's preformatted values. Pending series and
   * forecast rows are said in words.
   */
  interface Props {
    label: string;
    data: readonly SeriesDatum[];
    series: readonly ChartSeries[];
    categoryLabel?: string;
  }

  let { label, data, series, categoryLabel }: Props = $props();

  const heading = (s: ChartSeries) =>
    s.pending && !/pending/i.test(s.label)
      ? m.ui_chart_series_pending({ label: s.label })
      : s.label;
  const rowLabel = (d: SeriesDatum) => {
    const name = d.longLabel ?? d.label;
    return d.forecast ? m.ui_chart_forecast({ label: name }) : name;
  };
</script>

<table>
  <caption>{label}</caption>
  <thead>
    <tr>
      <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
      {#each series as s (s.key)}<th scope="col">{heading(s)}</th>{/each}
    </tr>
  </thead>
  <tbody>
    {#each data as d (d.id)}
      <tr>
        <th scope="row">{rowLabel(d)}</th>
        {#each series as s (s.key)}<td>{d.display[s.key] ?? ''}</td>{/each}
      </tr>
    {/each}
  </tbody>
</table>
