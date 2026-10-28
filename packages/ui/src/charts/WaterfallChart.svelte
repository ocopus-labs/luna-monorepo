<script lang="ts" module>
  import type {
    WaterfallOrientation as WaterfallOrientationOf,
    WaterfallStep as WaterfallStepOf,
    WaterfallTones as WaterfallTonesOf,
  } from './options/waterfall';

  export type WaterfallStep = WaterfallStepOf;
  export type WaterfallTones = WaterfallTonesOf;
  export type WaterfallOrientation = WaterfallOrientationOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill } from './engine/theme-kit';
  import { waterfallNeedsMarkers, waterfallOption } from './options/waterfall';
  import type { ChartMark } from './options/cartesian';
  import type { ValueScale } from './options/scale';

  /**
   * From one figure to another, step by step (VIZ-2): gross sales →
   * discounts → refunds → net sales; opening cash → cash sales → payouts →
   * closing. Steps float from the running figure; `total` steps stand on
   * zero in lime (the answer). Increases and decreases are told apart by
   * tone **and** said in words in the table and the read-out. Callers pass
   * the signed server figures and their preformatted strings; nothing is
   * summed across currencies.
   *
   * Readable at any scale (GUIDE.md, "Waterfall"): every bar carries its
   * value and is at least 4 px tall; when the totals dwarf the steps the
   * value axis is cut with a zigzag break so the steps set the scale; every
   * step is named (wrapped, never hidden), and with too many steps for the
   * width the chart turns horizontal (`orientation="auto"`). Draws with
   * `cartesian` + `breaks` (+ `markers` for marks).
   */
  interface Props {
    label: string;
    description?: string;
    steps: readonly WaterfallStep[];
    /** Column name of the step figure (default "Change"). */
    valueLabel?: string;
    /** Column name of the running figure (default "Running total"). */
    runningLabel?: string;
    tones?: WaterfallTones;
    /** `auto` (default): horizontal when the step names don't fit side by side. */
    orientation?: WaterfallOrientation;
    scale?: ValueScale;
    marks?: readonly ChartMark[];
    categoryLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    steps,
    valueLabel,
    runningLabel,
    tones = {},
    orientation = 'auto',
    scale,
    marks,
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-56',
    class: className,
  }: Props = $props();

  const change = $derived(valueLabel ?? m.ui_chart_change());
  const running = $derived(runningLabel ?? m.ui_chart_running_total());
  const hasRunning = $derived(steps.some((s) => !s.total && s.runningDisplay));
  // `breaks` always: whether the axis is cut depends on the data, which can
  // change after the parts load (parts are read once, at mount).
  const parts = $derived(
    partsFor(['cartesian'], { markers: waterfallNeedsMarkers({ marks }), breaks: true }),
  );
  const legend = $derived([
    { key: 'up', label: m.ui_chart_increase(), colour: toneFill(tones.increase ?? 3) },
    {
      key: 'down',
      label: m.ui_chart_decrease(),
      colour: toneFill(tones.decrease ?? 'destructive'),
    },
    ...(steps.some((s) => s.total)
      ? [{ key: 'total', label: m.ui_chart_total(), colour: toneFill(tones.total ?? 'primary') }]
      : []),
    ...(steps.some((s) => s.pending)
      ? [
          {
            key: 'pending',
            label: m.ui_chart_pending(),
            colour: 'var(--muted-foreground)',
            mark: 'hatched' as const,
          },
        ]
      : []),
  ]);

  const kindOf = (s: WaterfallStep) =>
    s.total ? m.ui_chart_total() : s.value < 0 ? m.ui_chart_decrease() : m.ui_chart_increase();
  const name = (s: WaterfallStep) => {
    const n = s.longLabel ?? s.label;
    return s.pending ? m.ui_chart_series_pending({ label: n }) : n;
  };

  function readout(i: number): string {
    const s = steps[i];
    if (!s) return '';
    const out = [name(s), `${kindOf(s)} ${s.display}`];
    if (!s.total && s.runningDisplay) out.push(`${running} ${s.runningDisplay}`);
    return out.join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return waterfallOption(t, {
      steps,
      valueLabel: change,
      runningLabel: running,
      tones,
      scale,
      marks,
      orientation,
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
  empty={steps.length === 0}
  count={steps.length}
  {readout}
  {legend}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel ?? m.ui_chart_step()}</th>
          <th scope="col">{change}</th>
          {#if hasRunning}<th scope="col">{running}</th>{/if}
        </tr>
      </thead>
      <tbody>
        {#each steps as s (s.id)}
          <tr>
            <th scope="row">{name(s)}</th>
            <td>{kindOf(s)}: {s.display}</td>
            {#if hasRunning}<td>{s.total ? s.display : (s.runningDisplay ?? '')}</td>{/if}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
