<script lang="ts" module>
  export interface TrendDatum {
    /** Stable id ("2026-10-08"). */
    id: string;
    /** Axis label ("8 Oct", "14:00"). */
    label: string;
    /** Long label for the text equivalent ("Thu, 8 Oct"). */
    longLabel?: string;
    /** This period's value (a server figure); null = no data yet. */
    value: number | null;
    /** The comparison period's value: the ghost. */
    ghost?: number | null;
    /** Preformatted for the tooltip and the table. */
    display: { value: string; ghost?: string };
  }
</script>

<script lang="ts">
  import {
    EvilAreaChart,
    type ChartConfig,
  } from './evilcharts/charts/layerchart-area-chart/index.js';
  import { chartToneVar, type ChartTone } from './tones';
  import { cn } from '../utils';

  /**
   * A daily (or hourly) series as a line with a soft area and an optional
   * comparison ghost (analytics-brief §5.2), on the vendored EvilCharts SV
   * area chart. The ghost is the same tone, hatched with a dashed stroke,
   * never a second colour. `pendingTail` draws the last segment dashed: the
   * latest bucket (today) is still open. The tooltip states every value; a
   * visually hidden table carries them for assistive tech.
   */
  interface Props {
    /** Accessible name ("Net sales by day, last 14 days"). */
    label: string;
    data: readonly TrendDatum[];
    valueLabel: string;
    ghostLabel?: string | null;
    tone?: ChartTone;
    /** The last point is still accumulating. */
    pendingTail?: boolean;
    formatTick?: (value: number) => string;
    categoryLabel?: string;
    class?: string;
  }

  let {
    label,
    data,
    valueLabel,
    ghostLabel = null,
    tone = 1,
    pendingTail = false,
    formatTick,
    categoryLabel = 'Period',
    class: className,
  }: Props = $props();

  const colour = $derived(chartToneVar(tone));
  const hasGhost = $derived(!!ghostLabel && data.some((d) => d.ghost !== undefined));
  const tail = $derived(pendingTail && data.length > 1);

  const config = $derived<ChartConfig>({
    ...(hasGhost ? { ghost: { label: ghostLabel ?? '', colors: { light: [colour] } } } : {}),
    value: { label: valueLabel, colors: { light: [colour] } },
    ...(tail ? { pending: { label: `${valueLabel}, so far`, colors: { light: [colour] } } } : {}),
  });
  const rows = $derived(
    data.map((d, i) => {
      const last = i === data.length - 1;
      return {
        label: d.label,
        value: tail && last ? null : d.value,
        ...(tail ? { pending: i >= data.length - 2 ? d.value : null } : {}),
        ...(hasGhost ? { ghost: d.ghost ?? null } : {}),
        _d: d.display,
      };
    }),
  );
  const formatValue = (_v: unknown, key: string, row: Record<string, unknown>) => {
    const d = row._d as TrendDatum['display'] | undefined;
    return (key === 'ghost' ? d?.ghost : d?.value) ?? '';
  };
</script>

<figure class={cn('flex flex-col gap-2', className)} data-trend-chart>
  <div aria-hidden="true">
    <EvilAreaChart
      {config}
      data={rows}
      xDataKey="label"
      curveType="monotone"
      animationType="left-to-right"
      class="aspect-auto h-56 w-full"
      initialDimension={{ width: 640, height: 224 }}
    >
      <EvilAreaChart.Grid />
      <EvilAreaChart.XAxis dataKey="label" minTickGap={18} />
      <EvilAreaChart.YAxis
        tickFormatter={formatTick ? (v: unknown) => formatTick(Number(v)) : undefined}
      />
      <EvilAreaChart.Tooltip valueFormatter={formatValue} />
      {#if hasGhost}
        <EvilAreaChart.Area dataKey="ghost" variant="hatched" strokeVariant="dashed" />
      {/if}
      <EvilAreaChart.Area
        dataKey="value"
        variant="gradient"
        strokeVariant="solid"
        strokeWidth={1.5}
      />
      {#if tail}
        <EvilAreaChart.Area
          dataKey="pending"
          variant="dotted"
          strokeVariant="dashed"
          strokeWidth={1.5}
        />
      {/if}
    </EvilAreaChart>
  </div>
  {#if hasGhost}
    <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
      <li class="flex items-center gap-1.5">
        <span class="inline-block h-0.5 w-3 rounded-full bg-current" style:color={colour}></span>
        {valueLabel}
      </li>
      <li class="flex items-center gap-1.5">
        <span
          class="inline-block size-2.5 rounded-[3px] border border-dashed border-current hatch"
          style:color={colour}
        ></span>
        {ghostLabel}
      </li>
    </ul>
  {/if}
  <figcaption class="sr-only">
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel}</th>
          <th scope="col">{valueLabel}</th>
          {#if hasGhost}<th scope="col">{ghostLabel}</th>{/if}
        </tr>
      </thead>
      <tbody>
        {#each data as d, i (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            <td>{d.display.value}{tail && i === data.length - 1 ? ', so far' : ''}</td>
            {#if hasGhost}<td>{d.display.ghost ?? ''}</td>{/if}
          </tr>
        {/each}
      </tbody>
    </table>
  </figcaption>
</figure>
