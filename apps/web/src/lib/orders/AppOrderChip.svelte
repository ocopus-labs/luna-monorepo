<script lang="ts" module>
  import { AGGREGATOR_CHANNEL_INFO, type AggregatorChannel } from '@ocopus/domain';

  /**
   * The categorical accent of each app (D-AG-7: names in text, `chart-*`
   * accents, never the platforms' brand colours or logos). Written out in
   * full so Tailwind sees the classes; the tokens carry their own dark value.
   */
  const DOT: Record<(typeof AGGREGATOR_CHANNEL_INFO)[AggregatorChannel]['accent'], string> = {
    'chart-2': 'bg-chart-2',
    'chart-3': 'bg-chart-3',
    'chart-6': 'bg-chart-6',
  };

  export function appDotClass(channel: AggregatorChannel): string {
    return DOT[AGGREGATOR_CHANNEL_INFO[channel].accent];
  }
</script>

<script lang="ts">
  import { aggregatorChannelLabel } from '@ocopus/domain';
  import { cn } from '@ocopus/ui';

  /**
   * "Swiggy #4521" (AG-05): which app an order came through and the app's own
   * order id, the way the rider and the app say it. Text and a small accent
   * dot, so it reads in a dense list, on a KDS ticket and in print.
   */
  interface Props {
    channel: AggregatorChannel;
    externalOrderId?: string | null;
    /** `lg` for the KDS ticket header. */
    size?: 'sm' | 'md' | 'lg';
    class?: string;
  }

  let { channel, externalOrderId = null, size = 'md', class: className }: Props = $props();
  const label = $derived(aggregatorChannelLabel(channel));
</script>

<span
  class={cn(
    'inline-flex max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-border bg-background font-medium text-foreground',
    size === 'sm' && 'h-6 px-2 text-xs',
    size === 'md' && 'h-7 px-2.5 text-sm',
    size === 'lg' && 'h-8 px-3 text-sm font-semibold',
    className,
  )}
  data-app-order={channel}
>
  <span aria-hidden="true" class={cn('size-2 shrink-0 rounded-full', appDotClass(channel))}></span>
  <span class="truncate"
    >{label}{#if externalOrderId}<span class="font-mono tabular-nums text-muted-foreground"
        >&nbsp;#{externalOrderId}</span
      >{/if}</span
  >
</span>
