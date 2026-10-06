<script lang="ts">
  import ServerCrash from '@lucide/svelte/icons/server-crash';
  import { page } from '$app/state';
  import { Button } from '@ocopus/ui';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';

  // Root boundary (FND-FR-28): a friendly message with the status class and
  // Retry, never a stack or a raw 5xx message. It also catches failures of the
  // route-group layouts themselves, e.g. the staff session check when the API
  // can't be reached, which keeps the URL and offers Retry (FND-FR-25).
  const status = $derived(page.status);
  const unreachable = $derived(page.error?.kind === 'unreachable');
  const title = $derived(
    unreachable
      ? "Can't reach the server"
      : status === 404
        ? "We can't find that page"
        : status >= 500
          ? 'Something went wrong'
          : "That didn't work",
  );
  const message = $derived(
    unreachable
      ? 'Check your connection. Nothing was lost; try again in a moment.'
      : status === 404
        ? 'Check the address, or start again from the home page.'
        : status >= 500
          ? 'Please try again in a moment.'
          : (page.error?.message ?? 'Please try again.'),
  );
</script>

<svelte:head><title>{title}</title></svelte:head>

<StatusScreen
  code={unreachable ? null : status}
  icon={unreachable ? ServerCrash : undefined}
  {title}
  {message}
>
  {#snippet actions()}
    {#if status !== 404}
      <Button onclick={() => location.reload()}>Retry</Button>
    {/if}
    <Button href="/" variant="outline">Home</Button>
  {/snippet}
</StatusScreen>
