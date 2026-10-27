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
  import { chartToneVar, type ChartTone } from './tones';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';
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

  /**
   * A daily (or hourly) series as a line with a soft area and an optional
   * comparison ghost (analytics-brief §5.2), drawn by ECharts in the
   * EvilCharts style. The ghost is the same tone, hatched with a dashed
   * stroke, never a second colour. `pendingTail` draws the last segment
   * dashed over a dotted fill: the latest bucket (today) is still open. The
   * tooltip states every value; a visually hidden table carries them for
   * assistive tech.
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
    categoryLabel,
    class: className,
  }: Props = $props();

  const colour = $derived(chartToneVar(tone));
  const hasGhost = $derived(!!ghostLabel && data.some((d) => d.ghost !== undefined));
  const tail = $derived(pendingTail && data.length > 1);

  function option(t: ChartTheme) {
    const c = t.color(colour);
    const rows = data.map((d) => ({
      label: d.label,
      title: d.longLabel ?? d.label,
      value: d.value,
      ghost: d.ghost ?? null,
      display: { ...d.display },
    }));
    const last = rows.length - 1;
    const open = tail;
    const ghost = hasGhost;
    const line = {
      type: 'line',
      smooth: 0.3,
      smoothMonotone: 'x',
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 7,
      connectNulls: false,
      itemStyle: { color: c, borderColor: t.background, borderWidth: 2 },
      emphasis: { disabled: true },
    };
    const fade = {
      type: 'linear',
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: t.alpha(c, 0.1) },
        { offset: 1, color: t.alpha(c, 0) },
      ],
    };
    return {
      ...motion(t, 1),
      textStyle: { fontFamily: t.font },
      grid: gridBase(),
      xAxis: {
        ...categoryAxis(
          t,
          rows.map((d) => d.label),
        ),
        boundaryGap: false,
        axisPointer: { type: 'line', lineStyle: { color: t.border, width: 1 } },
      },
      yAxis: valueAxis(t, formatTick),
      tooltip: {
        ...tooltipBase(t),
        formatter: (items: unknown) => {
          const i = (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
          const d = rows[i];
          if (!d) return '';
          const out = [
            {
              label: valueLabel,
              value:
                open && i === last
                  ? m.ui_chart_so_far({ value: d.display.value })
                  : d.display.value,
              swatch: c,
            },
          ];
          if (ghost && d.display.ghost)
            out.push({
              label: ghostLabel ?? '',
              value: d.display.ghost,
              swatch: c,
              hatched: true,
              dashed: true,
            } as (typeof out)[number]);
          return tooltipHtml(d.title, out);
        },
      },
      series: [
        ...(ghost
          ? [
              {
                ...line,
                name: ghostLabel ?? '',
                data: rows.map((d) => d.ghost),
                lineStyle: { color: c, width: 1.25, type: [4, 4], opacity: 0.7 },
                areaStyle: {
                  color: t.hatch(c, {
                    base: 0.04,
                    stripe: 0.2,
                    period: 20,
                    width: 10,
                    angle: Math.PI / 9,
                  }),
                },
                z: 1,
              },
            ]
          : []),
        {
          ...line,
          name: valueLabel,
          data: rows.map((d, i) => (open && i === last ? null : d.value)),
          lineStyle: { color: c, width: 1.75 },
          areaStyle: { color: fade },
          z: 3,
        },
        ...(open
          ? [
              {
                ...line,
                name: m.ui_chart_so_far({ value: valueLabel }),
                data: rows.map((d, i) => (i >= last - 1 ? d.value : null)),
                lineStyle: { color: c, width: 1.75, type: [4, 3] },
                areaStyle: { color: t.dots(c) },
                z: 2,
              },
            ]
          : []),
      ],
    };
  }

  // Keyboard read-out (the tooltip for keyboard users): the chart is one tab
  // stop; ←/→ (Home/End) step through the points and the value is shown
  // under the chart and announced.
  let focused = $state(false);
  let at = $state<number | null>(null);
  const point = $derived(at === null ? null : (data[at] ?? null));
  const readout = $derived.by(() => {
    if (!point) return '';
    const open = tail && at === data.length - 1;
    const value = open ? m.ui_chart_so_far({ value: point.display.value }) : point.display.value;
    const parts = [`${point.longLabel ?? point.label}`, `${valueLabel} ${value}`];
    if (hasGhost && point.display.ghost) parts.push(`${ghostLabel} ${point.display.ghost}`);
    return parts.join(' · ');
  });
  function onKeydown(e: KeyboardEvent) {
    if (data.length === 0) return;
    const last = data.length - 1;
    const i = at ?? last;
    const next =
      e.key === 'ArrowRight'
        ? Math.min(last, at === null ? last : i + 1)
        : e.key === 'ArrowLeft'
          ? Math.max(0, at === null ? last : i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    at = next;
  }
</script>

<figure class={cn('flex flex-col gap-2', className)} data-trend-chart>
  <!-- Keyboard read-out: a focusable group handling arrow keys (the chart itself is aria-hidden). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    role="group"
    tabindex={data.length ? 0 : -1}
    aria-label="{label}. Use the arrow keys to read each value."
    class="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    onkeydown={onKeydown}
    onfocus={() => (focused = true)}
    onblur={() => {
      focused = false;
      at = null;
    }}
  >
    <div aria-hidden="true">
      <EChart {option} class="h-56 w-full" />
    </div>
  </div>
  <!-- Always mounted, so the first value is announced; hidden until focused. -->
  <p
    class={cn('min-h-5 text-xs text-foreground tabular-nums', !focused && 'sr-only')}
    aria-live="polite"
    data-chart-readout
  >
    {focused ? readout || 'Use ← and → to read each value' : ''}
  </p>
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
          <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
          <th scope="col">{valueLabel}</th>
          {#if hasGhost}<th scope="col">{ghostLabel}</th>{/if}
        </tr>
      </thead>
      <tbody>
        {#each data as d, i (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            <td
              >{tail && i === data.length - 1
                ? m.ui_chart_so_far({ value: d.display.value })
                : d.display.value}</td
            >
            {#if hasGhost}<td>{d.display.ghost ?? ''}</td>{/if}
          </tr>
        {/each}
      </tbody>
    </table>
  </figcaption>
</figure>
