<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { Alert } from '@ocopus/ui';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import SignInSheet from '$lib/store/SignInSheet.svelte';
  import AccountNoticeSheet from '$lib/store/AccountNoticeSheet.svelte';
  import { provideOnlineStore } from '$lib/store/context.svelte';
  import { fetchStoreConfig } from '@ocopus/client-core';
  import { customer, loadCustomer, storeClient } from '$lib/store/customer.svelte';
  import { cloudImageSrc } from '$lib/media/image';
  import { m } from '@ocopus/i18n/messages';
  import type { LayoutData } from './$types';

  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  // svelte-ignore state_referenced_locally
  const store =
    data.state === 'ok' && data.config && data.menu
      ? provideOnlineStore(data.config.business.slug, data.config, data.menu)
      : null;

  let online = $state(true);

  // Share previews (WhatsApp, Facebook; plan §7.1): the cover's share crop,
  // else the logo. The owner's text is only ever an attribute value.
  const share = $derived.by(() => {
    const c = data.config;
    if (!c) return null;
    const about = c.storefront.configured ? c.storefront.about : null;
    const description = about
      ? about.replace(/\s+/g, ' ').slice(0, 200)
      : m.store_share_description({ name: c.business.name });
    const image = c.storefront.cover
      ? cloudImageSrc(c.storefront.cover.url, 'og')
      : c.business.logo;
    return { title: c.business.name, description, image, cover: !!c.storefront.cover };
  });

  onMount(() => {
    if (store && data.menu) store.cart.init(data.menu);
    void loadCustomer();
    // Open / closed is the server's (ONL-FR-09); re-read it so a tab left
    // open across opening time is right without a reload.
    const refreshConfig = () => {
      if (!store) return;
      fetchStoreConfig(storeClient(), store.slug)
        .then((c) => (store.config = c))
        .catch(() => undefined);
    };
    refreshConfig();
    const every = setInterval(refreshConfig, 60_000);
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

<svelte:head>
  <meta name="robots" content="noindex" />
  {#if data.config}
    <title>{data.config.business.name} · Order online</title>
    <meta name="description" content={`Order from ${data.config.business.name}`} />
  {/if}
  {#if share}
    <meta property="og:type" content="website" />
    <meta property="og:title" content={share.title} />
    <meta property="og:description" content={share.description} />
    {#if share.image}
      <meta property="og:image" content={share.image} />
      {#if share.cover}
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
      {/if}
      <meta name="twitter:card" content={share.cover ? 'summary_large_image' : 'summary'} />
    {/if}
  {/if}
</svelte:head>

{#if !store || data.state !== 'ok'}
  <StoreUnavailable reason={data.state === 'ok' ? 'unreachable' : data.state} mode="online" />
{:else}
  {#if !online}
    <div class="sticky top-0 z-40">
      <Alert tone="warning" role="status" class="rounded-none border-x-0 border-t-0">
        You’re offline. Your cart is saved; ordering resumes when you’re back.
      </Alert>
    </div>
  {/if}
  {@render children()}
  <SignInSheet
    bind:open={customer.signInOpen}
    reason={customer.signInReason}
    businessName={store.config.business.name}
    googleAvailable={true}
  />
  <AccountNoticeSheet />
{/if}
