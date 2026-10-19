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
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import EChart from './engine/EChart.svelte';
  import {
    categoryAxis,
    gridBase,
    motion,
    tooltipBase,
    tooltipHtml,
    valueAxis,
    type ChartTheme,
  } from './engine/theme';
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
    const rows = data.map((d) => ({
      label: d.label,
      title: d.longLabel ?? d.label,
      values: { ...d.values },
      display: { ...d.display },
    }));
    const list = series.map((s) => {
      const c = t.color(chartToneVar(s.tone));
      return { ...s, c, fill: s.pending ? t.hatch(c) : c };
    });
    return {
      ...motion(t, rows.length),
      textStyle: { fontFamily: t.font },
      grid: gridBase(),
      xAxis: categoryAxis(
        t,
        rows.map((d) => d.label),
      ),
      yAxis: valueAxis(t, formatTick),
      tooltip: {
        ...tooltipBase(t),
        axisPointer: { type: 'shadow', z: 0, shadowStyle: { color: t.alpha(t.muted, 0.12) } },
        formatter: (items: unknown) => {
          const i = (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
          const d = rows[i];
          if (!d) return '';
          return tooltipHtml(
            d.title,
            list.map((s) => ({
              label: s.label,
              value: d.display[s.key] ?? '',
              swatch: s.c,
              hatched: s.pending,
            })),
          );
        },
      },
      series: list.map((s) => ({
        type: 'bar',
        name: s.label,
        data: rows.map((d) => d.values[s.key] ?? 0),
        ...(stacked ? { stack: 'all' } : {}),
        barGap: '12%',
        barCategoryGap: '20%',
        // Stacked segments sit apart by a hairline of the page colour, as in EvilCharts.
        itemStyle: stacked
          ? { color: s.fill, borderRadius: 4, borderColor: t.background, borderWidth: 1.5 }
          : { color: s.fill, borderRadius: 4 },
        emphasis: { disabled: true },
      })),
    };
  }
</script>

<figure class={cn('flex flex-col gap-2', className)}>
  <div aria-hidden="true">
    <EChart {option} class="h-56 w-full" />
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
