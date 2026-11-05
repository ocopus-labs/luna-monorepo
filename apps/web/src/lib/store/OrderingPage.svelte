<script lang="ts">
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Alert, SegmentedControl } from '@ocopus/ui';
  import {
    ApiError,
    fetchAccountOrders,
    reorder,
    reorderDiff,
    type AccountOrder,
    type MenuItem,
    type OnlineOrderType,
    type ReorderDiff,
  } from '@ocopus/client-core';
  import StoreMenuView from './StoreMenuView.svelte';
  import LiveOrderPill from './LiveOrderPill.svelte';
  import OrderAgainRow from './OrderAgainRow.svelte';
  import PointsLine from './PointsLine.svelte';
  import DeliverToChip from './DeliverToChip.svelte';
  import ReorderDialog from './ReorderDialog.svelte';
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
   * and `/<slug>/order` always. CX2 added the header's account button and
   * the rows linking to their dish pages; CX4 the "Order again" row, the
   * reorder diff and the cart pill to the full-page cart on phones.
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

  let reorderNote = $state<string | null>(null);

  /*
   * "Order again" (CX4, plan §4.4): a signed-in guest's last orders here,
   * completed ones, newest first. Null while loading (the row's skeleton).
   */
  let pastOrders = $state<AccountOrder[] | null | 'error'>([]);
  function loadPastOrders() {
    pastOrders = null;
    fetchAccountOrders(storeClient(), { slug, limit: 3, status: 'completed' })
      .then((r) => (pastOrders = r.orders))
      .catch(() => (pastOrders = 'error'));
  }
  $effect(() => {
    if (!customer.user) {
      pastOrders = [];
      return;
    }
    untrack(loadPastOrders);
  });

  /*
   * The reorder (ONL-FR-55, CX4): the API re-reads the order against today's
   * menu and prices; the diff says what changed. Nothing changed: straight
   * into the cart. Anything changed: the dialog first.
   */
  let reorderBusy = $state<string | null>(null);
  let diff = $state<ReorderDiff | null>(null);
  let diffOpen = $state(false);

  async function startReorder(orderId: string) {
    reorderBusy = orderId;
    reorderNote = null;
    try {
      const result = await reorder(storeClient(), orderId);
      // An order from another business never fills this cart.
      if (result.slug && result.slug !== slug) return;
      const next = reorderDiff(result, menu);
      if (next.clean) {
        reorderNote = applyReorder(cart, next);
      } else {
        diff = next;
        diffOpen = true;
      }
    } catch (err) {
      reorderNote = err instanceof ApiError ? toPresentedError(err).message : m.store_reorder_failed();
    } finally {
      reorderBusy = null;
    }
  }

  function confirmReorder() {
    if (diff) reorderNote = applyReorder(cart, diff);
    diffOpen = false;
  }

  /*
   * "Order again" from the hub, the account or the tracker (CX3, CX4):
   * `?reorder=<orderId>` runs the same reorder here, and the parameter is
   * dropped so a reload doesn't add the lines twice. Signed out: sign-in
   * first.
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
    void startReorder(id);
  });

  function surprise() {
    const pool = menu.categories.flatMap((c) => c.items).filter((i: MenuItem) => i.isAvailable);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) document.getElementById(`item-${pick.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const quickActions = $derived([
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
  brandSlug={business.home.brand ? slug : null}
  deliverySpot={store.delivery.spot?.pin ?? null}
  {dismissedAnnouncement}
  coverPriority
  account={{
    name: customer.user ? customer.user.name || customer.user.email || '' : null,
    href: paths.account,
    onSignIn: () => (customer.signInOpen = true),
  }}
  itemHref={(item) => paths.item(item.id)}
  cartOpenOnArrival={page.url.searchParams.get('cart') === '1'}
  cartHref={paths.cart}
  ratings={business.home.reviews.dishRatings}
>
  {#snippet dock()}<LiveOrderPill class="flex w-full justify-center" />{/snippet}
  {#snippet top()}
    <PointsLine {slug} name={config.business.name} class="-mt-1 mb-4" />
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
    {#if cart.cart.orderType === 'delivery' && config.orderTypes.includes('delivery')}
      <!-- CX7 (plan §6.1): where it goes, checked against the area before the cart. -->
      <DeliverToChip class="mb-6 {config.orderTypes.length > 1 ? '-mt-3' : ''}" />
    {/if}
    {#if reorderNote}
      <Alert tone="info" class="mb-6" role="status">{reorderNote}</Alert>
    {/if}
    {#if customer.user}
      <OrderAgainRow
        orders={pastOrders}
        busyId={reorderBusy}
        onReorder={(o) => startReorder(o.id)}
        onRetry={loadPastOrders}
      />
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

<ReorderDialog
  bind:open={diffOpen}
  {diff}
  businessName={config.business.name}
  currency={config.business.currency}
  onConfirm={confirmReorder}
/>
