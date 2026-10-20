<script lang="ts">
  import '$lib/store/guest-fonts.css';
  import { onMount } from 'svelte';
  import { EMPTY_CART, type Cart } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { CartState } from '$lib/store/cart-state.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import StoreMenuView from '$lib/store/StoreMenuView.svelte';
  import StoreHomeView from '$lib/store/StoreHomeView.svelte';
  import { pickFeatured } from '$lib/store/featured';
  import { syncGuestRoot } from '$lib/store/guest-theme';
  import {
    PREVIEW_READY,
    parsePreviewMessage,
    type PreviewPayload,
  } from '$lib/settings/guest/preview-protocol';

  /**
   * Settings › Guest pages' preview frame (GC3, guest-customization-plan
   * §7.2): the real guest menu components, at the frame's own width so the
   * guest breakpoints apply, wearing the draft the settings screen posts.
   * It fetches nothing and saves nothing; the content is inert (it can be
   * scrolled, not used). Only a message from the parent window on this
   * origin is read.
   */
  let payload = $state<PreviewPayload | null>(null);

  // An empty cart that is never priced or kept (no quote call, no storage).
  const memory = {
    read: (): Cart => EMPTY_CART,
    write: () => undefined,
    clear: () => undefined,
  };
  const carts = {
    online: new CartState({ mode: 'online', slug: 'preview', store: memory }),
    table: new CartState({ mode: 'table', slug: 'preview', store: memory }),
  };

  onMount(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== window.parent) return;
      const next = parsePreviewMessage(event.data);
      if (next) payload = next;
    };
    window.addEventListener('message', onMessage);
    if (window.parent !== window) window.parent.postMessage({ type: PREVIEW_READY }, location.origin);
    return () => window.removeEventListener('message', onMessage);
  });

  // The page wears the draft's palette, accent, heading font and the
  // preview's light/dark choice (a forced mode wins, as on the guest page).
  $effect(() => {
    if (!payload) return;
    const root = document.documentElement;
    const theme = payload.storefront.theme;
    root.dataset.palette = payload.palette;
    const mode = theme.mode === 'auto' ? (payload.dark ? 'dark' : 'light') : theme.mode;
    syncGuestRoot(root, { mode, font: theme.font, accent: theme.accent }, () => mode === 'dark');
  });

  const noop = () => undefined;
</script>

<svelte:head>
  <meta name="robots" content="noindex" />
</svelte:head>

{#if payload}
  {@const p = payload}
  <div inert data-testid="guest-preview-page" data-surface={p.page === 'home' ? 'home' : p.surface}>
    {#if p.page === 'home'}
      {@const dishes = pickFeatured(p.menu, p.storefront)}
      <StoreHomeView
        name={p.name}
        logo={p.logo}
        status={{ text: p.status, tone: 'open' }}
        storefront={p.storefront}
        hours={p.hours}
        timeZone={p.timeZone}
        currency={p.currency}
        actions={p.homeActions}
        orderTypes={m.settings_guest_preview_order_types()}
        orderHref="#"
        menuHref="#"
        featured={dishes.items}
        featuredTitle={dishes.owners ? (p.storefront.featured?.title ?? undefined) : m.store_recommended_title()}
        itemHref={() => '#'}
      />
    {:else}
    {#key p.surface}
      <StoreMenuView
        menu={p.menu}
        cart={carts[p.surface]}
        currency={p.currency}
        name={p.name}
        logo={p.logo}
        status={p.status}
        tone={p.surface === 'online' ? 'open' : 'none'}
        checkoutLabel={m.settings_guest_preview_checkout()}
        onCheckout={noop}
        quickActions={p.surface === 'online' && p.storefront.quickActions
          ? [{ id: 'surprise', label: m.settings_guest_preview_surprise(), icon: 'surprise', onSelect: noop }]
          : []}
        storefront={p.storefront}
        hours={p.hours}
        timeZone={p.timeZone}
        coverPriority={p.surface === 'online'}
      >
        {#snippet footer()}
          <StoreFooter
            name={p.name}
            accountHref={p.surface === 'online' ? '#' : undefined}
            storefront={p.storefront}
          />
        {/snippet}
      </StoreMenuView>
    {/key}
    {/if}
  </div>
{/if}
