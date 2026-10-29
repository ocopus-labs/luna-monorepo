<script lang="ts" module>
  import type { FunnelStep as FunnelStepOf } from './options/funnel';

  export type FunnelStep = FunnelStepOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import { leftOutNote } from './legend';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import type { ChartAccent } from './engine/theme-kit';
  import { FUNNEL_GAP, FUNNEL_ROW, funnelOption, funnelRows } from './options/funnel';

  /**
   * Ordered steps that narrow (VIZ-3): menu views → added to cart →
   * checkout → paid; bookings → arrived → billed. The shape in one tone
   * fading step by step, and beside every step, on its own row, its name
   * (wrapped, never cut), its figure and how much of the step before it
   * kept ("62% of the step before"). The table adds the share of the first
   * step. Steps keep the caller's order; a step of zero is still drawn as a
   * sliver. Steps without a figure are left out and said so. Tap a step for
   * its card; ←/→ read each step. Draws with the `radial` part.
   */
  interface Props {
    label: string;
    description?: string;
    steps: readonly FunnelStep[];
    tone?: ChartAccent;
    /** Column name of the figure ("Guests"). */
    valueLabel?: string;
    /** Row header of the table (default "Step"). */
    stepLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    steps,
    tone = 1,
    valueLabel,
    stepLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.radial];
  const funnel = $derived(funnelRows(steps));
  const rows = $derived(funnel.rows);
  const boxHeight = $derived(rows.length * FUNNEL_ROW + Math.max(0, rows.length - 1) * FUNNEL_GAP);
  const note = $derived(leftOutNote(funnel.leftOut));

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    const out = [r.label, r.display];
    if (r.fromPreviousText) out.push(m.ui_chart_of_previous({ pct: r.fromPreviousText }));
    return out.join(' · ');
  }

  function option(t: ChartTheme) {
    return funnelOption(t, { rows, tone, valueLabel });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-56"
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0 || rows.every((r) => r.value === 0)}
  count={rows.length}
  {readout}
  {note}
  class={className}
>
  {#snippet chart()}
    <div
      class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4"
      style:grid-template-rows="repeat({rows.length}, {FUNNEL_ROW}px)"
      style:row-gap="{FUNNEL_GAP}px"
    >
      {#each rows as r, i (r.id)}
        <div
          class="col-start-1 flex min-w-0 flex-col justify-center border-b border-dashed border-border/60 text-xs leading-4 last:border-b-0"
          style:grid-row={i + 1}
        >
          <span class="font-medium text-pretty break-words text-foreground">{r.label}</span>
          <span class="text-muted-foreground tabular-nums">
            <span class="font-medium text-foreground">{r.display}</span>
            {#if r.fromPreviousText}· {m.ui_chart_of_previous({ pct: r.fromPreviousText })}{/if}
          </span>
        </div>
      {/each}
      <div class="col-start-2" style:grid-row="1 / span {rows.length}" style:height="{boxHeight}px">
        <EChart {parts} {option} class="h-full w-full" />
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{stepLabel ?? m.ui_chart_step()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
          <th scope="col">{m.ui_chart_conversion()}</th>
          <th scope="col">{m.ui_chart_overall()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
          <tr>
            <th scope="row">{r.label}</th>
            <td>{r.display}</td>
            <td>{r.fromPreviousText ?? '—'}</td>
            <td>{r.ofFirstText}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
