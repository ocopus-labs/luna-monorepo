<script lang="ts">
  import {
    catalogKeys,
    deleteCatalogCategory,
    fetchCatalogCategories,
    fetchStationRows,
    invalidateCatalog,
    reorderCatalogCategories,
    settingsKeys,
    toPresentedError,
    toSectionState,
    type CatalogCategory,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    DropdownMenu,
    FormFooter,
    Icon,
    IconButton,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    ReorderList,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import CategorySheet from '$lib/catalog/CategorySheet.svelte';
  import ReadyToServeMark from '$lib/orders/ReadyToServeMark.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * UI-4b: List archetype on the shared parts: `PageHeader` with the catalog
   * tabs and the one primary (Add category), the shared `ReorderList` rows
   * (drag order is the POS tab order, so this stays a sortable list rather
   * than a sortable `DataTable`), `ListSkeleton`, `PageEmpty` and a
   * `FormFooter` for the new order. Row actions are in the row menu.
   *
   * Categories (PRD 08 §5.5): plain rows in POS order. Managers drag a row
   * or move it with the keyboard, then save the new order in one request
   * (CAT-FR-32); that order is the POS tab order. Create and edit open a side
   * sheet over the list.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  /** QA CAT-4: "Ready to serve" means nothing in a shop (no kitchen to skip). */
  const readyMark = (c: { requiresKitchen: boolean }) =>
    !c.requiresKitchen && vertical !== 'retail';
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const readOnly = $derived(readOnlyReason(access, vertical));
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const section = $derived(toSectionState(categories));

  // Each category's kitchen station, when the kitchen display is on. A
  // failed read only drops the station names; the list still works.
  const stations = createQuery(() => ({
    queryKey: settingsKeys.stations(businessId),
    queryFn: () => fetchStationRows(client, businessId),
    enabled: access.stations,
  }));
  const stationOf = $derived(
    new Map(
      (stations.data ?? [])
        .filter((s) => s.isActive)
        .flatMap((s) => s.categoryIds.map((id) => [id, s] as const)),
    ),
  );

  // The order on screen; it follows the server until the user moves a row.
  let order = $derived((categories.data ?? []).map((c) => c.id));
  const serverOrder = $derived((categories.data ?? []).map((c) => c.id).join());
  const reordered = $derived(order.join() !== serverOrder);
  const byId = $derived(new Map((categories.data ?? []).map((c) => [c.id, c])));
  const rows = $derived(order.map((id) => byId.get(id)).filter((c) => c !== undefined));
  let savingOrder = $state(false);

  async function saveOrder() {
    savingOrder = true;
    try {
      const saved = await reorderCatalogCategories(client, businessId, order);
      if (saved.length > 0) queryClient.setQueryData(catalogKeys.categories(businessId), saved);
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_cats_order_saved());
    } catch (failure) {
      toast.error(m.catalog_cats_order_failed(), {
        description: toPresentedError(failure).message,
      });
    } finally {
      savingOrder = false;
    }
  }

  // ── Sheet and delete ───────────────────────────────────────────────────
  let sheetOpen = $state(page.url.searchParams.get('new') === '1');
  let editing = $state<CatalogCategory | null>(null);
  let deleting = $state<CatalogCategory | null>(null);
  let deleteOpen = $state(false);

  function openCreate() {
    editing = null;
    sheetOpen = true;
  }
  function openEdit(category: CatalogCategory) {
    editing = category;
    sheetOpen = true;
  }
  function askDelete(category: CatalogCategory) {
    deleting = category;
    deleteOpen = true;
  }
  async function confirmDelete() {
    if (!deleting) return;
    try {
      await deleteCatalogCategory(client, businessId, deleting.id);
    } catch (failure) {
      const count = /with (\d+) items?/i.exec(toPresentedError(failure).message)?.[1];
      if (!count) throw failure;
      // CAT-FR-31: guidance, not the raw 400.
      throw new UserInputError(
        m.catalog_cats_delete_blocked({ count: Number(count), name: deleting.name }),
        {
          cause: failure,
        },
      );
    }
    await invalidateCatalog(queryClient, businessId);
    toast.success(m.catalog_item_deleted_toast({ name: deleting.name }));
  }
</script>

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: m.catalog_tab_categories(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex min-w-0 flex-col gap-6">
  <PageHeader
    title={m.catalog_tab_categories()}
    description={readOnly ?? m.catalog_cats_lead({ vertical })}
  >
    {#snippet meta()}
      {#if categories.isSuccess && categories.data.length > 0}
        <span>{m.catalog_cats_count({ count: categories.data.length })}</span>
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if access.editCategories && categories.isSuccess && categories.data.length > 0}
        <Button onclick={openCreate}><Icon name="plus" size={16} />{m.catalog_cat_add()}</Button>
      {/if}
    {/snippet}
    {#snippet tabs()}<CatalogTabs
        {catalog}
        counts={{ categories: categories.data?.length ?? null }}
      />{/snippet}
  </PageHeader>

  <SectionView
    state={section}
    noun={m.catalog_noun_categories()}
    onRetry={() => categories.refetch()}
    retrying={categories.isFetching}
  >
    {#snippet loading()}<ListSkeleton rows={6} />{/snippet}

    {#snippet empty()}
      {#if access.editCategories}
        <PageEmpty
          kind="first-run"
          icon="layers"
          title={m.catalog_cats_first_title()}
          description={m.catalog_cats_first_body({ vertical })}
          action={{ label: m.catalog_cat_add(), icon: 'plus', onclick: openCreate }}
        />
      {:else}
        <PageEmpty
          kind="restricted"
          icon="layers"
          title={m.catalog_cats_none_title()}
          description={m.catalog_cats_none_body({ vertical })}
        />
      {/if}
    {/snippet}

    {#snippet data()}
      <div class="border-y">
        <ReorderList
          items={rows}
          key={(c) => c.id}
          label={(c) => c.name}
          onReorder={(next) => (order = next.map((c) => c.id))}
          listLabel={m.catalog_cats_list_label()}
          disabled={!access.reorderCategories || savingOrder}
          class="divide-y"
        >
          {#snippet row({ item: category, index, handle })}
            {@const st = stationOf.get(category.id)}
            <div class="flex min-h-14 items-center gap-3 py-2" data-category-row={category.name}>
              {#if access.reorderCategories}{@render handle()}{/if}
              <span class="w-6 text-right text-sm text-muted-foreground tabular-nums"
                >{index + 1}</span
              >
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="flex min-w-0 items-center gap-2">
                  <a
                    href="{catalog.base}/items?categoryId={category.id}"
                    class="truncate font-medium text-foreground hover:underline focus-visible:underline focus-visible:outline-none"
                    >{category.name}</a
                  >
                  {#if !category.isActive}<Badge tone="neutral">{m.catalog_hidden()}</Badge>{/if}
                </span>
                {#if readyMark(category) || st || category.description}
                  <span class="flex min-w-0 items-center gap-x-3 text-xs text-muted-foreground">
                    {#if readyMark(category)}
                      <ReadyToServeMark class="shrink-0 text-xs" />
                    {:else if st}
                      <span class="inline-flex shrink-0 items-center gap-1.5">
                        <span
                          class="size-2 rounded-full ring-1 ring-border"
                          style="background-color: {st.displayColor}"
                          aria-hidden="true"
                        ></span><span class="sr-only">{m.catalog_station_prefix()} </span>{st.name}
                      </span>
                    {/if}
                    {#if category.description}<span class="truncate">{category.description}</span
                      >{/if}
                  </span>
                {/if}
              </div>
              {#if category.itemCount !== null}
                <span
                  class="w-28 shrink-0 text-right text-sm tabular-nums {category.itemCount === 0
                    ? 'text-muted-foreground'
                    : 'text-foreground'}"
                  >{category.itemCount === 0
                    ? '—'
                    : vertical === 'retail'
                      ? m.catalog_cats_products_count({ count: category.itemCount })
                      : m.catalog_item_count({ count: category.itemCount })}</span
                >
              {/if}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton
                      {...props}
                      icon="more"
                      variant="ghost"
                      label={m.catalog_actions_for({ name: category.name })}
                    />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item
                    onSelect={() => goto(`${catalog.base}/items?categoryId=${category.id}`)}
                  >
                    <Icon name="menu" />
                    {m.catalog_cats_view({ vertical })}
                  </DropdownMenu.Item>
                  {#if access.editCategories}
                    <DropdownMenu.Item onSelect={() => openEdit(category)}>
                      <Icon name="edit" />
                      {m.common_edit()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item onSelect={() => askDelete(category)} variant="destructive">
                      <Icon name="trash" />
                      {m.common_delete()}
                    </DropdownMenu.Item>
                  {/if}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            </div>
          {/snippet}
        </ReorderList>
      </div>
      {#if access.reorderCategories && reordered}
        <FormFooter
          changes={1}
          saving={savingOrder}
          onSave={saveOrder}
          onDiscard={() => (order = (categories.data ?? []).map((c) => c.id))}
          class="max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))]"
        >
          {#snippet summary()}{m.catalog_cats_order_hint()}{/snippet}
        </FormFooter>
      {/if}
    {/snippet}
  </SectionView>
</div>

{#if access.editCategories}
  <CategorySheet {catalog} bind:open={sheetOpen} category={editing} />
  <ConfirmDialog
    bind:open={deleteOpen}
    title={deleting
      ? m.catalog_delete_named_q({ name: deleting.name })
      : m.catalog_delete_category_q()}
    description={m.catalog_delete_category_desc()}
    confirmLabel={m.catalog_delete_category()}
    busyLabel={m.catalog_deleting()}
    tone="destructive"
    onConfirm={confirmDelete}
  />
{/if}
