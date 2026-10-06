<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Plus from '@lucide/svelte/icons/plus';
  import {
    BUSINESS_TYPE_CONFIG,
    ONBOARDING_STEP_IDS,
    ONBOARDING_STEP_LABELS,
    type BusinessType,
  } from '@ocopus/domain';
  import { resumeSummary } from '@ocopus/client-core';
  import { Badge, Button, ErrorState, Progress } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  let retrying = $state(false);

  const typeLabel = (type: string) =>
    BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type.replace(/_/g, ' ');

  const incomplete = $derived(data.incomplete.ok ? data.incomplete.data : []);
  const incompleteIds = $derived(new Set(incomplete.map((b) => b.id)));
  const businesses = $derived(data.businesses.ok ? data.businesses.data : null);
  const isEmpty = $derived(
    data.businesses.ok &&
      data.businesses.data.length === 0 &&
      data.incomplete.ok &&
      incomplete.length === 0,
  );

  async function retry() {
    retrying = true;
    await invalidate('account:businesses');
    retrying = false;
  }

  const SETUP_OUTLINE: Record<string, string> = {
    essentials: 'Name, type, address and contact',
    features: 'Pick what you will use, like tables or a kitchen screen',
    catalog: 'Start from a template, a spreadsheet or add items by hand',
    tables: 'Create your tables in one go',
    payment: 'Payment methods, UPI and GST',
    launch: 'Check what is left and open your business',
  };
</script>

<svelte:head><title>Businesses · {appName}</title></svelte:head>

<div class="min-h-dvh bg-background">
  <header class="border-b bg-card/60">
    <div class="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
      <a href="/dashboard" class="-m-1 rounded-lg p-1" aria-label="{appName}, all businesses">
        <Brand name={appName} />
      </a>
      <UserMenu user={data.user} />
    </div>
  </header>

  <main class="mx-auto flex max-w-5xl flex-col gap-10 px-4 py-8 sm:px-6 sm:py-12">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <h1 class="text-2xl font-semibold tracking-tight text-foreground">Businesses</h1>
        <p class="text-sm text-muted-foreground">
          {#if isEmpty}
            You don't have a business yet.
          {:else}
            Open a business, or pick up a setup where you left it.
          {/if}
        </p>
      </div>
      {#if !isEmpty && businesses}
        <Button href="/business/setup" variant="outline"><Plus /> New business</Button>
      {/if}
    </div>

    {#if isEmpty}
      <section
        aria-labelledby="first-business"
        class="grid gap-8 rounded-2xl border bg-card p-6 shadow-xs sm:p-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-12"
      >
        <div class="flex flex-col items-start gap-4">
          <h2 id="first-business" class="text-xl font-semibold tracking-tight text-foreground">
            Create your first business
          </h2>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Setup takes about 10 minutes. Stop at any step and pick it up later, on this device or
            any other.
          </p>
          <Button href="/business/setup" class="mt-2">Create a business <ArrowRight /></Button>
        </div>
        <ol class="flex flex-col gap-4 border-t pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-10">
          {#each ONBOARDING_STEP_IDS as id, i (id)}
            <li class="flex gap-3">
              <span
                class="mt-px flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold text-muted-foreground tabular-nums"
                aria-hidden="true">{i + 1}</span
              >
              <span class="flex flex-col">
                <span class="text-sm font-medium text-foreground">{ONBOARDING_STEP_LABELS[id]}</span
                >
                <span class="text-sm text-muted-foreground">{SETUP_OUTLINE[id]}</span>
              </span>
            </li>
          {/each}
        </ol>
      </section>
    {/if}

    {#if !data.incomplete.ok}
      <section aria-labelledby="resume-heading" class="flex flex-col gap-4">
        <h2 id="resume-heading" class="text-base font-semibold text-foreground">
          Finish setting up
        </h2>
        <ErrorState
          level={3}
          title="Couldn't load setups in progress"
          message={data.incomplete.message}
          {retrying}
          onRetry={retry}
        />
      </section>
    {:else if incomplete.length > 0}
      <section aria-labelledby="resume-heading" class="flex flex-col gap-4">
        <h2 id="resume-heading" class="text-base font-semibold text-foreground">
          Finish setting up
        </h2>
        <ul class="grid gap-4 md:grid-cols-2">
          {#each incomplete as item (item.id)}
            {@const summary = resumeSummary(item.state)}
            <li class="flex flex-col gap-4 rounded-xl border bg-card p-5 shadow-xs">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <h3 class="truncate text-base font-semibold text-foreground">{item.name}</h3>
                  <p class="text-sm text-muted-foreground">{typeLabel(item.type)}</p>
                </div>
                <Badge tone="warning">Setup in progress</Badge>
              </div>
              {#if summary.progress}
                <div class="flex flex-col gap-2">
                  <div class="flex items-baseline justify-between gap-2 text-sm">
                    <span class="font-medium text-foreground tabular-nums"
                      >{summary.progress.label}</span
                    >
                    <span class="text-muted-foreground">Next: {summary.currentLabel}</span>
                  </div>
                  <Progress
                    value={summary.progress.done}
                    max={summary.progress.total}
                    label="{item.name} setup"
                    valueText={summary.progress.label}
                  />
                </div>
              {:else}
                <p class="text-sm text-foreground">
                  At: <span class="font-medium">{summary.currentLabel}</span>
                </p>
              {/if}
              {#if summary.skippedLabels.length}
                <p class="text-sm text-muted-foreground">
                  Skipped: {summary.skippedLabels.join(', ')}
                </p>
              {/if}
              <div class="mt-auto flex justify-end">
                <Button href="/business/setup?resume={encodeURIComponent(item.id)}">
                  Continue setup <ArrowRight />
                </Button>
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if !data.businesses.ok}
      <section aria-labelledby="list-heading" class="flex flex-col gap-4">
        <h2 id="list-heading" class="text-base font-semibold text-foreground">Your businesses</h2>
        <ErrorState
          level={3}
          title="Couldn't load your businesses"
          message={data.businesses.message}
          {retrying}
          onRetry={retry}
        />
      </section>
    {:else if businesses && businesses.length > 0}
      <section aria-labelledby="list-heading" class="flex flex-col gap-4">
        <h2 id="list-heading" class="text-base font-semibold text-foreground">Your businesses</h2>
        <ul class="divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
          {#each businesses as business (business.id)}
            <li>
              <a
                href="{tenantBase(business.type, business.slug)}/dashboard"
                class="flex min-h-16 items-center gap-4 px-4 py-3 transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span
                  class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-accent-foreground"
                  aria-hidden="true">{business.name.charAt(0).toUpperCase()}</span
                >
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-medium text-foreground">{business.name}</span>
                  <span class="block truncate text-sm text-muted-foreground"
                    >{typeLabel(business.type)}</span
                  >
                </span>
                {#if incompleteIds.has(business.id)}
                  <Badge tone="warning" class="hidden sm:inline-flex">Setup in progress</Badge>
                {:else if business.status !== 'active'}
                  <Badge tone="warning"
                    >{business.status === 'suspended' ? 'Suspended' : business.status}</Badge
                  >
                {/if}
                <ChevronRight class="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </main>
</div>
