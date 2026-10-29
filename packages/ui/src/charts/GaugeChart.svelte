<script lang="ts" module>
  import type { GaugeBand as GaugeBandOf } from './options/gauge';

  export type GaugeBand = GaugeBandOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import { toneFill, toneText, type ChartAccent } from './engine/theme-kit';
  import { bandOf, gaugeOption, progressOf, ratioText, sortedBands } from './options/gauge';

  /**
   * One figure against a target (VIZ-3): today's sales against the day's
   * target, covers against capacity, food cost against its ceiling. A 240°
   * track with the figure as a thick arc and the target as a tick across
   * it; optional `bands` (thresholds, e.g. behind / close / on track) as a
   * thin outer ring in status tones, each named in the legend. The figure,
   * the share of the target and the band's words are text in the middle, so
   * colour is never the only signal. Past the target the arc is full and the
   * share says how far ("112% of target"). Never for a change over time
   * (use `TrendChart`) or to compare outlets (`BulletChart`). Draws with the
   * `radial` part.
   */
  interface Props {
    label: string;
    description?: string;
    value: number;
    /** The end of the track (often the target, or capacity). */
    max: number;
    /** A target inside the track (drawn as a tick); default none. */
    target?: number;
    /** Preformatted figure ("₹36,400"). */
    display: string;
    /** Preformatted target ("₹50,000"); with `target`, or `max` as the target. */
    targetDisplay?: string;
    bands?: readonly GaugeBand[];
    /** Colour of the figure without bands (default lime). */
    tone?: ChartAccent;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    value,
    max,
    target,
    display,
    targetDisplay,
    bands,
    tone = 'primary',
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.radial];
  const goal = $derived(target ?? max);
  const progress = $derived(progressOf(value, goal));
  const sorted = $derived(sortedBands(bands));
  const band = $derived(bandOf(sorted, value));
  const shareText = $derived(m.ui_chart_of_target({ pct: ratioText(progress.ratio) }));
  const legend = $derived(
    sorted.map((b) => ({ key: `${b.to}`, label: b.label, colour: toneFill(b.tone) })),
  );
  const summary = $derived(
    [
      label,
      display,
      shareText,
      targetDisplay && m.ui_chart_target_value({ value: targetDisplay }),
      band?.label,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  function option(t: ChartTheme) {
    return gaugeOption(t, { value, max, target, bands: sorted, tone });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-56"
  {loading}
  {error}
  {emptyText}
  empty={!Number.isFinite(value) || !(max > 0)}
  {legend}
  class={className}
>
  {#snippet chart()}
    <div class="relative mx-auto aspect-[4/3] w-full max-w-72">
      <EChart {parts} {option} class="aspect-[4/3] w-full" />
      <div
        class="pointer-events-none absolute inset-x-[20%] top-[36%] flex flex-col items-center gap-0.5 text-center"
        data-gauge-centre
      >
        <span
          class={cn(
            'font-semibold tracking-[-0.02em] text-balance text-foreground tabular-nums',
            display.length > 9 ? 'text-lg leading-6' : 'text-[1.625rem] leading-8',
          )}>{display}</span
        >
        <span class="text-xs leading-4 text-muted-foreground tabular-nums">{shareText}</span>
        {#if targetDisplay}
          <span class="text-xs leading-4 text-muted-foreground tabular-nums"
            >{m.ui_chart_target_value({ value: targetDisplay })}</span
          >
        {/if}
        {#if band}
          <span
            class={cn('mt-1 inline-flex items-center gap-1.5 text-xs leading-4 font-medium')}
            style:color={toneText(band.tone)}
          >
            <span class="size-1.5 rounded-full bg-current"></span>{band.label}
          </span>
        {/if}
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <p>{summary}</p>
  {/snippet}
</ChartFrame>
