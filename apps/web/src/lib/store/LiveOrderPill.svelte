<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon, cn } from '@ocopus/ui';
  import { trackerClock, trackerPath } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';
  import { customer } from './customer.svelte';
  import { liveOrders } from './live-orders.svelte';
  import { orderStatusText } from './order-words';

  /**
   * The live-order pill (CX3, consumer-pages-plan v2 §5.2): a slim pill for
   * an order this device (or the signed-in account) is still waiting on,
   * linking to its tracker; with more than one, to the hub's list. Nothing
   * when there is none. Placed by the page (above its cart pill, or alone at
   * the bottom); `floating` pins it to the bottom of the screen itself.
   */
  interface Props {
    /** Leave this order out (the tracker it would link to is this page). */
    exclude?: string;
    /** Pin to the bottom of the screen (pages without a bottom bar of their own). */
    floating?: boolean;
    class?: string;
  }

  let { exclude, floating = false, class: className }: Props = $props();

  const shown = $derived(liveOrders.orders.filter((o) => o.token !== exclude));
  const first = $derived(shown[0] ?? null);

  onMount(() => {
    void liveOrders.refresh();
    const again = () => {
      if (!document.hidden) void liveOrders.refresh();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  });

  // Signing in (or out) changes which orders are the account's.
  $effect(() => {
    void customer.user?.id;
    if (customer.resolved) void liveOrders.refresh(true);
  });
</script>

{#if first}
  <div
    class={cn(
      floating &&
        'pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden',
      className,
    )}
  >
    <Button
      href={shown.length > 1 ? storePath('/hub') : storePath(trackerPath(first.token))}
      data-testid="live-order-pill"
      class="pointer-events-auto h-12 w-full max-w-md justify-between gap-3 rounded-full border border-border bg-card px-4 text-card-foreground shadow-lg hover:bg-muted dark:bg-muted dark:hover:bg-card"
    >
      <span class="flex min-w-0 items-center gap-2.5">
        <span class="size-2.5 shrink-0 rounded-full bg-success" aria-hidden="true"></span>
        <span class="min-w-0 truncate text-sm font-semibold">
          {#if shown.length > 1}
            {m.store_live_orders_many({ count: shown.length })}
          {:else}
            {m.store_live_order_label({ name: first.businessName, status: orderStatusText(first.status) })}
          {/if}
        </span>
        {#if shown.length === 1 && first.estimatedReadyAt}
          <span class="hidden shrink-0 text-sm text-muted-foreground tabular-nums sm:inline">
            {m.store_live_ready_by({ time: trackerClock(first.estimatedReadyAt) })}
          </span>
        {/if}
      </span>
      <span class="flex shrink-0 items-center gap-1 text-sm font-medium text-muted-foreground">
        {shown.length > 1 ? m.store_live_see_all() : m.store_live_track()}
        <Icon name="chevron-right" size={16} />
      </span>
    </Button>
  </div>
{/if}
