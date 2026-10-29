<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import { chartToneClass } from './tones';
  import { isOther, type PartSlice } from './options/parts';

  /**
   * The legend of a part-of-whole chart (VIZ-3): one row per drawn part,
   * biggest first, with its swatch, its name (wrapped, never cut), the
   * caller's figure and its share. "Other" says how many items it holds.
   * Every slice is named here, so the canvas carries no labels that could
   * collide. `compact` (the Kpi slot) keeps a name to two lines; the
   * figure's spoken label has the full names. Visual only (`aria-hidden` inside the chart); the hidden table
   * is the text equivalent.
   */
  interface Props {
    slices: readonly PartSlice[];
    /** `compact`: name and share only, for the Kpi slot. */
    compact?: boolean;
    class?: string;
  }

  let { slices, compact = false, class: className }: Props = $props();
</script>

<ul
  class={cn('grid min-w-0 text-xs text-muted-foreground', compact ? 'gap-1' : 'gap-2', className)}
  data-part-legend
>
  {#each slices as s (s.id)}
    <li class="flex min-w-0 items-baseline gap-2">
      <span
        class={cn(
          'inline-block size-2.5 shrink-0 translate-y-px rounded-[3px]',
          s.pending ? 'border border-current hatch' : 'bg-current',
          isOther(s) ? 'text-muted-foreground/40' : chartToneClass(s.tone),
        )}
      ></span>
      <span class={cn('min-w-0 flex-1 text-pretty break-words', compact && 'line-clamp-2')}>
        {s.label}{#if s.members && !compact}<span class="ml-1 text-muted-foreground/80"
            >· {m.ui_chart_item_count({ count: s.members.length })}</span
          >{/if}
      </span>
      {#if !compact}
        <span class="shrink-0 font-medium text-foreground tabular-nums">{s.display}</span>
      {/if}
      <span class="w-9 shrink-0 text-right tabular-nums">{s.shareText}</span>
    </li>
  {/each}
</ul>
