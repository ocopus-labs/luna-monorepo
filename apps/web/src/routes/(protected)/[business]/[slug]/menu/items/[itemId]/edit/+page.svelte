<script lang="ts">
  import { browser } from '$app/environment';
  import {
    brandOverrideKeys,
    catalogKeys,
    fetchOutletBrandCatalog,
    fetchOutletBrandItem,
    fetchCatalogCategories,
    fetchCatalogItem,
    fetchCatalogItems,
    fetchModifierGroups,
    fetchTaxSettings,
    itemDraft,
    toSectionState,
    type CatalogItem,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { Button, FormSkeleton, Icon, PageEmpty, PageHeader } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import BrandItemOverrides from '$lib/catalog/BrandItemOverrides.svelte';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { editorNotices } from '$lib/catalog/editor-notices';

  /**
   * Edit one item (PRD 08 §5.3). UI-4b: the product page (`../`) is
   * read-first; this is its editor, reached from its Edit button. A clean
   * save goes back to the product page. Readers see every field read-only.
   * A brand item opens the outlet's overrides (RX-40) instead.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const businessId = $derived(catalog.businessId);
  const itemId = $derived(page.params.itemId ?? '');
  const client = browserStaffClient();

  const item = createQuery(() => ({
    queryKey: catalogKeys.item(businessId, itemId),
    queryFn: () => fetchCatalogItem(client, businessId, itemId),
    // An open editor is never overwritten by a background refetch (FND-FR-33).
    refetchOnWindowFocus: false,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const groups = createQuery(() => ({
    queryKey: catalogKeys.modifierGroups(businessId),
    queryFn: () => fetchModifierGroups(client, businessId),
    enabled: browser && catalog.access.linkModifierGroups,
  }));
  const tax = createQuery(() => ({
    queryKey: ['biz', businessId, 'tax-settings'] as const,
    queryFn: () => fetchTaxSettings(client, businessId),
    enabled: browser && catalog.access.editItems,
    retry: false,
  }));
  // Combo parts deleted elsewhere are flagged (CAT-FR-21).
  const known = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, { limit: 500, offset: 0 }),
    queryFn: () => fetchCatalogItems(client, businessId, { limit: 500, offset: 0 }),
    enabled: browser && item.data?.isCombo === true,
  }));

  // RX-40: a brand item opens the outlet's override panel, not the editor
  // (its rows are the brand's; the outlet sets price, availability, hidden).
  const brand = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(businessId),
    queryFn: () => fetchOutletBrandCatalog(client, businessId),
  }));
  const isBrandItem = $derived(!!brand.data?.itemIds.includes(itemId));
  const brandItem = createQuery(() => ({
    queryKey: brandOverrideKeys.item(businessId, itemId),
    queryFn: () => fetchOutletBrandItem(client, businessId, itemId),
    enabled: browser && isBrandItem,
    refetchOnWindowFocus: false,
  }));
  // Until the brand view answers, the editor waits (it would offer edits the API refuses).
  const brandPending = $derived(brand.isPending || (isBrandItem && brandItem.isPending));

  const section = $derived(toSectionState(item, { isEmpty: () => false }));
  const notFound = $derived(item.isError && (item.error as { status?: number })?.status === 404);
  const form = $derived(
    item.data
      ? new DraftForm<MenuItemDraft>(itemDraft(item.data), menuItemDraftSchema({ itemId }))
      : null,
  );
  const notices = $derived(editorNotices(page.url.searchParams));
  const dropped = $derived(notices.dropped);
  const recipeUnsaved = $derived(notices.recipeUnsaved);
  const variantsUnsaved = $derived(notices.variantsUnsaved);
  const detailHref = $derived(`${catalog.base}/items/${encodeURIComponent(itemId)}`);
</script>

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: item.data?.name ?? m.catalog_item(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex flex-col gap-8">
  <PageHeader
    title={item.data?.name ?? m.catalog_item()}
    description={isBrandItem && brand.data
      ? m.catalog_ed_brand_lead({ brand: brand.data.brandName })
      : undefined}
    back={notFound
      ? { href: `${catalog.base}/items`, label: m.catalog_tab_items() }
      : { href: detailHref, label: item.data?.name ?? m.catalog_item() }}
  >
    {#snippet actions()}
      {#if item.data && catalog.access.editItems && !isBrandItem && !brandPending && !brand.isError}
        <Button variant="outline" href="{catalog.base}/items/new?from={item.data.id}">
          <Icon name="copy" />
          {m.catalog_duplicate()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if notFound}
    <PageEmpty
      kind="first-run"
      icon="not-found"
      title={m.catalog_item_gone_title()}
      description={m.catalog_item_gone_body()}
      action={{ label: m.catalog_back_to_items(), href: `${catalog.base}/items` }}
    />
  {:else}
    <SectionView
      state={section}
      noun={m.catalog_noun_this_item()}
      onRetry={() => item.refetch()}
      retrying={item.isFetching}
    >
      {#snippet loading()}<FormSkeleton rows={6} />{/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(loaded: CatalogItem)}
        {#if brandPending}
          <FormSkeleton rows={6} />
        {:else if brand.isError}
          <PageEmpty
            kind="first-run"
            icon="error"
            title={m.catalog_brand_load_failed()}
            description={m.catalog_editor_needs()}
            action={{
              label: m.common_retry(),
              icon: 'refresh',
              onclick: () => void brand.refetch(),
            }}
          />
        {:else if isBrandItem && brandItem.data && brand.data}
          <!-- Keyed on the item, not on each refetch: the overrides take the
               stored values back themselves and keep a refusal on screen. -->
          {#key brandItem.data.id}
            <BrandItemOverrides
              {catalog}
              item={brandItem.data}
              brandName={brand.data.brandName}
              canEdit={catalog.access.editItems}
            />
          {/key}
        {:else if form && categories.isSuccess}
          <ItemEditor
            {catalog}
            {form}
            item={loaded}
            categories={categories.data}
            modifierGroups={catalog.access.linkModifierGroups ? (groups.data ?? []) : null}
            defaultTaxRate={tax.data?.enabled ? tax.data.defaultTaxRate : null}
            taxRegime={tax.data?.enabled ? tax.data.regime : null}
            pricesIncludeTax={tax.data?.enabled ? tax.data.pricesIncludeTax === true : null}
            knownItemIds={known.data ? new Set(known.data.items.map((i) => i.id)) : null}
            {dropped}
            {recipeUnsaved}
            {variantsUnsaved}
            onSaved={() => void goto(detailHref)}
          />
        {:else if categories.isError}
          <PageEmpty
            kind="first-run"
            icon="error"
            title={m.catalog_categories_failed()}
            description={m.catalog_editor_needs()}
            action={{
              label: m.common_retry(),
              icon: 'refresh',
              onclick: () => void categories.refetch(),
            }}
          />
        {:else}
          <FormSkeleton rows={6} />
        {/if}
      {/snippet}
    </SectionView>
  {/if}
</div>
