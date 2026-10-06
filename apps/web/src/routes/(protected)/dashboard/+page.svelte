<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    BUSINESS_TYPE_CONFIG,
    ONBOARDING_STEP_IDS,
    ONBOARDING_STEP_LABELS,
    type BusinessType,
  } from '@ocopus/domain';
  import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain';
  import { resumeSummary } from '@ocopus/client-core';
  import { Badge, Button, ErrorState, Progress } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import AppFrame from '$lib/shell/AppFrame.svelte';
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
  const businesses = $derived(data.businesses.ok ? data.businesses.data : null);
  const isEmpty = $derived(
    data.businesses.ok &&
      data.businesses.data.length === 0 &&
      data.incomplete.ok &&
      incomplete.length === 0,
  );

  /**
   * One list (ONB-FR-30 content, placed in the business list): a business
   * whose setup isn't finished shows its progress and Continue instead of a
   * drill-in; setups the list didn't return still appear.
   */
  const rows = $derived.by(() => {
    const listed = (businesses ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      type: b.type,
      status: b.status,
      palette: b.palette ?? DEFAULT_BUSINESS_PALETTE,
      setup: incomplete.find((i) => i.id === b.id) ?? null,
    }));
    const extra = incomplete
      .filter((i) => !listed.some((b) => b.id === i.id))
      .map((i) => ({
        id: i.id,
        name: i.name,
        slug: i.slug,
        type: i.type,
        status: 'active',
        palette: DEFAULT_BUSINESS_PALETTE,
        setup: i,
      }));
    return [...extra, ...listed].sort((a, b) => Number(!!b.setup) - Number(!!a.setup));
  });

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

<!-- The monogram wears the business's own palette, as a small swatch. -->
{#snippet monogram(name: string, palette: string)}
  <span
    data-palette={palette}
    class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-panel text-sm font-semibold text-accent-panel-foreground"
    aria-hidden="true">{name.charAt(0).toUpperCase()}</span
  >
{/snippet}

<AppFrame>
  <header class="border-b">
    <div class="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
      <a href="/dashboard" class="-m-1 rounded-lg p-1" aria-label="{appName}, all businesses">
        <Brand name={appName} />
      </a>
      <UserMenu user={data.user} />
    </div>
  </header>

  <main class="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:px-6 sm:py-10">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <h1 class="text-[2rem] leading-tight font-semibold tracking-[-0.03em] text-foreground">
          Businesses
        </h1>
        <p class="text-sm text-muted-foreground">
          {#if isEmpty}
            You don't have a business yet.
          {:else}
            Open a business, or pick up a setup where you left it.
          {/if}
        </p>
      </div>
      {#if !isEmpty && businesses}
        <Button href="/business/setup" variant="outline"><Icon name="plus" /> New business</Button>
      {/if}
    </div>

    {#if isEmpty}
      <section
        aria-labelledby="first-business"
        class="grid gap-8 border-t pt-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-12"
      >
        <div class="flex flex-col items-start gap-4">
          <h2 id="first-business" class="text-xl font-semibold tracking-tight text-foreground">
            Create your first business
          </h2>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Setup takes about 10 minutes. Stop at any step and pick it up later, on this device or
            any other.
          </p>
          <Button href="/business/setup" class="mt-2"
            >Create a business <Icon name="arrow-right" /></Button
          >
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
      <ErrorState
        level={2}
        title="Couldn't load setups in progress"
        message={data.incomplete.message}
        {retrying}
        onRetry={retry}
      />
    {/if}

    {#if !data.businesses.ok}
      <ErrorState
        level={2}
        title="Couldn't load your businesses"
        message={data.businesses.message}
        {retrying}
        onRetry={retry}
      />
    {/if}

    {#if rows.length > 0}
      <section aria-labelledby="list-heading" class="flex flex-col gap-3">
        <h2 id="list-heading" class="text-sm font-medium text-muted-foreground">
          {rows.length === 1 ? 'Your business' : `Your businesses · ${rows.length}`}
        </h2>
        <ul class="flex flex-col divide-y border-y">
          {#each rows as row (row.id)}
            <li>
              {#if row.setup}
                {@const summary = resumeSummary(row.setup.state)}
                <div
                  class="grid items-center gap-x-6 gap-y-3 py-4 sm:grid-cols-[minmax(0,1fr)_17rem_auto]"
                >
                  <div class="flex min-w-0 items-center gap-4">
                    {@render monogram(row.name, row.palette)}
                    <div class="min-w-0">
                      <p class="truncate text-sm font-medium text-foreground">{row.name}</p>
                      <p class="truncate text-sm text-muted-foreground">
                        {typeLabel(row.type)}<span class="px-1" aria-hidden="true">·</span><span
                          class="text-warning-soft-foreground">Setup in progress</span
                        >{#if summary.skippedLabels.length}<span class="px-1" aria-hidden="true"
                            >·</span
                          >Skipped: {summary.skippedLabels.join(', ')}{/if}
                      </p>
                    </div>
                  </div>
                  {#if summary.progress}
                    <div class="flex flex-col gap-1.5">
                      <p class="flex min-w-0 items-baseline gap-1.5 text-xs">
                        <span
                          class="shrink-0 font-medium whitespace-nowrap text-foreground tabular-nums"
                          >{summary.progress.done} of {summary.progress.total} steps</span
                        >
                        <span class="text-muted-foreground" aria-hidden="true">·</span>
                        <span
                          class="min-w-0 truncate text-muted-foreground"
                          title="Next: {summary.currentLabel}">Next: {summary.currentLabel}</span
                        >
                      </p>
                      <Progress
                        hatched
                        value={summary.progress.done}
                        max={summary.progress.total}
                        label="{row.name} setup"
                        valueText={summary.progress.label}
                      />
                    </div>
                  {:else}
                    <p class="text-sm text-foreground">
                      At: <span class="font-medium">{summary.currentLabel}</span>
                    </p>
                  {/if}
                  <Button
                    class="justify-self-start sm:justify-self-end"
                    href="/business/setup?resume={encodeURIComponent(row.id)}"
                  >
                    Continue setup <Icon name="arrow-right" />
                  </Button>
                </div>
              {:else}
                <a
                  href="{tenantBase(row.type, row.slug)}/dashboard"
                  class="-mx-3 flex min-h-16 items-center gap-4 rounded-lg px-3 py-3 transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {@render monogram(row.name, row.palette)}
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-sm font-medium text-foreground"
                      >{row.name}</span
                    >
                    <span class="block truncate text-sm text-muted-foreground"
                      >{typeLabel(row.type)}</span
                    >
                  </span>
                  {#if row.status !== 'active'}
                    <Badge tone="warning"
                      >{row.status === 'suspended' ? 'Suspended' : row.status}</Badge
                    >
                  {/if}
                  <Icon name="chevron-right" class="text-muted-foreground" />
                </a>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </main>
</AppFrame>
