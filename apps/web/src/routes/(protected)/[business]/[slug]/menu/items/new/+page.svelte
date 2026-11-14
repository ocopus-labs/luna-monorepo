<script lang="ts">
  import { browser } from '$app/environment';
  import {
    catalogKeys,
    duplicateDraft,
    emptyItemDraft,
    fetchCatalogCategories,
    fetchCatalogItem,
    fetchModifierGroups,
    fetchTaxSettings,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { FormSkeleton, PageEmpty, PageHeader } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { afterCreateOf } from '$lib/catalog/scan-to-add';
  import { scannedItemCreated } from '$lib/catalog/scan-created';

  /**
   * Add an item, empty or as a copy of another (`?from=<id>`, CAT-FR-14).
   * Only managers and owners reach a working form (CAT-FR-08).
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const fromId = $derived(page.url.searchParams.get('from'));
  const presetCategory = $derived(page.url.searchParams.get('categoryId') ?? '');
  // Scan to add: the scanned code, and where to go once saved (the next scan, the till).
  const scanned = $derived(page.url.searchParams.get('barcode')?.trim().slice(0, 100) || null);
  const then = $derived(afterCreateOf(page.url.searchParams.get('then')));

  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
    enabled: browser && catalog.access.editItems,
    // Read behind another query's state (`a || b`): notify on every change (UI-0).
    notifyOnChangeProps: 'all',
  }));
  const source = createQuery(() => ({
    queryKey: catalogKeys.item(businessId, fromId ?? ''),
    queryFn: () => fetchCatalogItem(client, businessId, fromId ?? ''),
    enabled: browser && !!fromId && catalog.access.editItems,
    refetchOnWindowFocus: false,
    // Read behind another query's state (`a || b`): notify on every change (UI-0).
    notifyOnChangeProps: 'all',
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

  // Created once per source, never from an effect (FND-FR-33).
  const form = $derived.by(() => {
    if (fromId) {
      return source.data
        ? new DraftForm<MenuItemDraft>(duplicateDraft(source.data), menuItemDraftSchema())
        : null;
    }
    const draft = emptyItemDraft(presetCategory);
    return new DraftForm<MenuItemDraft>(
      scanned ? { ...draft, barcode: scanned } : draft,
      menuItemDraftSchema(),
    );
  });
  const title = $derived(
    fromId && source.data ? m.catalog_copy_of({ name: source.data.name }) : m.catalog_new_item(),
  );
</script>

<svelte:head
  ><title>{m.catalog_head({ vertical, page: title, business: catalog.businessName })}</title
  ></svelte:head
>

<div class="flex flex-col gap-8">
  <PageHeader
    {title}
    description={scanned && !fromId
      ? m.catalog_scan_new_lead({ code: scanned })
      : m.catalog_ed_new_lead({ vertical })}
    back={then === 'pos'
      ? { href: `${catalog.tenant}/pos`, label: m.catalog_scan_back_to_till() }
      : { href: `${catalog.base}/items`, label: m.catalog_tab_items() }}
  />

  {#if !catalog.access.editItems}
    <PageEmpty
      kind="restricted"
      title={m.catalog_new_forbidden_title()}
      description={m.catalog_new_forbidden_body({ vertical })}
      action={{ label: m.catalog_back_to_items(), href: `${catalog.base}/items` }}
    />
  {:else if categories.isError || source.isError}
    <PageEmpty
      kind="first-run"
      icon="error"
      title={source.isError ? m.catalog_copy_failed() : m.catalog_categories_failed()}
      description={m.catalog_editor_needs_before()}
      action={{
        label: m.common_retry(),
        icon: 'refresh',
        onclick: () => void (source.isError ? source.refetch() : categories.refetch()),
      }}
    />
  {:else if categories.isSuccess && categories.data.length === 0}
    <PageEmpty
      kind="first-run"
      icon="layers"
      title={m.catalog_add_category_first()}
      description={m.catalog_add_category_first_body({ vertical: vertical })}
      action={{
        label: m.catalog_add_a_category(),
        href: `${catalog.base}/categories?new=1`,
        icon: 'plus',
      }}
    />
  {:else if form && categories.isSuccess}
    <ItemEditor
      {catalog}
      {form}
      item={null}
      categories={categories.data}
      modifierGroups={catalog.access.linkModifierGroups ? (groups.data ?? []) : null}
      defaultTaxRate={tax.data?.enabled ? tax.data.defaultTaxRate : null}
      taxRegime={tax.data?.enabled ? tax.data.regime : null}
      pricesIncludeTax={tax.data?.enabled ? tax.data.pricesIncludeTax === true : null}
      scannedBarcode={fromId ? null : scanned}
      onCreated={scanned && !fromId
        ? (saved) => scannedItemCreated(saved, { catalog, code: scanned, then, goto })
        : undefined}
    />
  {:else}
    <FormSkeleton rows={6} />
  {/if}
</div>
