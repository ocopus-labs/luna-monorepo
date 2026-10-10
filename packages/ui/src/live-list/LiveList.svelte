<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface LiveListItem {
    id: string;
    icon: IconName;
    label: string;
    /** Preformatted ("7 · oldest 18 min"); null = this line failed → "—" + Retry. */
    value: string | null;
    /** A second muted line ("Paneer 0.4 kg, Milk 2 L"). */
    hint?: string | null;
    /** A status word beside the value; the colour is never the only signal. */
    status?: { word: string; tone: 'warning' | 'destructive' | 'success' | 'muted' } | null;
    href?: string | null;
    onRetry?: (() => void) | null;
  }
</script>

<script lang="ts">
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { cn } from '../utils';

  /**
   * The home's "Now" rows (analytics-brief §5.2): icon, label, value, an
   * optional status word, a link. Divided rows on the page surface, never
   * cards; each row is a ≥ 44 px target when it links. While loading, each
   * row is a skeleton of its own shape.
   */
  interface Props {
    /** Accessible name of the list ("Now"). */
    label: string;
    items: readonly LiveListItem[];
    loading?: boolean;
    /** Skeleton rows while loading. */
    placeholderRows?: number;
    class?: string;
  }

  let { label, items, loading = false, placeholderRows = 5, class: className }: Props = $props();

  const statusClass = (tone: NonNullable<LiveListItem['status']>['tone']) =>
    tone === 'warning'
      ? 'bg-warning-soft text-warning-soft-foreground'
      : tone === 'destructive'
        ? 'bg-destructive-soft text-destructive-soft-foreground'
        : tone === 'success'
          ? 'bg-success-soft text-success-soft-foreground'
          : 'bg-muted text-muted-foreground';
</script>

<ul aria-label={label} class={cn('flex flex-col divide-y', className)} data-live-list>
  {#if loading}
    {#each Array.from({ length: placeholderRows }, (_, i) => i) as i (i)}
      <li class="flex min-h-14 items-center gap-3 py-2.5" data-skeleton-row>
        <Skeleton class="size-8 rounded-lg" />
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <Skeleton class="h-3.5 w-24" />
          <Skeleton class="h-4 w-36" />
        </div>
      </li>
    {/each}
  {:else}
    {#each items as item (item.id)}
      <li>
        <svelte:element
          this={item.href ? 'a' : 'div'}
          href={item.href ?? undefined}
          class={cn(
            'group flex min-h-14 items-center gap-3 py-2.5 outline-none',
            item.href &&
              'rounded-lg focus-visible:ring-2 focus-visible:ring-ring hover:[&_[data-live-label]]:text-foreground',
          )}
          data-live-row={item.id}
        >
          <span
            class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            <Icon name={item.icon} size={16} />
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-[0.8125rem] leading-5 text-muted-foreground" data-live-label
              >{item.label}</span
            >
            <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span
                class="truncate text-[0.9375rem] leading-6 font-medium text-foreground tabular-nums"
              >
                {item.value ?? '—'}
              </span>
              {#if item.status}
                <span
                  class={cn(
                    'rounded-md px-1.5 py-px text-[0.6875rem] leading-4 font-medium',
                    statusClass(item.status.tone),
                  )}>{item.status.word}</span
                >
              {/if}
            </span>
            {#if item.hint}
              <span class="truncate text-xs leading-4 text-muted-foreground">{item.hint}</span>
            {/if}
          </span>
          {#if item.href}
            <Icon
              name="chevron-right"
              size={16}
              class="shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5"
            />
          {/if}
        </svelte:element>
        {#if item.value === null && item.onRetry}
          <Button variant="link" size="sm" class="mb-2 ml-11 h-auto px-0" onclick={item.onRetry}
            >Couldn’t load. Retry</Button
          >
        {/if}
      </li>
    {/each}
  {/if}
</ul>
