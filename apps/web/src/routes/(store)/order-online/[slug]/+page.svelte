<script lang="ts">
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import { Alert, SegmentedControl } from '@ocopus/ui';
  import {
    ApiError,
    fetchAccountOrders,
    reorder,
    type MenuItem,
    type OnlineOrderType,
  } from '@ocopus/client-core';
  import StoreMenuView from '$lib/store/StoreMenuView.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';
  import { applyReorder } from '$lib/store/reorder';
  import { m } from '@ocopus/i18n/messages';
  import { toPresentedError } from '@ocopus/client-core';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  const store = onlineStore();
  const config = $derived(store.config);
  const { menu, cart, slug } = store;

  const status = $derived(storeStatus(config.store, config.business.timezone, config.estimatedPrepTime));
  const closed = $derived(!config.store.isOpen);

  let lastOrderId = $state<string | null>(null);
  let reorderNote = $state<string | null>(null);

  // Repeat last order (U01 quick action): signed-in customers with a past order here.
  $effect(() => {
    if (!customer.user) {
      lastOrderId = null;
      return;
    }
    fetchAccountOrders(storeClient(), { slug, limit: 1 })
      .then((r) => (lastOrderId = r.orders[0]?.id ?? null))
      .catch(() => (lastOrderId = null));
  });

  async function repeatLast() {
    if (!lastOrderId) return;
    try {
      const result = await reorder(storeClient(), lastOrderId);
      reorderNote = applyReorder(cart, menu, result);
    } catch (err) {
      reorderNote = err instanceof ApiError ? toPresentedError(err).message : m.store_reorder_failed();
    }
  }

  function surprise() {
    const pool = menu.categories.flatMap((c) => c.items).filter((i: MenuItem) => i.isAvailable);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) document.getElementById(`item-${pick.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const quickActions = $derived([
    ...(lastOrderId
      ? [{ id: 'repeat', label: m.store_quick_repeat(), icon: 'history' as const, onSelect: repeatLast }]
      : []),
    // The owner can turn "Surprise me" off for this surface (GC2).
    ...(config.storefront.quickActions
      ? [{ id: 'surprise', label: m.store_quick_surprise(), icon: 'surprise' as const, onSelect: surprise }]
      : []),
  ]);

  const typeOptions = $derived(
    config.orderTypes.map((t) => ({
      value: t,
      label: t === 'delivery' ? m.store_type_delivery() : m.store_type_takeaway(),
      icon: t === 'delivery' ? ('delivery' as const) : ('takeaway' as const),
    })),
  );
</script>

<StoreMenuView
  {menu}
  {cart}
  currency={config.business.currency}
  name={config.business.name}
  logo={config.business.logo}
  status={status.text}
  tone={status.tone}
  checkoutLabel={closed ? (status.closedLabel ?? m.store_closed()) : m.store_check_out()}
  checkoutDisabled={closed}
  showDelivery={cart.cart.orderType === 'delivery'}
  onCheckout={() => goto(storePath(`/order-online/${slug}/checkout`))}
  {quickActions}
  storefront={config.storefront}
  hours={config.hours}
  timeZone={config.business.timezone}
  {slug}
  dismissedAnnouncement={data.dismissedAnnouncement ?? null}
  coverPriority
>
  {#snippet top()}
    {#if config.orderTypes.length > 1}
      <SegmentedControl
        value={cart.cart.orderType ?? config.orderTypes[0]}
        options={typeOptions}
        block
        size="touch"
        class="mb-6"
        onValueChange={(v) => cart.setOrderType(v as OnlineOrderType)}
      />
    {:else if config.orderTypes.length === 1}
      <p class="mb-5 text-sm text-muted-foreground">
        {config.orderTypes[0] === 'delivery' ? m.store_delivery_only() : m.store_takeaway_only()}
      </p>
    {/if}
    {#if reorderNote}
      <Alert tone="info" class="mb-6" role="status">{reorderNote}</Alert>
    {/if}
  {/snippet}
  {#snippet notice()}
    {#if closed}
      <Alert tone="warning" title={status.closedLabel ?? m.store_closed()} class="mb-6">
        {m.store_closed_browse()}
      </Alert>
    {/if}
  {/snippet}
  {#snippet footer()}
    <StoreFooter
      name={config.business.name}
      {slug}
      accountHref={storePath(`/order-online/${slug}/account`)}
      signedIn={!!customer.user}
      storefront={config.storefront}
    />
  {/snippet}
</StoreMenuView>
