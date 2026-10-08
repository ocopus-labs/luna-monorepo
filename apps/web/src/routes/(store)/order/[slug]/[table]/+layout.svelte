<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Alert } from '@ocopus/ui';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import { provideTableStore } from '$lib/store/context.svelte';
  import type { LayoutData } from './$types';

  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  // svelte-ignore state_referenced_locally
  const store =
    data.state === 'ok' && data.info && data.menu
      ? provideTableStore(
          data.info.business.slug || (page.params.slug ?? ''),
          page.params.table ?? '',
          data.tableToken ?? null,
          data.info,
          data.menu,
        )
      : null;

  let online = $state(true);

  onMount(() => {
    if (store && data.menu) store.cart.init(data.menu);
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
  {#if data.info}<title>{data.info.business.name} · Table {page.params.table}</title>{/if}
</svelte:head>

{#if !store || data.state !== 'ok'}
  <StoreUnavailable reason={data.state === 'ok' ? 'unreachable' : data.state} mode="table" />
{:else}
  {#if !online}
    <div class="sticky top-0 z-40">
      <Alert tone="warning" role="status" class="rounded-none border-x-0 border-t-0">
        You’re offline. Your cart is saved; ordering resumes when you’re back.
      </Alert>
    </div>
  {/if}
  {@render children()}
{/if}
