<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  /**
   * A table on the till's table picker (pos-redesign-brief §10). A card,
   * because a table is a discrete thing you pick. Free tables show seats;
   * occupied ones show the server's running total and how long they've been
   * seated (`warn` turns the time into the warning text token, words kept);
   * unavailable ones are disabled. Status is always in text, never colour
   * alone.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    name: string;
    status: 'free' | 'occupied' | 'unavailable';
    /** Free: "4 seats". Occupied: the running total, preformatted. */
    detail: string;
    /** Occupied: "42 min". */
    elapsed?: string | null;
    warn?: boolean;
    selected?: boolean;
  }

  let {
    name,
    status,
    detail,
    elapsed = null,
    warn = false,
    selected = false,
    class: className,
    ...rest
  }: Props = $props();

  const statusText = $derived(
    status === 'free' ? 'Free' : status === 'occupied' ? 'Occupied' : 'Unavailable',
  );
</script>

<button
  type="button"
  disabled={status === 'unavailable'}
  aria-pressed={selected}
  class={cn(
    'flex h-24 w-full min-w-0 cursor-pointer flex-col items-start justify-between rounded-2xl border p-3 text-left',
    'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    status === 'free' && 'bg-card hover:bg-muted/50',
    status === 'occupied' && 'border-transparent bg-muted hover:bg-muted/70',
    status === 'unavailable' && 'cursor-not-allowed bg-card opacity-50',
    selected && 'border-transparent bg-accent ring-2 ring-primary/40',
    className,
  )}
  {...rest}
>
  <span class="w-full truncate text-[1.0625rem] leading-6 font-semibold text-foreground"
    >{name}<span class="sr-only">, {statusText},</span></span
  >
  <span class="flex w-full min-w-0 flex-col">
    <span
      class={cn(
        'truncate',
        status === 'occupied'
          ? 'text-[0.9375rem] leading-5 font-medium text-foreground tabular-nums'
          : 'text-[0.8125rem] text-muted-foreground',
      )}>{detail}</span
    >
    {#if status === 'occupied'}
      <span
        class={cn(
          'truncate text-[0.8125rem] leading-[1.125rem] tabular-nums',
          warn ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
        )}>{elapsed ? `Seated ${elapsed}` : 'Occupied'}</span
      >
    {/if}
  </span>
</button>
