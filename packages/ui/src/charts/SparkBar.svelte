<script lang="ts">
  import { cn } from '../utils';
  import { sparkBars } from './options/spark';
  import { chartToneClass, type ChartTone } from './tones';

  /**
   * Micro bars beside a figure (VIZ-5, the `Kpi` slot): `Sparkline` with
   * the period that isn't over yet **hatched** (`pending`: today so far,
   * this week so far; archetypes §0.3) and one `highlight` bar in the full
   * tone (default the last complete one), the rest at 35 %. Figures below
   * zero hang under a zero line in `destructive` (a refund-heavy day). A
   * missing figure is an empty slot.
   *
   * Plain markup, no engine chunk. With `label` it is read as one image;
   * without, it is `aria-hidden` (the figure beside it says it).
   */
  interface Props {
    values: readonly (number | null)[];
    tone?: ChartTone;
    /** How many of the last bars are not final yet (hatched). */
    pending?: number;
    /** The bar in the full tone (default the last complete one). */
    highlight?: number;
    label?: string;
    class?: string;
  }

  let { values, tone = 1, pending = 0, highlight, label, class: className }: Props = $props();

  const bars = $derived(sparkBars(values, { pending, highlight }));
  const zeroAt = $derived(bars.find((b) => b.below) ? Math.max(...bars.map((b) => b.top)) : null);
</script>

<div
  class={cn('relative h-8 w-28', className)}
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  data-spark-bar
>
  {#if values.length > 1}
    <div
      class={cn(
        'flex h-full w-full pt-0.5',
        values.length > 20 ? 'gap-px' : values.length > 14 ? 'gap-0.5' : 'gap-[3px]',
        chartToneClass(tone),
      )}
    >
      {#each bars as b (b.i)}
        <span class="relative h-full min-w-0 flex-1">
          {#if !b.gap && b.height > 0}
            <span
              class={cn(
                'absolute inset-x-0 min-h-px rounded-[2px]',
                b.pending
                  ? 'border border-current hatch'
                  : b.below
                    ? 'bg-destructive'
                    : b.highlight
                      ? 'bg-current'
                      : 'bg-current opacity-35',
              )}
              style:top={`${b.top}%`}
              style:height={`${b.height}%`}
            ></span>
          {/if}
        </span>
      {/each}
    </div>
    {#if zeroAt !== null}
      <span class="absolute inset-x-0 border-t border-dashed border-border" style:top="{zeroAt}%"
      ></span>
    {/if}
  {/if}
</div>
