<script lang="ts" module>
  import type { SceneFill } from './options/scene';

  /** A state swatch beside the ramp ("Sold out", "Not sold in this size", "No data"). */
  export interface ScaleLegendState {
    key: string;
    label: string;
    fill: SceneFill;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { sceneFillCss } from './options/scene';

  /**
   * The colour scale of a heatmap (VIZ-5, archetypes §1): the ramp's steps
   * low to high with the figure at each end (and at the midpoint of a
   * diverging ramp), then a swatch per state the grid shows, each in words.
   * Markup, `aria-hidden`: the table and the read-out say every cell's
   * figure and state; this is the sighted reader's key.
   */
  interface Props {
    /** What the ramp measures ("Sell-through"). */
    title?: string;
    steps: readonly SceneFill[];
    low: string;
    high: string;
    /** A diverging ramp's midpoint figure, under its middle step. */
    mid?: string | null;
    states?: readonly ScaleLegendState[];
    class?: string;
  }

  let { title, steps, low, high, mid = null, states = [], class: className }: Props = $props();

  const midAt = $derived(Math.floor(steps.length / 2));
</script>

<div
  class={cn('flex flex-wrap items-end gap-x-5 gap-y-2 text-xs text-muted-foreground', className)}
  aria-hidden="true"
  data-scale-legend
>
  {#if steps.length}
    <div class="flex items-end gap-2">
      {#if title}<span class="pb-0.5 text-foreground">{title}</span>{/if}
      <span class="pb-0.5 tabular-nums">{low}</span>
      <span class="flex flex-col gap-0.5">
        <span class="flex gap-0.5">
          {#each steps as s, i (i)}
            {@const css = sceneFillCss(s)}
            <span
              class={cn('inline-block h-3 w-5 rounded-[3px]', css.hatch && 'hatch')}
              style:background={css.background}
              style:color={css.hatch}
            ></span>
          {/each}
        </span>
        {#if mid}
          <span class="flex gap-0.5">
            {#each steps as _, i (i)}
              <span class="inline-block w-5 text-center tabular-nums">{i === midAt ? mid : ''}</span
              >
            {/each}
          </span>
        {/if}
      </span>
      <span class="pb-0.5 tabular-nums">{high}</span>
    </div>
  {/if}
  {#each states as st (st.key)}
    {@const css = sceneFillCss(st.fill)}
    <span class="flex items-center gap-1.5 pb-0.5">
      <span
        class={cn(
          'inline-block size-3 rounded-[3px]',
          css.hatch && 'border border-current hatch',
          st.fill.kind === 'outline' && 'border border-dashed border-muted-foreground/50',
        )}
        style:background={css.background}
        style:color={css.hatch}
      ></span>
      {st.label}
    </span>
  {/each}
</div>
