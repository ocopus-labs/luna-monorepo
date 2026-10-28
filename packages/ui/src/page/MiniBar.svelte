<script lang="ts" module>
  import type { ChartTone } from '../charts/tones';

  export interface MiniSegment {
    id: string;
    label: string;
    /** Share basis (a server figure). */
    value: number;
    /** Preformatted amount or count for the legend ("₹9.9L", "2 POs"). */
    display: string;
    tone: ChartTone;
    /** Secondary or "not yet" data: hatched (R16). */
    hatched?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { chartToneClass } from '../charts/tones';

  /**
   * The context visual of a secondary `Kpi` (UI-1 draft, archetypes.md §3):
   * a 6 px bar of the figure's parts (receipts by age, orders by state) and
   * one line of legend with each part's words and amount. Parts that are
   * zero are left out of both. Plain markup; the legend carries the meaning.
   */
  interface Props {
    label: string;
    segments: readonly MiniSegment[];
    class?: string;
  }

  let { label, segments, class: className }: Props = $props();

  const shown = $derived(segments.filter((s) => s.value > 0));
</script>

<figure
  class={cn('flex flex-col gap-2', className)}
  aria-label={label}
  data-breakdown={shown.length > 1 ? '' : undefined}
>
  <div aria-hidden="true" class="flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full">
    {#each shown as s (s.id)}
      <span
        class={cn(
          'block h-full min-w-1',
          chartToneClass(s.tone),
          s.hatched ? 'bg-current/25 hatch' : 'bg-current',
        )}
        style:flex-grow={s.value}
        style:flex-basis="0"
      ></span>
    {/each}
  </div>
  <figcaption
    class="flex flex-wrap gap-x-3 gap-y-0.5 text-xs leading-4 text-muted-foreground tabular-nums"
  >
    {#each shown as s (s.id)}
      <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          aria-hidden="true"
          class={cn(
            'inline-block size-2 shrink-0 rounded-[2px]',
            chartToneClass(s.tone),
            s.hatched ? 'hatch' : 'bg-current',
          )}
        ></span>
        {s.label}
        <span class="font-medium text-foreground">{s.display}</span>
      </span>
    {/each}
  </figcaption>
</figure>
