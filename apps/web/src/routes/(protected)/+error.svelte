<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';

  // Staff variant (FND-FR-28): status, message, Retry and Dashboard. An
  // unreachable API keeps the URL and offers Retry (FND-FR-25).
  const unreachable = $derived(page.error?.kind === 'unreachable');
  const title = $derived(
    unreachable
      ? m.error_unreachable_title()
      : page.status === 404
        ? m.error_page_not_found_title()
        : page.status === 403
          ? m.error_forbidden_title()
          : m.error_server_title(),
  );
  const message = $derived(
    unreachable
      ? m.error_unreachable_body()
      : page.status >= 500
        ? m.error_try_again()
        : page.error?.message,
  );
  let retrying = $state(false);
</script>

<svelte:head><title>{title}</title></svelte:head>

<StatusScreen
  code={unreachable ? null : page.status}
  icon={unreachable ? 'unreachable' : undefined}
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
        {m.common_retry()}
      </Button>
    {/if}
    <Button href="/dashboard" variant="outline">{m.nav_dashboard()}</Button>
  {/snippet}
</StatusScreen>
