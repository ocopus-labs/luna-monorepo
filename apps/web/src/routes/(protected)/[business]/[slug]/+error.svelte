<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';

  // Rendered inside the tenant shell, so the nav stays usable (FND-FR-28).
  let retrying = $state(false);
  const base = $derived(`/${page.params.business}/${page.params.slug}`);
</script>

<div class="mx-auto flex max-w-2xl flex-col gap-6 py-10">
  <h1 class="sr-only">{m.error_page_heading({ status: page.status })}</h1>
  {#if page.status === 404}
    <EmptyState
      level={2}
      icon="not-found"
      title={m.error_page_not_found_title()}
      description={page.error?.message ?? m.error_page_missing()}
    >
      {#snippet actions()}<Button href="{base}/dashboard" variant="outline"
          >{m.error_back_to_dashboard()}</Button
        >{/snippet}
    </EmptyState>
  {:else}
    <ErrorState
      level={2}
      title={page.status === 403 ? m.error_forbidden_title() : m.error_server_title()}
      message={page.status >= 500
        ? m.error_try_again()
        : (page.error?.message ?? m.error_try_again())}
      {retrying}
      onRetry={async () => {
        retrying = true;
        await invalidateAll();
        retrying = false;
      }}
    />
  {/if}
</div>
