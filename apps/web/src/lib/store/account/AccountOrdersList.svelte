<script lang="ts">
  import { untrack } from 'svelte';
  import { Button, Icon, Skeleton, cn } from '@ocopus/ui';
  import {
    fetchAccountOrders,
    formatDate,
    isClosedOrderStatus,
    receiptPath,
    trackerPath,
    type AccountOrder,
    type AccountOrderFilter,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';
  import PlaceTile from '../PlaceTile.svelte';
  import { money, storeClient } from '../customer.svelte';
  import { orderStatusText, paymentStatusText } from '../order-words';

  /**
   * The account's orders (CX3, plan §4.15): newest first, the ones still
   * moving on top, each opening to its lines with Track (its tracker is the
   * order's detail page, in every state: CX4), its receipt and Order again.
   * Every business, or one (`business`); every state, or one (`status`,
   * CX4). Pages of 20 with "Show more".
   */
  interface Props {
    /** One business's slug, or null for all. */
    business: string | null;
    /** Active, completed or cancelled only (CX4), or null for all. */
    status?: AccountOrderFilter | null;
    /** "Show all orders" when a filter leaves the list empty. */
    onClearFilter?: () => void;
    /** Name the business on each row (the all-businesses list). */
    showBusiness?: boolean;
    /** Order again here (the business page, with its cart); else a link to its ordering page. */
    onReorder?: (order: AccountOrder) => void;
    /** The level of the "Happening now" / "Earlier" group headings (2 under a page h1, 3 under a section h2). */
    groupLevel?: 2 | 3;
    /** Shown when there are none. */
    empty?: { text: string; action?: { label: string; href: string } };
  }

  let {
    business,
    status: filter = null,
    onClearFilter,
    showBusiness = true,
    onReorder,
    groupLevel = 3,
    empty,
  }: Props = $props();

  let orders = $state<AccountOrder[]>([]);
  let status = $state<'loading' | 'ready' | 'error'>('loading');
  let cursor = $state<string | null>(null);
  let more = $state(false);
  let moreFailed = $state(false);
  let expanded = $state<string | null>(null);

  async function load(next = false) {
    if (next) {
      more = true;
      moreFailed = false;
    }
    else status = 'loading';
    try {
      const page = await fetchAccountOrders(storeClient(), {
        ...(business && { slug: business }),
        ...(filter && { status: filter }),
        limit: 20,
        ...(next && cursor ? { cursor } : {}),
      });
      orders = next ? [...orders, ...page.orders] : page.orders;
      cursor = page.nextCursor;
      status = 'ready';
    } catch {
      if (!next) status = 'error';
      else moreFailed = true;
    } finally {
      more = false;
    }
  }

  $effect(() => {
    void business;
    void filter;
    untrack(() => {
      expanded = null;
      cursor = null;
      void load();
    });
  });

  const live = $derived(orders.filter((o) => !isClosedOrderStatus(o.status) && o.trackingToken));
  const past = $derived(orders.filter((o) => !live.includes(o)));

  const title = (o: AccountOrder) =>
    showBusiness && o.restaurant
      ? m.store_account_order_at({ restaurant: o.restaurant.name, number: o.dailyNumber ?? o.orderNumber })
      : m.store_track_order_number({ number: o.dailyNumber ?? o.orderNumber });

  const reorderHref = (o: AccountOrder) =>
    o.restaurant ? storePath(`/order-online/${o.restaurant.slug}/order?reorder=${encodeURIComponent(o.id)}`) : null;
</script>

{#snippet skeleton(count: number)}
  <ul class="divide-y divide-border" aria-hidden="true">
    {#each Array.from({ length: count }) as _, i (i)}
      <li class="flex items-center gap-4 py-3.5">
        {#if showBusiness}<Skeleton class="size-12 rounded-2xl" />{/if}
        <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-44" /><Skeleton class="h-3.5 w-32" /></div>
        <Skeleton class="h-4 w-16" />
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet row(o: AccountOrder)}
  {@const open = expanded === o.id}
  <li>
    <Button
      variant="ghost"
      class="-mx-2 h-auto min-h-[4.5rem] w-[calc(100%+1rem)] justify-between gap-4 rounded-2xl px-2 py-3 text-left font-normal"
      aria-expanded={open}
      onclick={() => (expanded = open ? null : o.id)}
    >
      {#if showBusiness && o.restaurant}<PlaceTile name={o.restaurant.name} logo={o.restaurant.logo} />{/if}
      <span class="min-w-0 flex-1">
        <span class="block truncate font-medium">{title(o)}</span>
        <span class="block truncate text-sm text-muted-foreground">
          {formatDate(o.createdAt)} · {orderStatusText(o.status)} · {paymentStatusText(o.paymentStatus)}
        </span>
      </span>
      <span class="flex shrink-0 items-center gap-2">
        <span class="font-medium tabular-nums">{money(o.total, o.currency)}</span>
        <Icon name="chevron-down" size={16} class={cn('text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </span>
    </Button>
    {#if open}
      <div class={cn('pt-1 pb-4', showBusiness && 'sm:pl-16')}>
        <ul class="flex flex-col gap-2 text-sm">
          {#each o.lines as l, i (i)}
            <li class={cn('flex justify-between gap-3', l.cancelled && 'text-muted-foreground line-through')}>
              <span class="min-w-0">
                <span class="tabular-nums">{l.quantity} ×</span>
                {l.name}{#if l.options}<span class="block text-muted-foreground">{l.options}</span>{/if}
              </span>
              <span class="shrink-0 tabular-nums">{money(l.totalPrice, o.currency)}</span>
            </li>
          {/each}
        </ul>
        <div class="mt-4 flex flex-wrap gap-2">
          {#if o.trackingToken}
            <!-- The tracker is the order's detail page in every state (CX4). -->
            <Button size="sm" class="rounded-full" href={storePath(trackerPath(o.trackingToken))}>
              {isClosedOrderStatus(o.status) ? m.store_account_details() : m.store_account_track()}
            </Button>
            {#if o.status !== 'pending_approval'}
              <Button
                size="sm"
                variant="outline"
                class="gap-1.5 rounded-full"
                href={storePath(receiptPath(o.trackingToken))}
                data-testid="account-order-receipt"
              >
                <Icon name="receipts" size={16} />
                {m.store_account_receipt()}
              </Button>
            {/if}
          {/if}
          {#if onReorder}
            <Button size="sm" variant="outline" class="rounded-full" onclick={() => onReorder(o)}>
              {m.store_account_order_again()}
            </Button>
          {:else if o.restaurant}
            <Button size="sm" variant="outline" class="rounded-full" href={reorderHref(o) ?? undefined}>
              {m.store_account_order_again()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </li>
{/snippet}

{#if status === 'loading'}
  {@render skeleton(4)}
{:else if status === 'error'}
  <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
    <p class="text-muted-foreground">{m.store_account_failed()}</p>
    <Button variant="outline" size="sm" onclick={() => load()}>{m.common_retry()}</Button>
  </div>
{:else if orders.length === 0 && filter}
  <div class="border-t border-border py-6" data-testid="orders-filtered-empty">
    <p class="text-[0.9375rem]">{m.store_acct_orders_filtered_empty()}</p>
    {#if onClearFilter}
      <Button variant="outline" class="mt-4 rounded-full" onclick={onClearFilter}>{m.store_acct_orders_show_all()}</Button>
    {/if}
  </div>
{:else if orders.length === 0}
  <div class="border-t border-border py-6">
    <p class="text-[0.9375rem]">{empty?.text ?? m.store_account_no_orders()}</p>
    {#if empty?.action}
      <Button variant="outline" class="mt-4 rounded-full" href={empty.action.href}>{empty.action.label}</Button>
    {/if}
  </div>
{:else}
  {#if live.length}
    <p role="heading" aria-level={groupLevel} class="mt-2 text-sm font-medium text-muted-foreground">{m.store_hub_live()}</p>
    <ul class="mt-1 divide-y divide-border" data-testid="orders-live">
      {#each live as o (o.id)}{@render row(o)}{/each}
    </ul>
  {/if}
  {#if past.length}
    {#if live.length}<p role="heading" aria-level={groupLevel} class="mt-6 text-sm font-medium text-muted-foreground">{m.store_acct_orders_past()}</p>{/if}
    <ul class="mt-1 divide-y divide-border" data-testid="orders-past">
      {#each past as o (o.id)}{@render row(o)}{/each}
    </ul>
  {/if}
  {#if cursor}
    <Button variant="outline" class="mt-4 rounded-full" disabled={more} onclick={() => load(true)}>
      {more ? m.common_loading() : m.store_acct_show_more()}
    </Button>
    {#if moreFailed}<p role="alert" class="mt-2 text-sm text-destructive">{m.store_account_failed()}</p>{/if}
  {/if}
{/if}
