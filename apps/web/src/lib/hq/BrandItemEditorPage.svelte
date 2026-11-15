<script lang="ts">
  import {
    emptyItemDraft,
    itemDraft,
    isBrandOwner,
    type BrandCoverageSummary,
    type BrandSummary,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { ErrorState, FormSkeleton, PageEmpty, PageHeader } from '@ocopus/ui';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import { editorNotices } from '$lib/catalog/editor-notices';
  import { brandCatalogHost } from '$lib/catalog/host';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { hqCatalogPage } from './catalog';
  import { brandCatalogQuery } from './catalog-query.svelte';

  /**
   * RX-40: one brand item in the shared item editor (create when `itemId`
   * is null), writing to the brand catalog: name, category, price and MRP,
   * tax, SKU, style code and barcode, photo, translations, and the sizes ×
   * colours grid with its generator. Outlets see the change at once; their
   * stock for new sizes is set up on publish (or their first sale).
   *
   * UI-4a: the shared `PageHeader` (with its back link) and `PageEmpty` /
   * `ErrorState` for the states. It stays a component, not a shared part:
   * both HQ item routes (new and edit) bind the brand catalog host to the
   * shared `ItemEditor` through it. Loading is the shared `FormSkeleton`
   * (UI-4b deleted the catalog's own editor skeleton).
   */
  interface Props {
    brand: BrandSummary;
    coverage: BrandCoverageSummary | null;
    itemId: string | null;
  }
  let { brand, coverage, itemId }: Props = $props();
  const owner = $derived(isBrandOwner(brand.role));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const query = brandCatalogQuery(() => brand.id);
  const loaded = $derived(query.data ?? null);
  const catalog = $derived(
    loaded ? hqCatalogPage(brand, loaded, { owner, writable: coverage?.writable ?? false }) : null,
  );
  const host = $derived(
    loaded
      ? brandCatalogHost(
          client,
          queryClient,
          { id: brand.id, slug: brand.slug, currency: loaded.catalog.currency },
          () => loaded?.items ?? [],
        )
      : null,
  );
  const item = $derived(itemId ? (loaded?.items.find((i) => i.id === itemId) ?? null) : null);
  // CQ-29: what a new item's save couldn't finish (ItemEditor moves here with it,
  // F-13: in history state, never the URL).
  const notices = $derived(editorNotices(page.state));
  const listHref = $derived(`/franchise/${encodeURIComponent(brand.slug)}/catalog`);
  const missing = $derived(!!itemId && !!loaded && !item);

  // One form per item version: a save or a reload rebuilds it from the server.
  const form = $derived.by(() => {
    if (!loaded) return null;
    if (itemId) {
      return item
        ? new DraftForm<MenuItemDraft>(itemDraft(item), menuItemDraftSchema({ itemId }))
        : null;
    }
    return new DraftForm<MenuItemDraft>(emptyItemDraft(), menuItemDraftSchema());
  });
  const title = $derived(item?.name ?? (itemId ? m.catalog_item() : m.catalog_new_item()));
</script>

<svelte:head
  ><title>{m.hq_head({ page: title, brand: brand.name, app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-8">
  <PageHeader
    {title}
    description={m.hq_cat_editor_lead()}
    back={{ href: listHref, label: m.hq_cat_title() }}
  />

  {#if query.isError}
    <ErrorState
      title={m.hq_cat_load_failed()}
      message={m.catalog_editor_needs()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    />
  {:else if missing || (loaded === null && query.isSuccess)}
    <PageEmpty
      kind="filtered"
      icon="not-found"
      title={m.catalog_item_gone_title()}
      description={m.catalog_item_gone_body()}
      action={{ label: m.hq_cat_back(), href: listHref }}
    />
  {:else if catalog && host && loaded && !itemId && !catalog.access.editItems}
    <PageEmpty
      kind="restricted"
      title={m.hq_cat_editor_none()}
      description={m.hq_cat_owner_only()}
      action={{ label: m.hq_cat_back(), href: listHref }}
    />
  {:else if catalog && host && loaded && !itemId && loaded.categories.length === 0}
    <PageEmpty
      kind="first-run"
      icon="layers"
      title={m.catalog_add_category_first()}
      description={m.hq_cat_category_first()}
      action={{ label: m.catalog_add_a_category(), href: `${listHref}/categories`, icon: 'plus' }}
    />
  {:else if catalog && host && loaded && form}
    {#key item?.version ?? item?.id ?? 'new'}
      <ItemEditor
        {catalog}
        {form}
        {item}
        {host}
        categories={loaded.categories}
        modifierGroups={null}
        defaultTaxRate={null}
        pricesIncludeTax={loaded.pricesIncludeTax}
        dropped={notices.dropped}
        variantsUnsaved={notices.variantsUnsaved}
      />
    {/key}
  {:else}
    <FormSkeleton rows={6} />
  {/if}
</div>
