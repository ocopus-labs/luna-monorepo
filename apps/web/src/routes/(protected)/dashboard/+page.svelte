<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    BUSINESS_TYPE_CONFIG,
    ONBOARDING_STEP_IDS,
    ONBOARDING_STEP_LABELS,
    type BusinessType,
  } from '@ocopus/domain/browser';
  import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
  import { resumeSummary } from '@ocopus/client-core';
  import { Badge, Button, ErrorState, Progress } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { tenantBase } from '$lib/tenant/paths';
  import { roleLabel as brandRoleLabel } from '$lib/hq/format';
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
      logo: b.logo ?? null,
      setup: incomplete.find((i) => i.id === b.id) ?? null,
      // QA DSH-3: a business this user can open never offers only the wizard.
      openable: true,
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
        logo: null as string | null,
        setup: i,
        openable: false,
      }));
    return [...extra, ...listed].sort((a, b) => Number(!!b.setup) - Number(!!a.setup));
  });

  // RX-38: Brand HQ. Members see their brands; an owner of a business
  // without one gets a quiet way to start a brand.
  const brands = $derived(data.brands.ok ? data.brands.data : null);
  const ownsBusiness = $derived((businesses ?? []).some((b) => b.ownerId === data.user.id));
  // A draft resumes in the wizard for its owners; anyone else sees the
  // brand's "not ready yet" screen.
  const brandHref = (b: { slug: string; incomplete: boolean; role: string }) =>
    b.incomplete && b.role === 'franchise_owner'
      ? `/franchise/new?brand=${encodeURIComponent(b.slug)}`
      : `/franchise/${encodeURIComponent(b.slug)}`;

  async function retry() {
    retrying = true;
    await invalidate('account:businesses');
    retrying = false;
  }

  const SETUP_OUTLINE: Record<string, () => string> = {
    essentials: m.account_home_outline_essentials,
    features: m.account_home_outline_features,
    catalog: m.account_home_outline_catalog,
    tables: m.account_home_outline_tables,
    payment: m.account_home_outline_payment,
    launch: m.account_home_outline_launch,
  };
</script>

<svelte:head><title>{m.account_home_page_title({ app: appName })}</title></svelte:head>

<!-- The business's logo, or its initial wearing its palette as a small swatch. -->
{#snippet monogram(name: string, palette: string, logo: string | null)}
  <BusinessMark {name} {logo} {palette} size="lg" />
{/snippet}

<div class="flex flex-col gap-8">
  <PageHeader
    class="pb-0 sm:pb-0"
    title={m.account_home_title()}
    lead={isEmpty ? m.account_home_lead_empty() : m.account_home_lead()}
  >
    {#snippet actions()}
      <!-- QA DSH-7: owners start businesses; a manager or cashier gets a quiet link below. -->
      {#if !isEmpty && businesses && ownsBusiness}
        <Button href="/business/setup" variant="outline"
          ><Icon name="plus" /> {m.account_home_new_business()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if isEmpty}
    <section
      aria-labelledby="first-business"
      class="grid gap-8 border-t pt-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-12"
    >
      <div class="flex flex-col items-start gap-4">
        <h2 id="first-business" class="text-xl font-semibold tracking-tight text-foreground">
          {m.account_home_first_title()}
        </h2>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          {m.account_home_first_body()}
        </p>
        <Button href="/business/setup" class="mt-2"
          >{m.account_home_create()} <Icon name="arrow-right" /></Button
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
              <span class="text-sm font-medium text-foreground">{ONBOARDING_STEP_LABELS[id]}</span>
              <span class="text-sm text-muted-foreground">{SETUP_OUTLINE[id]?.()}</span>
            </span>
          </li>
        {/each}
      </ol>
    </section>
  {/if}

  {#if !data.incomplete.ok}
    <ErrorState
      level={2}
      title={m.account_home_setups_failed()}
      message={data.incomplete.message}
      {retrying}
      onRetry={retry}
    />
  {/if}

  {#if !data.businesses.ok}
    <ErrorState
      level={2}
      title={m.account_home_businesses_failed()}
      message={data.businesses.message}
      {retrying}
      onRetry={retry}
    />
  {/if}

  {#if rows.length > 0}
    <section aria-labelledby="list-heading" class="flex flex-col gap-3">
      <h2 id="list-heading" class="text-sm font-medium text-muted-foreground">
        {rows.length === 1
          ? m.account_home_your_business()
          : m.account_home_your_businesses({ count: String(rows.length) })}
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
                  {@render monogram(row.name, row.palette, row.logo)}
                  <div class="min-w-0">
                    <p class="truncate text-sm font-medium text-foreground">{row.name}</p>
                    <p class="truncate text-sm text-muted-foreground">
                      {typeLabel(row.type)}<span class="px-1" aria-hidden="true">·</span><span
                        class="text-warning-soft-foreground"
                        >{m.account_home_setup_in_progress()}</span
                      >{#if summary.skippedLabels.length}<span class="px-1" aria-hidden="true"
                          >·</span
                        >{m.account_home_skipped({ steps: summary.skippedLabels.join(', ') })}{/if}
                    </p>
                  </div>
                </div>
                {#if summary.progress}
                  <div class="flex flex-col gap-1.5">
                    <p class="flex min-w-0 items-baseline gap-1.5 text-xs">
                      <span
                        class="shrink-0 font-medium whitespace-nowrap text-foreground tabular-nums"
                        >{m.account_home_steps_progress({
                          done: String(summary.progress.done),
                          total: String(summary.progress.total),
                        })}</span
                      >
                      <span class="text-muted-foreground" aria-hidden="true">·</span>
                      <span
                        class="min-w-0 truncate text-muted-foreground"
                        title={m.account_home_next({ step: summary.currentLabel })}
                        >{m.account_home_next({ step: summary.currentLabel })}</span
                      >
                    </p>
                    <Progress
                      hatched
                      value={summary.progress.done}
                      max={summary.progress.total}
                      label={m.account_home_setup_label({ name: row.name })}
                      valueText={summary.progress.label}
                    />
                  </div>
                {:else}
                  <p class="text-sm text-foreground">
                    <RichText text={m.account_home_at({ step: slot('step') })}
                      >{#snippet part()}<span class="font-medium">{summary.currentLabel}</span
                        >{/snippet}</RichText
                    >
                  </p>
                {/if}
                <div class="flex flex-wrap gap-2 justify-self-start sm:justify-self-end">
                  {#if row.openable}
                    <Button
                      variant="outline"
                      href="{tenantBase(row.type, row.slug)}/dashboard"
                      aria-label={m.account_home_open_named({ name: row.name })}
                      >{m.common_open()}</Button
                    >
                  {/if}
                  <Button href="/business/setup?resume={encodeURIComponent(row.id)}">
                    {m.account_home_continue_setup()}
                    <Icon name="arrow-right" />
                  </Button>
                </div>
              </div>
            {:else}
              <a
                href="{tenantBase(row.type, row.slug)}/dashboard"
                class="-mx-3 flex min-h-16 items-center gap-4 rounded-lg px-3 py-3 transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                {@render monogram(row.name, row.palette, row.logo)}
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium text-foreground">{row.name}</span>
                  <span class="block truncate text-sm text-muted-foreground"
                    >{typeLabel(row.type)}</span
                  >
                </span>
                {#if row.status !== 'active'}
                  <Badge tone="warning"
                    >{row.status === 'suspended' ? m.account_home_suspended() : row.status}</Badge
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
  {#if brands && brands.length > 0}
    <section aria-labelledby="brands-heading" class="flex flex-col gap-3" data-testid="home-brands">
      <div class="flex items-center justify-between gap-3">
        <h2 id="brands-heading" class="text-sm font-medium text-muted-foreground">
          {m.hq_home_brands()}
        </h2>
        <Button href="/franchise" variant="ghost" size="sm">{m.hq_all_brands()}</Button>
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#each brands as brand (brand.id)}
          <li>
            <a
              href={brandHref(brand)}
              class="-mx-3 flex min-h-16 items-center gap-4 rounded-lg px-3 py-3 transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <BusinessMark name={brand.name} logo={brand.logo} size="lg" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-foreground">{brand.name}</span>
                <span class="block truncate text-sm text-muted-foreground"
                  >{m.hq_brand_hq()}<span class="px-1" aria-hidden="true">·</span>{brandRoleLabel(
                    brand.role,
                  )}</span
                >
              </span>
              {#if brand.incomplete}<Badge tone="warning">{m.hq_badge_draft()}</Badge>
              {:else if brand.status !== 'active'}<Badge tone="warning"
                  >{m.hq_badge_suspended()}</Badge
                >{/if}
              <Icon name="chevron-right" class="text-muted-foreground" />
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {:else if brands && ownsBusiness}
    <p class="text-sm text-muted-foreground">
      {m.hq_home_start_prompt()}
      <a href="/franchise/new" class="font-medium text-foreground underline underline-offset-4"
        >{m.hq_home_start_link()}</a
      >
    </p>
  {/if}
  {#if !isEmpty && businesses && businesses.length > 0 && !ownsBusiness}
    <p class="text-sm text-muted-foreground">
      {m.account_home_own_prompt()}
      <a href="/business/setup" class="font-medium text-foreground underline underline-offset-4"
        >{m.account_home_own_link()}</a
      >
    </p>
  {/if}
</div>
