<script lang="ts" module>
  import type { PartDatum } from './options/parts';
  import type { ValueScale } from './options/scale';
  import type { ChartError } from './ChartFrame.svelte';

  /** The props `PieChart`, `DonutChart` and `WaffleChart` share. */
  export interface PartChartProps {
    /** Accessible name ("Payment mix, today"). */
    label: string;
    description?: string;
    data: readonly PartDatum[];
    /** Most slices drawn, "Other" included (default 6, at most 8). */
    max?: number;
    /** Slices under this share go into "Other" (default 0.03 = 3 %). */
    minShare?: number;
    /** How the chart formats the figures it adds up ("Other", the total). */
    scale?: ValueScale;
    /** Row header of the table ("Payment mode"). */
    itemLabel?: string;
    /** Column name of the figure ("Collected"). */
    valueLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import ChartFrame from './ChartFrame.svelte';
  import { leftOutNote } from './legend';
  import PartLegend from './PartLegend.svelte';
  import PartsTable from './PartsTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import { groupParts } from './options/parts';
  import { pieOption } from './options/pie';
  import { waffleOption } from './options/waffle';

  /**
   * The shared body of `PieChart`, `DonutChart` and `WaffleChart` (not
   * exported): groups the parts, draws the shape and the legend beside it
   * (under it in a narrow box), the centre total for a donut, and the text
   * equivalent.
   */
  interface Props extends PartChartProps {
    variant: 'pie' | 'donut' | 'waffle';
    /** Waffle: the line under the legend ("Each square is 1% of ₹4.2L"). */
    unitText?: string;
    /** Donut centre: the caption over the total ("Collected"). */
    centerLabel?: string;
    /** Donut centre figure; default the parts' total in `scale`. */
    centerValue?: string;
  }

  let {
    label,
    description,
    data,
    max,
    minShare,
    scale,
    itemLabel,
    valueLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
    variant,
    unitText,
    centerLabel,
    centerValue,
  }: Props = $props();

  const hole = $derived(variant === 'donut');
  const parts = $derived(variant === 'waffle' ? [chartParts.custom] : [chartParts.radial]);
  const groups = $derived(
    groupParts(data, {
      max: Math.min(8, max ?? 6),
      minShare,
      scale,
      otherLabel: m.ui_chart_other(),
    }),
  );
  const centre = $derived(centerValue ?? groups.totalDisplay);
  const inOther = $derived(
    new Set(groups.slices.flatMap((s) => (s.members ?? []).map((d) => d.id))),
  );
  const note = $derived(leftOutNote(groups.leftOut));

  function readout(i: number): string {
    const s = groups.slices[i];
    if (!s) return '';
    const out = [s.label, s.display, s.shareText];
    if (s.members) out.push(m.ui_chart_item_count({ count: s.members.length }));
    return out.join(' · ');
  }

  function option(t: ChartTheme) {
    if (variant === 'waffle') return waffleOption(t, { slices: groups.slices, valueLabel });
    return pieOption(t, { slices: groups.slices, hole, valueLabel });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-52"
  {loading}
  {error}
  {emptyText}
  empty={groups.total <= 0}
  count={groups.slices.length}
  {readout}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="@container">
      <div class="flex flex-col items-center gap-5 @md:flex-row @md:gap-8">
        <div class="relative aspect-square w-full max-w-52 shrink-0 @md:w-52">
          <EChart {parts} {option} class="aspect-square w-full" />
          {#if hole}
            <div
              class="pointer-events-none absolute inset-[22%] flex flex-col items-center justify-center text-center"
              data-donut-centre
            >
              {#if centerLabel}
                <span class="text-xs leading-4 text-balance text-muted-foreground"
                  >{centerLabel}</span
                >
              {/if}
              <span
                class={cn(
                  'font-semibold tracking-[-0.02em] text-balance text-foreground tabular-nums',
                  centre.length > 8 ? 'text-base leading-6' : 'text-xl leading-7',
                )}>{centre}</span
              >
            </div>
          {/if}
        </div>
        <div class="flex w-full max-w-xs flex-col gap-3 @md:flex-1">
          <PartLegend slices={groups.slices} />
          {#if variant === 'waffle'}
            <p class="text-xs text-muted-foreground">
              {unitText ?? m.ui_chart_waffle_unit({ total: groups.totalDisplay })}
            </p>
          {/if}
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <PartsTable
      {label}
      items={groups.items}
      {inOther}
      totalDisplay={groups.totalDisplay}
      {itemLabel}
      {valueLabel}
    />
  {/snippet}
</ChartFrame>
