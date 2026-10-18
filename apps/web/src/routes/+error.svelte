<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
      ? m.error_unreachable_title()
      : status === 404
        ? m.error_not_found_title()
        : status >= 500
          ? m.error_server_title()
          : m.error_other_title(),
  );
  const message = $derived(
    unreachable
      ? m.error_unreachable_body()
      : status === 404
        ? m.error_not_found_body()
        : status >= 500
          ? m.error_server_body_later()
          : (page.error?.message ?? m.error_try_again()),
  );
</script>

<svelte:head><title>{title}</title></svelte:head>

<StatusScreen
  code={unreachable ? null : status}
  icon={unreachable ? 'unreachable' : undefined}
  {title}
  {message}
>
  {#snippet actions()}
    {#if status !== 404}
      <Button onclick={() => location.reload()}>{m.common_retry()}</Button>
    {/if}
    <Button href="/" variant="outline">{m.common_home()}</Button>
  {/snippet}
</StatusScreen>
