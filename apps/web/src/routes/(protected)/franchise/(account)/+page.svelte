<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Button, EmptyState, ErrorState, Icon } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { roleLabel } from '$lib/hq/format';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import type { PageProps } from './$types';

  /**
   * Brands (franchise-plan §5 "brand list", RX-38): one plain row per brand
   * the caller belongs to; a draft resumes its create wizard. New brand
   * starts the wizard (founding needs Enterprise; the wizard says so).
   */
  let { data }: PageProps = $props();
  const env = publicEnv();
  let retrying = $state(false);
  const brands = $derived(data.brands.ok ? data.brands.data : null);

  async function retry() {
    retrying = true;
    await invalidate('account:brands');
    retrying = false;
  }

  // A draft resumes in the wizard for its owners; anyone else sees the
  // brand's "not ready yet" screen.
  const href = (b: { slug: string; incomplete: boolean; role: string }) =>
    b.incomplete && b.role === 'franchise_owner'
      ? `/franchise/new?brand=${encodeURIComponent(b.slug)}`
      : `/franchise/${encodeURIComponent(b.slug)}`;
</script>

<svelte:head><title>{m.hq_brands_head({ app: env.PUBLIC_APP_NAME })}</title></svelte:head>

<div class="flex flex-col gap-8">
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_brands_title()} lead={m.hq_brands_lead()}>
    {#snippet actions()}
      <Button href="/dashboard/brand-invite" variant="ghost"
        ><Icon name="key" /> {m.hq_brands_have_code()}</Button
      >
      {#if brands && brands.length > 0}
        <Button href="/franchise/new" variant="outline"
          ><Icon name="plus" /> {m.hq_new_brand()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if !data.brands.ok}
    <ErrorState
      level={2}
      title={m.hq_brands_failed()}
      message={data.brands.message}
      {retrying}
      onRetry={retry}
    />
  {:else if brands && brands.length === 0}
    <EmptyState
      align="start"
      icon="branch"
      title={m.hq_brands_empty_title()}
      description={m.hq_brands_empty_body()}
    >
      {#snippet actions()}
        <Button href="/franchise/new">{m.hq_new_brand()} <Icon name="arrow-right" /></Button>
      {/snippet}
    </EmptyState>
  {:else if brands}
    <ul class="flex flex-col divide-y border-y" data-testid="brand-list">
      {#each brands as brand (brand.id)}
        <li>
          <a
            href={href(brand)}
            class="-mx-3 flex min-h-16 items-center gap-4 rounded-lg px-3 py-3 transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <BusinessMark name={brand.name} logo={brand.logo} size="lg" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-foreground">{brand.name}</span>
              <span class="block truncate text-sm text-muted-foreground">
                {roleLabel(brand.role)}{#if brand.outlets !== null}<span
                    class="px-1"
                    aria-hidden="true">·</span
                  >{m.hq_outlet_count({ count: String(brand.outlets) })}{/if}
              </span>
            </span>
            {#if brand.incomplete}
              <Badge tone="warning">{m.hq_badge_draft()}</Badge>
            {:else if brand.status !== 'active'}
              <Badge tone="warning">{m.hq_badge_suspended()}</Badge>
            {/if}
            <Icon name="chevron-right" class="text-muted-foreground" />
          </a>
        </li>
      {/each}
    </ul>
  {/if}
</div>
