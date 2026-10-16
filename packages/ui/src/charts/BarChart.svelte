<script lang="ts" module>
  import type { ChartTone } from './tones';

  export interface BarSeries {
    /** Data key on each row. */
    key: string;
    label: string;
    tone: ChartTone;
    /** Pending data: drawn hatched (R16) and said "pending" in the text equivalent. */
    pending?: boolean;
  }

  export interface BarDatum {
    /** Stable row id ("2026-10"). */
    id: string;
    /** Axis label ("Oct"). */
    label: string;
    /** Long label for the text equivalent ("October 2026"). */
    longLabel?: string;
    /** Series values (server figures; never summed here). */
    values: Record<string, number>;
    /** Preformatted values for the text equivalent ("₹6,420.00"). */
    display: Record<string, string>;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { afterPaint } from './after-paint.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import {
    EvilBarChart,
    type ChartConfig,
  } from './evilcharts/charts/layerchart-bar-chart/index.js';
  import { chartToneVar } from './tones';

  /**
   * A category bar chart (finance-brief D13: the monthly trend) on the
   * vendored EvilCharts SV bar chart (LayerChart provider, see NOTICE.md).
   * Colours are `chart-*` / status tokens, pending series are hatched, bars
   * grow in unless the OS asks for reduced motion. The chart is a picture of
   * the table under it: a visually hidden table carries every value for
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

  const paint = afterPaint();

  const config = $derived<ChartConfig>(
    Object.fromEntries(
      series.map((s) => [s.key, { label: s.label, colors: { light: [chartToneVar(s.tone)] } }]),
    ),
  );
  const rows = $derived(
    data.map((d) => ({
      label: d.label,
      ...Object.fromEntries(series.map((s) => [s.key, d.values[s.key] ?? 0])),
    })),
  );
</script>

<figure class={cn('flex flex-col gap-2', className)}>
  <div aria-hidden="true">
    {#if paint.ready}
      <EvilBarChart
        {config}
        data={rows}
        stackType={stacked ? 'stacked' : 'default'}
        xDataKey="label"
        barRadius={4}
        animationType="left-to-right"
        class="aspect-auto h-56 w-full"
        initialDimension={{ width: 640, height: 224 }}
      >
        <EvilBarChart.Grid />
        <EvilBarChart.XAxis dataKey="label" />
        <EvilBarChart.YAxis
          tickFormatter={formatTick ? (v: unknown) => formatTick(Number(v)) : undefined}
        />
        {#each series as s (s.key)}
          <EvilBarChart.Bar dataKey={s.key} variant={s.pending ? 'hatched' : 'default'} />
        {/each}
      </EvilBarChart>
    {:else}
      <Skeleton class="h-56 w-full" />
    {/if}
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
          <th scope="col">Period</th>
          {#each series as s (s.key)}<th scope="col"
              >{s.label}{s.pending && !/pending/i.test(s.label) ? ', pending' : ''}</th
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
