<script lang="ts">
  import { Button, EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';

  /**
   * A store page that can't show its menu says why (ONL-FR-01, -41): not
   * found, ordering switched off, not taking orders, or can't reach us. Never
   * a blank menu for an error.
   */
  interface Props {
    reason: 'not-found' | 'disabled' | 'suspended' | 'unreachable';
    mode: 'online' | 'table';
  }

  let { reason, mode }: Props = $props();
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

<main class="flex min-h-dvh items-center justify-center bg-background px-6 py-16">
  <div class="w-full max-w-sm">
    {#if reason === 'unreachable'}
      <ErrorState
        title="We can’t reach the restaurant right now"
        message="Check your connection and try again."
        onRetry={retry}
        {retrying}
        level={2}
      />
    {:else if reason === 'not-found'}
      <EmptyState
        icon="not-found"
        title="We couldn’t find this restaurant"
        description="The link may be wrong or out of date."
        level={2}
      />
    {:else if reason === 'disabled'}
      <EmptyState
        icon="store"
        title={mode === 'table'
          ? 'Ordering from the table isn’t available here'
          : 'Online ordering isn’t available right now'}
        description={mode === 'table'
          ? 'Please order with the staff.'
          : 'You can still visit or call the restaurant.'}
        level={2}
      />
    {:else}
      <EmptyState
        icon="forbidden"
        title="This restaurant isn’t taking orders"
        description="Please try again later."
        level={2}
      >
        {#snippet actions()}
          <Button variant="outline" onclick={retry}>Try again</Button>
        {/snippet}
      </EmptyState>
    {/if}
  </div>
</main>
