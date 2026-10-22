<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { Button, EmptyState, Icon, SegmentedControl, Skeleton } from '@ocopus/ui';
  import type { OnlineOrderType } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import BillRows from '$lib/store/BillRows.svelte';
  import CartLines from '$lib/store/CartLines.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import { businessPaths, guestBusiness } from '$lib/store/business.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { money } from '$lib/store/customer.svelte';

  /**
   * `/<slug>/cart` (consumer-pages-plan v2 §5.1, CX4): the cart as its own
   * page on phones, where a sheet over the menu is cramped. The cart pill
   * opens it below 1024 px; from there the ordering page keeps its rail.
   * Lines with steppers, the bill from the server quote only, the order type,
   * and one thumb-zone button to checkout. The layout restores the saved
   * cart on mount, so the lines render after hydration (a skeleton before).
   * Ordering off: the layout shows "not taking orders" with a way home.
   */
  const store = onlineStore();
  const business = guestBusiness();
  const paths = $derived(businessPaths(store.slug));
  const config = $derived(store.config);
  const cart = store.cart;

  const status = $derived(storeStatus(config.store, config.business.timezone, config.estimatedPrepTime));
  const closed = $derived(!config.store.isOpen);
  const currency = $derived(config.business.currency);

  // The layout's onMount (after this one) restores the saved cart.
  let ready = $state(false);
  onMount(() => {
    void tick().then(() => (ready = true));
  });

  const total = $derived(
    cart.quote
      ? money(cart.quote.pricing.total, currency)
      : m.store_plus_taxes({ amount: money(cart.roughSubtotal, currency) }),
  );

  const typeOptions = $derived(
    config.orderTypes.map((t) => ({
      value: t,
      label: t === 'delivery' ? m.store_type_delivery() : m.store_type_takeaway(),
      icon: t === 'delivery' ? ('delivery' as const) : ('takeaway' as const),
    })),
  );
</script>

<svelte:head>
  <title>{m.store_cart_page_title({ name: config.business.name })}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={config.business.name}
    logo={config.business.logo ?? business.home.business.logo}
    back={{ href: paths.order, label: m.store_back_to({ name: config.business.name }) }}
    subtitle={status.text}
  />

  <main class="mx-auto w-full max-w-[36rem] px-5 pt-6 pb-40">
    <h1 class="font-heading text-[1.75rem] leading-tight font-semibold tracking-[-0.02em]">
      {m.store_rail_your_order()}
    </h1>

    {#if !ready}
      <div class="mt-6 flex flex-col gap-5" role="status" aria-busy="true" aria-label={m.common_loading()}>
        {#each [0, 1] as i (i)}
          <div class="flex items-start gap-3">
            <Skeleton class="mt-1 size-4 rounded-sm" />
            <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-44" /><Skeleton class="h-3.5 w-28" /></div>
            <Skeleton class="h-4 w-14" />
          </div>
        {/each}
        <Skeleton class="mt-4 h-24 w-full rounded-2xl" />
      </div>
    {:else if cart.count === 0}
      <div class="mt-10">
        <EmptyState icon="cart" title={m.store_cart_empty()} description={m.store_cart_empty_menu()} level={2}>
          {#snippet actions()}
            <Button class="rounded-full" href={paths.order}>{m.store_cart_browse_menu()}</Button>
          {/snippet}
        </EmptyState>
      </div>
    {:else}
      {#if config.orderTypes.length > 1}
        <SegmentedControl
          value={cart.cart.orderType ?? config.orderTypes[0]}
          options={typeOptions}
          block
          size="touch"
          class="mt-5"
          aria-label={m.store_cart_order_type()}
          onValueChange={(v) => cart.setOrderType(v as OnlineOrderType)}
        />
      {/if}

      <section class="mt-4" aria-label={m.store_cart_items()}>
        <CartLines {cart} {currency} />
      </section>

      <Button
        variant="ghost"
        href={paths.order}
        class="-mx-2 mt-1 h-12 justify-start gap-2 rounded-xl px-2 text-[0.9375rem] font-medium"
        data-testid="cart-add-more"
      >
        <Icon name="plus" size={20} />
        {m.store_cart_add_more()}
      </Button>

      <div class="mt-4 border-t border-border pt-5">
        <BillRows
          quote={cart.quote}
          status={cart.quoteStatus}
          error={cart.quoteError}
          {currency}
          showDelivery={cart.cart.orderType === 'delivery'}
          onRetry={() => cart.requestQuote(0)}
        />
      </div>
    {/if}
  </main>

  {#if ready && cart.count > 0}
    <div
      class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/80"
    >
      <div class="mx-auto w-full max-w-[36rem]">
        {#if closed}
          <p class="mb-2 text-sm text-muted-foreground" role="status">{m.store_closed_browse()}</p>
        {/if}
        <Button
          size="touch"
          class="h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
          disabled={closed || cart.hasProblems}
          onclick={() => goto(paths.checkout)}
          data-testid="cart-checkout"
        >
          <span class="font-semibold">{closed ? (status.closedLabel ?? m.store_closed()) : m.store_check_out()}</span>
          <span class="tabular-nums">{total}</span>
        </Button>
      </div>
    </div>
  {/if}
</div>
