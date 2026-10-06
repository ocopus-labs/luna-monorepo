<script lang="ts">
  import { browser } from '$app/environment';
  import {
    catalogKeys,
    deriveSteps,
    fetchCatalogCategories,
    fetchCatalogItems,
    fetchOnboarding,
    formatDate,
    stepProgress,
    visibleSteps,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, Progress, Skeleton } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * The business home (PRD 14 owns the analytics; until then this page is
   * the way in): setup progress while setup is unfinished (the one accent
   * panel), the menu at a glance, and an honest note where the day's figures
   * will appear. No zero-value tiles, no sample charts.
   */
  let { data }: PageProps = $props();
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const home = $derived(data.home);
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const today = $derived(business ? formatDate(new Date(), { timeZone: business.timezone }) : '');
  const client = browserStaffClient();
  const businessId = $derived(business?.id ?? '');

  const onboarding = createQuery(() => ({
    queryKey: ['biz', businessId, 'onboarding'] as const,
    queryFn: () => fetchOnboarding(client, businessId),
    enabled: browser && !!business && !!home?.setup,
  }));
  const steps = $derived.by(() => {
    const status = onboarding.data;
    if (!status || status.isComplete || !business) return null;
    const visible = visibleSteps(status.state.selectedFeatures ?? business.enabledFeatures);
    return deriveSteps(status.state, visible);
  });
  const progress = $derived(steps ? stepProgress(steps) : null);
  const remaining = $derived(
    steps ? steps.filter((s) => s.state !== 'done' && s.id !== 'launch').map((s) => s.label) : [],
  );

  const items = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, { limit: 1, offset: 0 }),
    queryFn: () => fetchCatalogItems(client, businessId, { limit: 1, offset: 0 }),
    enabled: browser && !!business && !!home?.menu,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
    enabled: browser && !!business && !!home?.menu,
  }));
  const menuLine = $derived.by(() => {
    if (!items.isSuccess || !categories.isSuccess) return null;
    const n = items.data.total;
    const c = categories.data.length;
    if (n === 0 && c === 0) return 'Nothing on the menu yet.';
    return `${n} ${n === 1 ? 'item' : 'items'} in ${c} ${c === 1 ? 'category' : 'categories'}`;
  });
</script>

<svelte:head><title>Home · {business?.name ?? ''}</title></svelte:head>

{#if business}
  <PageHeader title={business.name} lead={today} />

  <div class="flex flex-col gap-10">
    {#if steps && progress}
      <section
        aria-labelledby="setup-title"
        class="grid gap-6 rounded-2xl bg-accent-panel p-6 text-accent-panel-foreground sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end lg:gap-12"
      >
        <div class="flex flex-col gap-3">
          <h2 id="setup-title" class="text-xs font-medium text-accent-panel-foreground/75">
            Setup
          </h2>
          <p class="text-[2.5rem] leading-none font-semibold tracking-[-0.04em] tabular-nums">
            {progress.done}<span class="text-accent-panel-foreground/55"
              >&nbsp;of {progress.total}</span
            >
          </p>
          <p class="max-w-sm text-sm leading-6 text-accent-panel-foreground/80">
            {remaining.length > 0
              ? `Still to do: ${remaining.join(', ')}.`
              : 'Everything is in place. Launch when you are ready.'}
          </p>
        </div>
        <div class="flex flex-col gap-5">
          <Progress
            value={progress.done}
            max={progress.total}
            label="Setup progress"
            valueText={progress.label}
            inverse
            hatched
          />
          <div>
            <Button
              href="/business/setup?resume={encodeURIComponent(business.id)}"
              class="bg-accent-panel-foreground text-accent-panel hover:bg-accent-panel-foreground/90"
            >
              Continue setup <Icon name="arrow-right" />
            </Button>
          </div>
        </div>
      </section>
    {/if}

    {#if home?.menu}
      <section aria-labelledby="menu-title" class="flex flex-col gap-1 border-t pt-8">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="flex flex-col gap-1.5">
            <h2 id="menu-title" class="text-base font-semibold">Menu</h2>
            {#if items.isError || categories.isError}
              <p class="text-sm text-muted-foreground">
                Couldn't load the menu summary.
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto px-0"
                  onclick={() => {
                    void items.refetch();
                    void categories.refetch();
                  }}>Retry</Button
                >
              </p>
            {:else if menuLine === null}
              <Skeleton class="h-4 w-48" />
            {:else}
              <p class="text-sm text-muted-foreground tabular-nums">{menuLine}</p>
            {/if}
          </div>
          <Button variant="outline" href="{base}/menu/items">
            Open menu <Icon name="arrow-right" />
          </Button>
        </div>
      </section>
    {/if}

    <section aria-labelledby="today-title" class="flex flex-col gap-5 border-t pt-8">
      <div class="flex flex-col gap-1.5">
        <h2 id="today-title" class="text-base font-semibold">Today</h2>
        <p class="max-w-prose text-sm leading-6 text-muted-foreground">
          Sales, orders and the average bill for the day appear here once orders come in. Until then
          there is nothing to count, so we don't show zeros.
        </p>
      </div>
      <dl class="grid divide-y border-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {#each ['Sales', 'Orders', 'Average bill'] as label (label)}
          <div class="flex flex-col gap-2 py-5 sm:px-6 sm:first:pl-0">
            <dt class="text-xs font-medium text-muted-foreground">{label}</dt>
            <dd class="flex items-center gap-3">
              <span class="h-2 w-16 rounded-full hatch text-foreground/15" aria-hidden="true"
              ></span>
              <span class="text-sm text-muted-foreground">No orders yet</span>
            </dd>
          </div>
        {/each}
      </dl>
    </section>
  </div>
{/if}
