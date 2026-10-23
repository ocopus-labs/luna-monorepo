<script lang="ts">
  import { EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import HubLink from '$lib/store/HubLink.svelte';
  import type { PageProps } from './$types';

  /**
   * A printed table code that didn't open a menu (PR D1). Found codes never
   * render: the load redirects to the table's menu.
   */
  let { data }: PageProps = $props();
  let retrying = $state(false);

  async function retry() {
    retrying = true;
    try {
      await invalidateAll();
    } finally {
      retrying = false;
    }
  }
</script>

<svelte:head>
  <title>{m.store_code_title()}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="flex min-h-dvh items-center justify-center bg-background px-6 py-16">
  <div class="w-full max-w-sm">
    {#if data.state === 'not-found'}
      <EmptyState
        icon="qr"
        title={m.store_code_not_found_title()}
        description={m.store_code_not_found_body()}
        level={2}
      >
        {#snippet actions()}<HubLink />{/snippet}
      </EmptyState>
    {:else}
      <ErrorState
        title={data.state === 'busy' ? m.store_code_busy_title() : m.store_code_failed_title()}
        message={data.state === 'busy' ? m.store_code_busy_body() : m.store_check_connection()}
        onRetry={retry}
        {retrying}
        level={2}
      />
    {/if}
  </div>
</main>
