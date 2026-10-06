<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Store from '@lucide/svelte/icons/store';
  import { Badge, Button, EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  let retrying = $state(false);
</script>

<svelte:head><title>Your businesses · {appName}</title></svelte:head>

<div class="min-h-dvh bg-background">
  <header class="flex h-16 items-center justify-between border-b px-4 sm:px-6">
    <Brand name={appName} />
    <UserMenu user={data.user} />
  </header>

  <main class="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-10 sm:px-6">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight text-foreground">
        Welcome, {data.user.name || data.user.email}
      </h1>
      <p class="mt-1 text-muted-foreground">Choose a business to open.</p>
    </div>

    {#if data.businesses === null}
      <ErrorState
        level={2}
        message={data.failure ?? "Couldn't load your businesses."}
        {retrying}
        onRetry={async () => {
          retrying = true;
          await invalidateAll();
          retrying = false;
        }}
      />
    {:else if data.businesses.length === 0}
      <EmptyState
        level={2}
        icon={Store}
        title="No business yet"
        description="Set up your restaurant to start taking orders."
      >
        {#snippet actions()}
          <Button href="/business/setup">Set up a business</Button>
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="flex flex-col gap-3">
        {#each data.businesses as business (business.id)}
          <li>
            <a
              href="{tenantBase(business.type, business.slug)}/dashboard"
              class="flex min-h-16 items-center gap-4 rounded-xl border bg-card px-4 py-3 shadow-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span
                class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent font-semibold text-accent-foreground"
                aria-hidden="true">{business.name.charAt(0)}</span
              >
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium text-foreground">{business.name}</span>
                <span class="block truncate text-sm text-muted-foreground">/{business.slug}</span>
              </span>
              {#if business.status !== 'active'}
                <Badge tone="warning">{business.status}</Badge>
              {/if}
              <ChevronRight class="size-5 text-muted-foreground" aria-hidden="true" />
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </main>
</div>
