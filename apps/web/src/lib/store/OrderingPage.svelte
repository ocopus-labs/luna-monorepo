<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Alert, SegmentedControl } from '@ocopus/ui';
  import {
    ApiError,
    fetchAccountOrders,
    reorder,
    type MenuItem,
    type OnlineOrderType,
  } from '@ocopus/client-core';
  import StoreMenuView from './StoreMenuView.svelte';
  import LiveOrderPill from './LiveOrderPill.svelte';
  import StoreFooter from './StoreFooter.svelte';
  import StoreHead from './StoreHead.svelte';
  import { businessPaths, guestBusiness } from './business.svelte';
  import { onlineStore, storeStatus } from './context.svelte';
  import { customer, storeClient } from './customer.svelte';
  import { applyReorder } from './reorder';
  import { businessShare } from './share';
  import { m } from '@ocopus/i18n/messages';
  import { toPresentedError } from '@ocopus/client-core';

  /**
   * The ordering page (U01; PRD 06 §3): `/<slug>` when it lands on ordering,
   * and `/<slug>/order` always. Unchanged from before CX2 but for the
   * header's account button and the rows linking to their dish pages.
   */
  interface Props {
    /** The announcement this device dismissed (read by the server). */
    dismissedAnnouncement: string | null;
    /** Is this page the business's canonical `/<slug>`? */
    canonical: boolean;
  }

  let { dismissedAnnouncement, canonical }: Props = $props();

  const store = onlineStore();
  const business = guestBusiness();
  const paths = $derived(businessPaths(store.slug));
  const share = $derived(businessShare(business.home));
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

  /*
   * "Order again" from the hub or the account (CX3): `?reorder=<orderId>`
   * puts that order's lines in this cart (re-priced by the API, checked
   * against this menu), says what changed, and drops the parameter so a
   * reload doesn't add them twice. Signed out: sign-in first.
   */
  let reorderAsked = $state(page.url.searchParams.get('reorder'));
  $effect(() => {
    const id = reorderAsked;
    if (!id || !customer.resolved) return;
    if (!customer.user) {
      customer.signInOpen = true;
      return;
    }
    reorderAsked = null;
    const url = new URL(page.url);
    url.searchParams.delete('reorder');
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
    reorder(storeClient(), id)
      .then((result) => {
        if (result.slug && result.slug !== slug) return;
        reorderNote = applyReorder(cart, menu, result);
      })
      .catch((err: unknown) => {
        reorderNote = err instanceof ApiError ? toPresentedError(err).message : m.store_reorder_failed();
      });
  });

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

<StoreHead
  title={m.store_title_online({ name: config.business.name })}
  shareTitle={config.business.name}
  description={canonical ? share.description : m.store_meta_order_from({ name: config.business.name })}
  canonical={`/order-online/${slug}`}
  indexable={canonical}
  image={share.image}
  largeImage={share.largeImage}
/>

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
  onCheckout={() => goto(paths.checkout)}
  {quickActions}
  storefront={config.storefront}
  hours={config.hours}
  timeZone={config.business.timezone}
  {slug}
  {dismissedAnnouncement}
  coverPriority
  account={{
    name: customer.user ? customer.user.name || customer.user.email || '' : null,
    href: paths.account,
    onSignIn: () => (customer.signInOpen = true),
  }}
  itemHref={(item) => paths.item(item.id)}
  cartOpenOnArrival={page.url.searchParams.get('cart') === '1'}
  ratings={business.home.reviews.dishRatings}
>
  {#snippet dock()}<LiveOrderPill class="flex w-full justify-center" />{/snippet}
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
      accountHref={paths.account}
      signedIn={!!customer.user}
      storefront={config.storefront}
    />
  {/snippet}
</StoreMenuView>
