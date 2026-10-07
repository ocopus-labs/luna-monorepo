<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { Alert } from '@ocopus/ui';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import SignInSheet from '$lib/store/SignInSheet.svelte';
  import { provideOnlineStore } from '$lib/store/context.svelte';
  import { customer, loadCustomer } from '$lib/store/customer.svelte';
  import type { LayoutData } from './$types';

  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  // svelte-ignore state_referenced_locally
  const store =
    data.state === 'ok' && data.config && data.menu
      ? provideOnlineStore(data.config.business.slug, data.config, data.menu)
      : null;

  let online = $state(true);

  onMount(() => {
    if (store && data.menu) store.cart.init(data.menu);
    void loadCustomer();
    online = navigator.onLine;
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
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
{/if}
