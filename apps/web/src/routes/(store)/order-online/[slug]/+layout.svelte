<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Alert } from '@ocopus/ui';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import SignInSheet from '$lib/store/SignInSheet.svelte';
  import AccountNoticeSheet from '$lib/store/AccountNoticeSheet.svelte';
  import AddressSheet from '$lib/store/AddressSheet.svelte';
  import { businessPaths, provideGuestBusiness } from '$lib/store/business.svelte';
  import { provideOnlineStore } from '$lib/store/context.svelte';
  import {
    browserStorage,
    fetchStoreConfig,
    fetchStoreHome,
    rememberGuestPlace,
  } from '@ocopus/client-core';
  import { customer, loadCustomer, storeClient } from '$lib/store/customer.svelte';
  import { m } from '@ocopus/i18n/messages';
  import type { LayoutData } from './$types';

  /**
   * Every page under `/<slug>` (CX2): the business (always) and, when it
   * takes orders online, the online store with its cart, shared by the
   * ordering page, the dish page and checkout. The pages that need ordering
   * (checkout) say so and link home when it's off; the home, the account,
   * menu and the dish page work either way. Each page writes its own title
   * and share tags (`StoreHead`).
   */
  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  // svelte-ignore state_referenced_locally
  const business = data.state === 'ok' && data.home ? provideGuestBusiness(data.home, data.home.business.slug || page.params.slug!) : null;
  // svelte-ignore state_referenced_locally
  const store =
    business && data.config && data.menu
      ? provideOnlineStore(business.slug, data.config, data.menu)
      : null;

  /**
   * Pages that only work while the business takes orders online. The
   * account works either way (CX3): it is the guest's, not the store's.
   */
  const NEEDS_ORDERING = new Set([
    '/(store)/order-online/[slug]/checkout',
    // The full-page cart (CX4).
    '/(store)/order-online/[slug]/cart',
  ]);
  const blocked = $derived(!store && NEEDS_ORDERING.has(page.route.id ?? ''));
  const paths = $derived(business ? businessPaths(business.slug) : null);

  let online = $state(true);

  // CX7: the "Deliver to" answer follows the cart's items total (minimum, free delivery).
  let lastSubtotal: number | null = null;
  let subtotalTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const sub = store?.cart.quote?.pricing.subtotal ?? null;
    if (!store || sub === null || sub === lastSubtotal) return;
    const first = lastSubtotal === null;
    lastSubtotal = sub;
    if (first) return;
    clearTimeout(subtotalTimer);
    subtotalTimer = setTimeout(() => void store.delivery.refresh(), 600);
  });

  onMount(() => {
    if (store && data.menu) {
      store.cart.init(data.menu);
      // CX7: the guest's saved delivery spot here (the chip, cart, checkout).
      store.delivery.init();
    }
    // The guest's session, for the header's account button on every
    // business page (CX3), whether or not the business takes orders online.
    if (!customer.resolved) void loadCustomer();
    // "Your places" on the hub (CX3): this browser opened this business.
    if (business) {
      rememberGuestPlace(browserStorage(), {
        slug: business.slug,
        name: business.home.business.name,
        logo: business.home.business.logo,
      });
    }
    // Open / closed is the server's (ONL-FR-09); re-read it so a tab left
    // open across opening time is right without a reload: the config when
    // the store is here (it carries the same state), else the home.
    const refresh = () => {
      if (store) {
        fetchStoreConfig(storeClient(), store.slug)
          .then((c) => {
            store.config = c;
            if (business) business.home = { ...business.home, store: { ...business.home.store, ...c.store } };
          })
          .catch(() => undefined);
      } else if (business) {
        fetchStoreHome(storeClient(), business.slug)
          .then((h) => (business.home = h))
          .catch(() => undefined);
      }
    };
    // The ordering pages re-read the config at once, as before CX2.
    if (store) refresh();
    const every = setInterval(refresh, 60_000);
    online = navigator.onLine;
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      clearInterval(every);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });
</script>

{#if !business || data.state !== 'ok'}
  <StoreUnavailable reason={data.state === 'ok' ? 'unreachable' : data.state} mode="online" />
{:else if blocked && paths}
  <StoreUnavailable
    reason={data.ordering === 'unreachable' ? 'unreachable' : 'disabled'}
    mode="online"
    home={{ href: paths.landing, label: m.store_back_to({ name: business.home.business.name }) }}
  />
{:else}
  {#if !online}
    <div class="sticky top-0 z-40">
      <Alert tone="warning" role="status" class="rounded-none border-x-0 border-t-0">
        {store ? m.store_offline_cart_saved() : m.store_offline_browse()}
      </Alert>
    </div>
  {/if}
  {@render children()}
  <SignInSheet
    bind:open={customer.signInOpen}
    reason={customer.signInReason}
    businessName={business.home.business.name}
    googleAvailable={true}
  />
  <AccountNoticeSheet />
  {#if store && store.config.orderTypes.includes('delivery')}
    <!-- CX7: "Deliver to" for the ordering page, the cart and checkout. -->
    <AddressSheet outlet={store.config.storefront.contact.map ?? null} />
  {/if}
{/if}
