<script lang="ts" module>
  import { chartParts } from './engine/chart-parts';
  import type { BarDatum as BarDatumOf, BarSeries as BarSeriesOf } from './options/bar';

  export type BarDatum = BarDatumOf;
  export type BarSeries = BarSeriesOf;

  const PARTS = [chartParts.cartesian];
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import EChart from './engine/EChart.svelte';
  import type { ChartTheme } from './engine/theme';
  import { barOption } from './options/bar';
  import { chartToneVar } from './tones';

  /**
   * A category bar chart (finance-brief D13: the monthly trend), drawn by
   * ECharts in the EvilCharts style (see NOTICE.md). Colours are `chart-*` /
   * status tokens, pending series are hatched in their own tone, bars grow
   * in unless the OS asks for reduced motion. The chart is a picture of the
   * table under it: a visually hidden table carries every value for
   * assistive tech, and no value is computed here.
   */
  interface Props {
    /** Accessible name ("Spend by month, last 90 days"). */
    label: string;
    data: readonly BarDatum[];
    series: readonly BarSeries[];
    /** Stack the series in one bar per category (pending on top of settled). */
    stacked?: boolean;
    /** Value-axis tick label ("₹1.2L"). */
    formatTick?: (value: number) => string;
    class?: string;
  }

  let { label, data, series, stacked = false, formatTick, class: className }: Props = $props();

  function option(t: ChartTheme) {
    return barOption(t, { data, series, stacked, formatTick });
  }
</script>

<figure class={cn('flex flex-col gap-2', className)}>
  <div aria-hidden="true">
    <EChart parts={PARTS} {option} class="h-56 w-full" />
  </div>
  {#if series.length > 1}
    <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
      {#each series as s (s.key)}
        <li class="flex items-center gap-1.5">
          <span
            class={cn(
              'inline-block size-2.5 rounded-[3px]',
              s.pending ? 'border border-current hatch' : 'bg-current',
            )}
            style:color={chartToneVar(s.tone)}
          ></span>
          {s.label}
        </li>
      {/each}
    </ul>
  {/if}
  <figcaption class="sr-only">
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_period()}</th>
          {#each series as s (s.key)}<th scope="col"
              >{s.pending && !/pending/i.test(s.label)
                ? m.ui_chart_series_pending({ label: s.label })
                : s.label}</th
            >{/each}
        </tr>
      </thead>
      <tbody>
        {#each data as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            {#each series as s (s.key)}<td>{d.display[s.key] ?? ''}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </figcaption>
</figure>
