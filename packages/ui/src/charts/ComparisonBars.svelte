<script lang="ts" module>
  export interface ComparisonDatum {
    /** Stable id ("h-14"). */
    id: string;
    /** Axis label ("14:00"). */
    label: string;
    /** Long label for the text equivalent ("14:00 to 15:00"). */
    longLabel?: string;
    /** This period's value (a server figure). */
    value: number;
    /** The comparison period's value: the ghost. */
    ghost: number;
    /** Preformatted for the tooltip and the table ("34 orders", "₹1,250.00"). */
    display: { value: string; ghost: string };
    /** Still accumulating (the current hour): said "so far" in words. */
    pending?: boolean;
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
   * Category bars with a ghost bar beside each (analytics-brief §5.2,
   * Square sales trends): today vs the same weekday last week, per hour. The
   * ghost is the same tone, hatched (R16), never a second colour; grouped,
   * not stacked. The still-open hour is hatched with a solid edge. The tooltip states both values; a visually hidden table
   * carries every value, the current hour said "so far".
   */
  interface Props {
    /** Accessible name ("Orders by hour, today vs last Sat"). */
    label: string;
    data: readonly ComparisonDatum[];
    /** Series names ("Today", "Last Sat"). */
    valueLabel: string;
    ghostLabel: string;
    tone?: ChartTone;
    formatTick?: (value: number) => string;
    /** Row header of the text equivalent ("Hour"). */
    categoryLabel?: string;
    class?: string;
  }

  let {
    label,
    data,
    valueLabel,
    ghostLabel,
    tone = 1,
    formatTick,
    categoryLabel,
    class: className,
  }: Props = $props();

  const colour = $derived(chartToneVar(tone));

  function option(t: ChartTheme) {
    const c = t.color(colour);
    const ghostFill = t.hatch(c);
    const openFill = t.hatch(c, { base: 0.45, period: 4 });
    const rows = data.map((d) => ({ ...d, display: { ...d.display } }));
    const ghostName = ghostLabel;
    const valueName = valueLabel;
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
          return tooltipHtml(d.longLabel ?? d.label, [
            {
              label: valueName,
              value: d.pending ? m.ui_chart_so_far({ value: d.display.value }) : d.display.value,
              swatch: c,
            },
            { label: ghostName, value: d.display.ghost, swatch: c, hatched: true },
          ]);
        },
      },
      series: [
        {
          type: 'bar',
          name: ghostName,
          data: rows.map((d) => d.ghost),
          barGap: '12%',
          barCategoryGap: '20%',
          itemStyle: { color: ghostFill, borderRadius: 3 },
          emphasis: { disabled: true },
        },
        {
          type: 'bar',
          name: valueName,
          data: rows.map((d) =>
            d.pending
              ? { value: d.value, itemStyle: { color: openFill, borderColor: c, borderWidth: 1 } }
              : d.value,
          ),
          itemStyle: { color: c, borderRadius: 3 },
          emphasis: { disabled: true },
        },
      ],
    };
  }

  // Keyboard read-out (the tooltip for keyboard users): one tab stop; ←/→
  // (Home/End) step through the bars and both values are shown and announced.
  let focused = $state(false);
  let at = $state<number | null>(null);
  const bar = $derived(at === null ? null : (data[at] ?? null));
  const readout = $derived(
    bar
      ? `${bar.longLabel ?? bar.label} · ${valueLabel} ${bar.pending ? m.ui_chart_so_far({ value: bar.display.value }) : bar.display.value} · ${ghostLabel} ${bar.display.ghost}`
      : '',
  );
  function onKeydown(e: KeyboardEvent) {
    if (data.length === 0) return;
    const last = data.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? at === null
          ? 0
          : Math.min(last, at + 1)
        : e.key === 'ArrowLeft'
          ? at === null
            ? last
            : Math.max(0, at - 1)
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

<figure class={cn('flex flex-col gap-2', className)} data-comparison-bars>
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
  <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
    <li class="flex items-center gap-1.5">
      <span class="inline-block size-2.5 rounded-[3px] bg-current" style:color={colour}></span>
      {valueLabel}
    </li>
    <li class="flex items-center gap-1.5">
      <span
        class="inline-block size-2.5 rounded-[3px] border border-current hatch"
        style:color={colour}
      ></span>
      {ghostLabel}
    </li>
  </ul>
  <figcaption class="sr-only">
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
          <th scope="col">{valueLabel}</th>
          <th scope="col">{ghostLabel}</th>
        </tr>
      </thead>
      <tbody>
        {#each data as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            <td>{d.pending ? m.ui_chart_so_far({ value: d.display.value }) : d.display.value}</td>
            <td>{d.display.ghost}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </figcaption>
</figure>
