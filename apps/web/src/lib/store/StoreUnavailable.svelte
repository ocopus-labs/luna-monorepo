<script lang="ts">
  import { Button, EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import HubLink from '$lib/store/HubLink.svelte';

  /**
   * A store page that can't show its menu says why (ONL-FR-01, -41): not
   * found, ordering switched off, not taking orders, or can't reach us. Never
   * a blank menu for an error.
   */
  interface Props {
    reason: 'not-found' | 'disabled' | 'suspended' | 'unreachable';
    mode: 'online' | 'table';
    /**
     * The business's home (CX2): a page that needs online ordering, reached
     * while it's off or out of reach, offers the way back instead of ending.
     */
    home?: { href: string; label: string };
  }

  let { reason, mode, home }: Props = $props();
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

<svelte:head><meta name="robots" content="noindex" /></svelte:head>

{#snippet homeAction()}
  {#if home}<Button variant="outline" href={home.href}>{home.label}</Button>{/if}
{/snippet}

<main
  class="flex min-h-dvh items-center justify-center bg-background px-6 py-16"
  data-testid="store-unavailable"
  data-reason={reason}
>
  <div class="w-full max-w-sm">
    {#if reason === 'unreachable'}
      <ErrorState
        title={m.store_unavailable_unreachable_title()}
        message={m.store_check_connection()}
        onRetry={retry}
        {retrying}
        level={2}
        actions={home ? homeAction : undefined}
      />
    {:else if reason === 'not-found'}
      <EmptyState
        icon="not-found"
        title={m.store_unavailable_not_found_title()}
        description={m.store_unavailable_not_found_body()}
        level={2}
      >
        {#snippet actions()}<HubLink />{/snippet}
      </EmptyState>
    {:else if reason === 'disabled'}
      <EmptyState
        icon="store"
        title={mode === 'table'
          ? m.store_unavailable_table_off_title()
          : m.store_unavailable_online_off_title()}
        description={mode === 'table'
          ? m.store_unavailable_table_off_body()
          : m.store_unavailable_online_off_body()}
        level={2}
        actions={home ? homeAction : undefined}
      />
    {:else}
      <EmptyState
        icon="forbidden"
        title={m.store_unavailable_suspended_title()}
        description={m.store_unavailable_suspended_body()}
        level={2}
      >
        {#snippet actions()}
          <Button variant="outline" onclick={retry}>{m.common_try_again()}</Button>
        {/snippet}
      </EmptyState>
    {/if}
  </div>
</main>
