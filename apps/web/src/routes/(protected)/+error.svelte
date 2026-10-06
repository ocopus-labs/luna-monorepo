<script lang="ts">
  import ServerCrash from '@lucide/svelte/icons/server-crash';
  import { Button } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';

  // Staff variant (FND-FR-28): status, message, Retry and Dashboard. An
  // unreachable API keeps the URL and offers Retry (FND-FR-25).
  const unreachable = $derived(page.error?.kind === 'unreachable');
  const title = $derived(
    unreachable
      ? "Can't reach the server"
      : page.status === 404
        ? 'Page not found'
        : page.status === 403
          ? "You don't have access to this"
          : 'Something went wrong',
  );
  const message = $derived(
    unreachable
      ? 'Check your connection. Nothing was lost; try again in a moment.'
      : page.status >= 500
        ? 'Please try again.'
        : page.error?.message,
  );
  let retrying = $state(false);
</script>

<svelte:head><title>{title}</title></svelte:head>

<StatusScreen
  code={unreachable ? null : page.status}
  icon={unreachable ? ServerCrash : undefined}
  {title}
  {message}
>
  {#snippet actions()}
    {#if page.status !== 404}
      <Button
        loading={retrying}
        onclick={async () => {
          retrying = true;
          await invalidateAll();
          retrying = false;
        }}
      >
        Retry
      </Button>
    {/if}
    <Button href="/dashboard" variant="outline">Dashboard</Button>
  {/snippet}
</StatusScreen>
