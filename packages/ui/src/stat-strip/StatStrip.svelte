<script lang="ts" module>
  export interface Stat {
    id: string;
    label: string;
    /** Preformatted figure; `null` = unknown (its own load failed), shown as "—". */
    value: string | null;
    /** "+4 vs yesterday"; tone says whether up is good. */
    delta?: {
      text: string;
      tone: 'success' | 'destructive' | 'neutral';
      direction: 'up' | 'down' | 'flat';
    } | null;
    href?: string | null;
    hrefLabel?: string;
    loading?: boolean;
    /** Shown with a Retry when the figure failed. */
    onRetry?: (() => void) | null;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { cn } from '../utils';

  /**
   * A strip of plain KPI figures (R17, orders-kds-brief §4): no boxes, hairline
   * separators, big tabular numbers over small muted labels. Each figure is
   * its own section: a failed one says "—" and offers Retry while the others
   * render. A delta is text plus an arrow and a status token, never colour
   * alone.
   */
  interface Props {
    stats: readonly Stat[];
    class?: string;
  }

  let { stats, class: className }: Props = $props();
  /**
   * A figure longer than this ("₹9,88,350.00") steps the whole strip down on
   * phones, where a column is half the screen, instead of being cut to
   * "₹9,88,35…" (QA HQ-2). The whole strip, so the figures stay even.
   */
  const LONG_VALUE = 9;
  const long = $derived(stats.some((s) => !s.loading && (s.value?.length ?? 0) > LONG_VALUE));
</script>

<dl
  class={cn(
    'grid grid-cols-2 gap-x-6 gap-y-5 sm:flex sm:flex-wrap sm:gap-0 sm:divide-x',
    className,
  )}
>
  {#each stats as stat (stat.id)}
    <div class="flex min-w-0 flex-col gap-1 sm:flex-1 sm:px-6 sm:first:pl-0">
      <dt class="line-clamp-2 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
        {stat.label}
      </dt>
      <dd class="flex min-w-0 flex-col gap-1">
        {#if stat.loading}
          <Skeleton class="h-10 w-24" />
          <Skeleton class="h-4 w-28" />
        {:else}
          <span
            class={cn(
              'truncate text-[2rem] leading-10 font-semibold tracking-tight text-foreground tabular-nums',
              long && 'max-sm:text-[1.25rem] max-sm:leading-7',
            )}
          >
            {stat.value ?? '—'}
          </span>
          <span
            class="flex min-h-[1.125rem] flex-wrap items-center gap-x-3 text-[0.8125rem] leading-[1.125rem]"
          >
            {#if stat.value === null && stat.onRetry}
              <span class="inline-flex items-center gap-1 text-warning">
                <Icon name="warning" class="size-3.5" />{m.ui_stat_failed()}
              </span>
              <button
                type="button"
                class="cursor-pointer font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                onclick={() => stat.onRetry?.()}>{m.common_retry()}</button
              >
            {:else if stat.delta}
              <span
                class={cn(
                  'inline-flex items-center gap-1 font-medium tabular-nums',
                  stat.delta.tone === 'success' && 'text-success',
                  stat.delta.tone === 'destructive' && 'text-destructive',
                  stat.delta.tone === 'neutral' && 'text-muted-foreground',
                )}
              >
                {#if stat.delta.direction !== 'flat'}
                  <Icon
                    name={stat.delta.direction === 'up' ? 'arrow-up' : 'arrow-down'}
                    class="size-3.5"
                  />
                {/if}
                {stat.delta.text}
              </span>
            {/if}
            {#if stat.href}
              <a
                href={stat.href}
                class="inline-flex items-center gap-0.5 font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >{stat.hrefLabel ?? m.ui_stat_view()}<Icon
                  name="chevron-right"
                  class="size-3.5"
                /></a
              >
            {/if}
          </span>
        {/if}
      </dd>
    </div>
  {/each}
</dl>
