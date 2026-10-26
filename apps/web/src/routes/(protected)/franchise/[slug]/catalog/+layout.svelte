<script lang="ts">
  import type { Snippet } from 'svelte';
  import { isBrandOwner, toSectionState } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, PageTabs } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import BrandCatalogStart from '$lib/hq/BrandCatalogStart.svelte';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqRowsSkeleton from '$lib/hq/HqRowsSkeleton.svelte';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import type { LayoutProps } from './$types';

  /**
   * HQ › Catalog (franchise-plan F8, RX-40): the brand catalog every outlet
   * reads. List pages share the title, coverage line and tabs (Items ·
   * Categories · Price policy · Publish); the item editor has its own header.
   * A brand without a catalog gets the start screen.
   */
  let { data, children }: LayoutProps & { children: Snippet } = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const catalog = brandCatalogQuery(() => brand?.id ?? null);
  const section = $derived(toSectionState(catalog, { isEmpty: (d) => d === null }));

  const base = $derived(brand ? `/franchise/${encodeURIComponent(brand.slug)}/catalog` : '');
  const editor = $derived(page.url.pathname.startsWith(`${base}/items/`));
  const current = $derived(page.url.pathname.replace(/\/+$/, ''));
  const tabs = $derived(
    [
      { href: base, label: m.hq_cat_tab_items() },
      { href: `${base}/categories`, label: m.hq_cat_tab_categories() },
      { href: `${base}/policy`, label: m.hq_cat_tab_policy() },
      { href: `${base}/publish`, label: m.hq_cat_tab_publish() },
    ].map((t) => ({ ...t, current: current === t.href })),
  );
  const writable = $derived(owner && (coverage?.writable ?? false));
</script>

{#if brand}
  {#if editor}
    {@render children()}
  {:else}
    <PageHeader class="pb-0 sm:pb-0" title={m.hq_cat_title()} lead={m.hq_cat_lead()}>
      {#snippet actions()}
        {#if writable && catalog.data}
          <Button href="{base}/items/new" data-testid="hq-cat-new-item"
            ><Icon name="plus" /> {m.hq_cat_new_item()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>
    {#if coverage}<CoverageHeader {coverage} {owner} />{/if}
    <SectionView
      state={section}
      noun={m.hq_noun_catalog()}
      onRetry={() => catalog.refetch()}
      retrying={catalog.isFetching}
    >
      {#snippet loading()}<HqRowsSkeleton rows={6} plain />{/snippet}
      {#snippet empty()}<BrandCatalogStart brandId={brand.id} {owner} />{/snippet}
      {#snippet data()}
        <PageTabs {tabs} label={m.hq_cat_sections()} class="border-b" />
        <div class="flex flex-col gap-6">{@render children()}</div>
      {/snippet}
    </SectionView>
  {/if}
{/if}
