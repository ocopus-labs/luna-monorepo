<script lang="ts">
  import { EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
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
  <title>Scan to order</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="flex min-h-dvh items-center justify-center bg-background px-6 py-16">
  <div class="w-full max-w-sm">
    {#if data.state === 'not-found'}
      <EmptyState
        icon="qr"
        title="This QR code isn’t in use"
        description="Ask the staff for help, or scan the code on your table again."
        level={2}
      />
    {:else}
      <ErrorState
        title={data.state === 'busy'
          ? 'Too many scans just now'
          : 'We can’t open the menu right now'}
        message={data.state === 'busy'
          ? 'Wait a few seconds and try again.'
          : 'Check your connection and try again.'}
        onRetry={retry}
        {retrying}
        level={2}
      />
    {/if}
  </div>
</main>
