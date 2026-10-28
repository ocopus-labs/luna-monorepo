<script lang="ts" module>
  import { chartParts } from './engine/chart-parts';
  import type { TrendDatum as TrendDatumOf } from './options/trend';

  export type TrendDatum = TrendDatumOf;

  const PARTS = [chartParts.cartesian];
</script>

<script lang="ts">
  import { chartToneVar, type ChartTone } from './tones';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';
  import EChart from './engine/EChart.svelte';
  import type { ChartTheme } from './engine/theme';
  import { trendHasGhost, trendHasTail, trendOption } from './options/trend';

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
  const hasGhost = $derived(trendHasGhost({ data, ghostLabel }));
  const tail = $derived(trendHasTail({ data, pendingTail }));

  function option(t: ChartTheme) {
    return trendOption(t, { data, valueLabel, ghostLabel, tone, pendingTail, formatTick });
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
      <EChart parts={PARTS} {option} class="h-56 w-full" />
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
