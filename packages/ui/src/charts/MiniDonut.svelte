<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import PartLegend from './PartLegend.svelte';
  import { chartToneClass } from './tones';
  import { groupParts, ringArcs, type PartDatum } from './options/parts';
  import type { ValueScale } from './options/scale';

  /**
   * The Kpi-slot donut (VIZ-3): the figure's parts as a 56 px ring and a
   * compact legend (name + share) beside it, for the `Kpi` context slot
   * (`children`), like `MiniBar`. Fits the narrowest 240 px tile: at most 4
   * parts (3 + "Other" by default), names wrap instead of being cut.
   *
   * Plain SVG, no engine chunk: a grid of six tiles costs nothing extra.
   * Read as one figure: "Payment mix: UPI 46%, Card 31%, …".
   */
  interface Props {
    label: string;
    data: readonly PartDatum[];
    /** Most parts, "Other" included (default 4). */
    max?: number;
    minShare?: number;
    scale?: ValueScale;
    class?: string;
  }

  let { label, data, max = 4, minShare, scale, class: className }: Props = $props();

  const R = 23;
  const C = 2 * Math.PI * R;
  const groups = $derived(
    groupParts(data, { max: Math.min(5, max), minShare, scale, otherLabel: m.ui_chart_other() }),
  );
  const arcs = $derived(ringArcs(groups.slices, C, 2.5));
  const spoken = $derived(
    `${label}: ${groups.slices.map((s) => `${s.label} ${s.shareText}`).join(', ')}`,
  );
</script>

{#if groups.total > 0}
  <figure
    class={cn('flex min-w-0 items-center gap-3', className)}
    aria-label={spoken}
    role="img"
    data-mini-donut
  >
    <svg viewBox="0 0 56 56" class="size-14 shrink-0 -rotate-90" aria-hidden="true">
      {#each groups.slices as s, i (s.id)}
        {@const a = arcs[i]}
        {#if a}
          <circle
            cx="28"
            cy="28"
            r={R}
            fill="none"
            stroke-width="7"
            class={cn('stroke-current', chartToneClass(s.tone), s.pending && 'opacity-40')}
            stroke-dasharray="{a.length} {C}"
            stroke-dashoffset={-a.start}
            stroke-linecap="butt"
          />
        {/if}
      {/each}
    </svg>
    <PartLegend slices={groups.slices} compact class="flex-1" />
  </figure>
{/if}
