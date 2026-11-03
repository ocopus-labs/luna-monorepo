<script lang="ts" module>
  export interface HourBar {
    hour: number;
    /** Today's (or the period's) figure; 0 for an hour still to come. */
    value: number;
    /** The comparison day's figure in the same hour (drawn hatched behind). */
    ghost: number;
    /** Preformatted for the hidden table ("₹4,250", "6 bills"). */
    display: string;
    ghostDisplay: string;
    /** An hour still to come today: only the ghost is drawn. */
    future?: boolean;
  }
</script>

<script lang="ts">
  import { hourLabel } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '@ocopus/ui';

  /**
   * The lead figure's hours (archetypes.md §0.3, the Overview reference):
   * today's bars solid in lime, the comparison day hatched behind them in
   * its own tone ("hatch means not yet / comparison"), hours still to come
   * show only the ghost. Plain markup, no chart engine (it is the first
   * thing on the busiest page). The figure beside it says the total; the
   * hidden table carries every hour for screen readers.
   */
  interface Props {
    bars: readonly HourBar[];
    /** "Today" / "This period". */
    valueLabel: string;
    /** "Last Tuesday" / "Previous period". */
    ghostLabel: string;
    /** What the bars count ("Net sales by hour"), for the hidden table. */
    label: string;
    class?: string;
  }

  let { bars, valueLabel, ghostLabel, label, class: className }: Props = $props();

  const max = $derived(Math.max(1, ...bars.flatMap((b) => [b.future ? 0 : b.value, b.ghost])));
  /** About five ticks, on whole hours, always the first and the last. */
  const ticks = $derived.by(() => {
    if (bars.length === 0) return [] as number[];
    const step = Math.max(1, Math.round((bars.length - 1) / 4));
    const out: number[] = [];
    for (let i = 0; i < bars.length; i += step) out.push(i);
    const last = out[out.length - 1] ?? 0;
    if (last !== bars.length - 1) {
      if (bars.length - 1 - last < step / 2) out.pop();
      out.push(bars.length - 1);
    }
    return out;
  });
</script>

<div class={cn('flex flex-col gap-2', className)} data-hour-bars>
  <div class="flex flex-col gap-1.5" aria-hidden="true">
    <div class="flex h-16 items-end gap-1">
      {#each bars as b (b.hour)}
        <span class="relative flex h-full min-w-0 flex-1 items-end">
          {#if b.ghost > 0}
            <span
              class="absolute inset-x-0 bottom-0 rounded-[3px] hatch text-muted-foreground/45"
              style:height={`${(b.ghost / max) * 100}%`}
            ></span>
          {/if}
          {#if !b.future && b.value > 0}
            <span
              class="relative w-full rounded-[3px] bg-chart-1"
              style:height={`${Math.max(4, (b.value / max) * 100)}%`}
            ></span>
          {/if}
        </span>
      {/each}
    </div>
    <div class="relative h-4 text-[0.6875rem] leading-4 text-muted-foreground tabular-nums">
      {#each ticks as i (i)}
        <span
          class="absolute whitespace-nowrap"
          style:left={`${((i + 0.5) / bars.length) * 100}%`}
          style:transform={i === 0
            ? 'translateX(-25%)'
            : i === bars.length - 1
              ? 'translateX(-75%)'
              : 'translateX(-50%)'}>{hourLabel(bars[i]?.hour ?? 0)}</span
        >
      {/each}
    </div>
  </div>
  <span class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
    <span class="flex items-center gap-1.5"
      ><span class="size-2.5 rounded-[2px] bg-chart-1"></span>{valueLabel}</span
    >
    <span class="flex items-center gap-1.5"
      ><span class="size-2.5 rounded-[2px] hatch text-muted-foreground/60"></span>{ghostLabel}</span
    >
  </span>
  <ul class="sr-only" aria-label={label}>
    {#each bars as b (b.hour)}
      <li>
        {m.dash_hour_range({ from: hourLabel(b.hour), to: hourLabel((b.hour + 1) % 24) })}:
        {valueLabel}
        {b.future ? '—' : b.display}, {ghostLabel}
        {b.ghostDisplay}
      </li>
    {/each}
  </ul>
</div>
