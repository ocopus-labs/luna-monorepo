<script lang="ts">
  import { chartToneClass, type ChartTone } from './tones';
  import { cn } from '../utils';

  /**
   * A 7-to-30-point micro bar series beside a figure (analytics-brief §5.2),
   * in the EvilCharts bar style: no axes, the last bar in the full tone and
   * the rest at 35 %, 2 px radius. Plain markup, no chart engine: it has no
   * axes or tooltip to draw, so it renders with the page (SSR included) at
   * no main-thread cost. `aria-hidden`: the figure beside it carries the
   * meaning. One per figure strip, never one per figure.
   */
  interface Props {
    /** Server values, oldest first. */
    values: readonly number[];
    tone?: ChartTone;
    class?: string;
  }

  let { values, tone = 1, class: className }: Props = $props();

  /** Display geometry only: each bar's top and height in percent of the box. */
  const bars = $derived.by(() => {
    const hi = Math.max(0, ...values);
    const lo = Math.min(0, ...values);
    const span = hi - lo || 1;
    return values.map((v, i) => ({
      i,
      top: ((hi - Math.max(v, 0)) / span) * 100,
      height: (Math.abs(v) / span) * 100,
      last: i === values.length - 1,
    }));
  });
</script>

<div aria-hidden="true" class={cn('h-8 w-28', className)} data-sparkline>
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
          <span
            class={cn(
              'absolute inset-x-0 rounded-[2px] bg-current',
              !b.last && 'opacity-35',
              b.height > 0 && 'min-h-px',
            )}
            style:top={`${b.top}%`}
            style:height={`${b.height}%`}
          ></span>
        </span>
      {/each}
    </div>
  {/if}
</div>
