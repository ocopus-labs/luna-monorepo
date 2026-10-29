<script lang="ts" module>
  import type {
    TimelineFrame as TimelineFrameOf,
    TimelineItem as TimelineItemOf,
  } from './options/timeline';

  export type TimelineFrame = TimelineFrameOf;
  export type TimelineItem = TimelineItemOf;
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import { frameTop, MAX_BARS, PLAY_MS, timelineLeftOut, timelineOption } from './options/timeline';

  /**
   * A ranking that changes over time, one period at a time (VIZ-5): the
   * top dishes month by month, the best-selling styles week by week through
   * the season, outlets by sales across the festive weeks. Use it when
   * **who leads, and when that changed** is the question; for one figure
   * over time use `TrendChart`, for a mix over time `StreamChart`.
   *
   * Each period shows its top `max` bars on one shared axis (a bar that
   * grows really grew); `highlight` items are lime, named in the legend.
   * Step with the buttons above the chart (real buttons, the keyboard's
   * way), or tap the timeline; Play steps on its own every 1.6 s and is not
   * offered under reduced motion. The table has every item of every period;
   * ←/→ read the bars of the period shown. Draws with `time` + `cartesian`.
   */
  interface Props {
    label: string;
    description?: string;
    frames: readonly TimelineFrame[];
    /** The period shown first (default the last). */
    start?: number;
    max?: number;
    tone?: ChartAccent;
    highlight?: readonly string[];
    highlightLabel?: string;
    valueLabel?: string;
    itemLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    frames,
    start,
    max = MAX_BARS,
    tone = 3,
    highlight = [],
    highlightLabel,
    valueLabel,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-80',
    class: className,
  }: Props = $props();

  const parts = [chartParts.time, chartParts.cartesian];
  let index = $state(untrack(() => start ?? Math.max(0, frames.length - 1)));
  const at = $derived(Math.min(Math.max(0, index), Math.max(0, frames.length - 1)));
  const frame = $derived(frames[at]);
  const bars = $derived(frameTop(frame, max));
  const valueWord = $derived(valueLabel ?? m.ui_chart_value());
  const frameName = (i: number) => frames[i]?.longLabel ?? frames[i]?.label ?? '';
  const motionOk = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let timer: ReturnType<typeof setInterval> | null = null;
  let playing = $state(false);

  const left = $derived(timelineLeftOut(frames));
  const longest = $derived(Math.max(0, ...frames.map((f) => f.items.length)));
  const note = $derived(
    [
      leftOutNote(left.map((label) => ({ label }))),
      longest > max ? m.ui_chart_top_of({ count: String(max) }) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  );
  const legend = $derived<ChartLegendItem[]>(
    highlight.length && highlightLabel
      ? [
          { key: 'all', label: itemLabel ?? m.ui_chart_item(), colour: toneFill(tone) },
          { key: 'hl', label: highlightLabel, colour: 'var(--primary)' },
        ]
      : [],
  );

  function go(i: number) {
    index = Math.min(Math.max(0, i), frames.length - 1);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    playing = false;
  }

  function play() {
    if (playing) return stop();
    if (at >= frames.length - 1) go(0);
    playing = true;
    timer = setInterval(() => {
      if (index >= frames.length - 1) stop();
      else go(index + 1);
    }, PLAY_MS);
  }

  onDestroy(stop);

  const events = {
    timelinechanged: (p: unknown) => {
      stop();
      go((p as { currentIndex?: number }).currentIndex ?? 0);
    },
  };

  function readout(i: number): string {
    const b = bars[i];
    return b ? `${frameName(at)} · ${i + 1}. ${b.label} · ${b.display}` : '';
  }

  function option(t: ChartTheme, size: ChartSize) {
    return timelineOption(t, {
      frames,
      index: at,
      max,
      tone,
      highlight,
      valueLabel: valueWord,
      width: size.width,
    });
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={frames.length === 0 || frames.every((f) => frameTop(f, max).length === 0)}
  count={bars.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet toolbar()}
    <div class="flex min-h-10 items-center gap-1 text-sm" data-timeline-controls>
      <Button
        variant="ghost"
        size="sm"
        class="-ml-2"
        disabled={at <= 0}
        onclick={() => {
          stop();
          go(at - 1);
        }}
      >
        <Icon name="chevron-left" size={16} />{m.ui_chart_previous()}
      </Button>
      {#if motionOk && frames.length > 2}
        <Button variant="ghost" size="sm" onclick={play} aria-pressed={playing}>
          <Icon name={playing ? 'hold' : 'start'} size={16} />{playing
            ? m.ui_chart_pause()
            : m.ui_chart_play()}
        </Button>
      {/if}
      <Button
        variant="ghost"
        size="sm"
        disabled={at >= frames.length - 1}
        onclick={() => {
          stop();
          go(at + 1);
        }}
      >
        {m.ui_chart_next()}<Icon name="chevron-right" size={16} />
      </Button>
      <span class="ml-2 font-medium" aria-live="polite">{frameName(at)}</span>
    </div>
  {/snippet}
  {#snippet chart()}<EChart {parts} {option} {events} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_period()}</th>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{valueWord}</th>
        </tr>
      </thead>
      <tbody>
        {#each frames as f, fi (f.id)}
          {#each frameTop(f, Number.POSITIVE_INFINITY) as it (it.id)}
            <tr>
              <td>{frameName(fi)}</td>
              <th scope="row">{it.label}</th>
              <td>{it.display}</td>
            </tr>
          {/each}
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
