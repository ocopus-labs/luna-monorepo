<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import { winLoss, winLossCounts } from './options/spark';
  import { chartToneClass, type ChartTone } from './tones';

  /**
   * Above or below a mark, period by period (VIZ-5, the `Kpi` slot): days
   * the outlet beat its sales target, weeks food cost stayed under 32 %.
   * Each period is an equal tick: up in the tone, down in `destructive`
   * (and below the line, so it never rests on colour), on the mark a short
   * muted dash, a missing period an empty slot.
   *
   * Plain markup, no engine chunk. It is read as one sentence: the `label`
   * and the count ("Days above target, last 30: 18 up, 10 down of 28").
   */
  interface Props {
    /** Server figures, oldest first (`null` = no figure). */
    values: readonly (number | null)[];
    /** The mark each figure is read against (default 0: a ± variance). */
    mark?: number;
    label: string;
    tone?: ChartTone;
    class?: string;
  }

  let { values, mark = 0, label, tone = 1, class: className }: Props = $props();

  const marks = $derived(winLoss(values, mark));
  const counts = $derived(winLossCounts(marks));
  const spoken = $derived(
    `${label}: ${m.ui_chart_win_loss({ up: String(counts.up), down: String(counts.down), total: String(counts.total) })}`,
  );
</script>

<div
  class={cn('flex h-8 w-28 items-stretch gap-0.5', chartToneClass(tone), className)}
  role="img"
  aria-label={spoken}
  data-win-loss
>
  {#each marks as k, i (i)}
    <span class="relative min-w-0 flex-1">
      {#if k === 'up'}
        <span class="absolute inset-x-0 top-0.5 bottom-1/2 mb-px rounded-[2px] bg-current"></span>
      {:else if k === 'down'}
        <span class="absolute inset-x-0 top-1/2 bottom-0.5 mt-px rounded-[2px] bg-destructive"
        ></span>
      {:else if k === 'even'}
        <span class="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-muted-foreground/60"
        ></span>
      {/if}
    </span>
  {/each}
</div>
