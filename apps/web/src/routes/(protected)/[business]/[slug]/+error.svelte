<script lang="ts">
  import { Button, EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import FileQuestion from '@lucide/svelte/icons/file-question';

  // Rendered inside the tenant shell, so the nav stays usable (FND-FR-28).
  let retrying = $state(false);
  const base = $derived(`/${page.params.business}/${page.params.slug}`);
</script>

<div class="mx-auto flex max-w-2xl flex-col gap-6 py-10">
  <h1 class="sr-only">Error {page.status}</h1>
  {#if page.status === 404}
    <EmptyState
      level={2}
      icon={FileQuestion}
      title="Page not found"
      description={page.error?.message ?? "This page doesn't exist."}
    >
      {#snippet actions()}<Button href="{base}/dashboard" variant="outline"
          >Back to dashboard</Button
        >{/snippet}
    </EmptyState>
  {:else}
    <ErrorState
      level={2}
      title={page.status === 403 ? "You don't have access to this" : 'Something went wrong'}
      message={page.status >= 500
        ? 'Please try again.'
        : (page.error?.message ?? 'Please try again.')}
      {retrying}
      onRetry={async () => {
        retrying = true;
        await invalidateAll();
        retrying = false;
      }}
    />
  {/if}
</div>
