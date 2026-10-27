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
    Icon,
    IconButton,
    ReorderList,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { catalogPage } from '$lib/catalog/access';
  import CategorySheet from '$lib/catalog/CategorySheet.svelte';
  import ReadyToServeMark from '$lib/orders/ReadyToServeMark.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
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

<div class="flex min-w-0 flex-col gap-5">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="max-w-xl text-sm text-muted-foreground">
      {m.catalog_cats_lead({ vertical })}
    </p>
    {#if access.editCategories && categories.isSuccess && categories.data.length > 0}
      <Button onclick={openCreate}><Icon name="plus" /> {m.catalog_cat_add()}</Button>
    {/if}
  </div>

  <SectionView
    state={section}
    noun={m.catalog_noun_categories()}
    onRetry={() => categories.refetch()}
    retrying={categories.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col divide-y border-y">
        {#each Array.from({ length: 6 }, (_, i) => i) as i (i)}
          <div class="flex h-16 items-center gap-3">
            <Skeleton class="size-9 rounded-lg" />
            <div class="flex flex-1 flex-col gap-2">
              <Skeleton class="h-3.5 w-40" />
              <Skeleton class="h-3 w-64 max-w-full" />
            </div>
            <Skeleton class="size-9 rounded-lg" />
          </div>
        {/each}
      </div>
    {/snippet}

    {#snippet empty()}
      {#if access.editCategories}
        <StateNotice
          icon="layers"
          title={m.catalog_cats_first_title()}
          body={m.catalog_cats_first_body({ vertical })}
        >
          {#snippet actions()}
            <Button onclick={openCreate}><Icon name="plus" /> {m.catalog_cat_add()}</Button>
          {/snippet}
        </StateNotice>
      {:else}
        <StateNotice
          icon="layers"
          title={m.catalog_cats_none_title()}
          body={m.catalog_cats_none_body({ vertical })}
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
            <div class="flex min-h-16 items-center gap-3 py-2">
              {#if access.reorderCategories}{@render handle()}{/if}
              <span class="w-6 text-right text-sm text-muted-foreground tabular-nums"
                >{index + 1}</span
              >
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="flex min-w-0 items-center gap-2">
                  {#if access.editCategories}
                    <a
                      href="?edit={category.id}"
                      class="truncate font-medium hover:underline focus-visible:underline focus-visible:outline-none"
                      onclick={(event) => {
                        event.preventDefault();
                        openEdit(category);
                      }}>{category.name}</a
                    >
                  {:else}
                    <span class="truncate font-medium">{category.name}</span>
                  {/if}
                  {#if !category.isActive}<Badge>{m.catalog_hidden()}</Badge>{/if}
                </span>
                {#if readyMark(category) || stationOf.has(category.id) || category.description}
                  {@const st = stationOf.get(category.id)}
                  <span class="flex min-w-0 items-center gap-x-3 text-sm text-muted-foreground">
                    {#if readyMark(category)}
                      <ReadyToServeMark class="shrink-0 text-sm" />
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
                <span class="text-sm text-muted-foreground tabular-nums"
                  >{m.catalog_item_count({ count: category.itemCount })}</span
                >
              {/if}
              <a
                href="{catalog.base}/items?categoryId={category.id}"
                class="hidden h-9 items-center rounded-lg px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline-flex"
                >{m.catalog_view_items()}</a
              >
              {#if access.editCategories}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        icon="more"
                        label={m.catalog_actions_for({ name: category.name })}
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item onSelect={() => openEdit(category)}>
                      <Icon name="edit" />
                      {m.common_edit()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => goto(`${catalog.base}/items?categoryId=${category.id}`)}
                    >
                      <Icon name="menu" />
                      {m.catalog_view_items()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item onSelect={() => askDelete(category)} variant="destructive">
                      <Icon name="trash" />
                      {m.common_delete()}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </div>
          {/snippet}
        </ReorderList>
      </div>
      {#if access.reorderCategories && reordered}
        <div
          class="sticky bottom-24 z-20 mt-6 flex flex-wrap items-center gap-3 rounded-xl border bg-card p-2 pl-4 shadow-lg md:bottom-4"
          role="region"
          aria-label={m.catalog_unsaved_order()}
        >
          <p class="mr-auto text-sm font-medium">{m.catalog_order_changed()}</p>
          <Button
            variant="ghost"
            size="sm"
            disabled={savingOrder}
            onclick={() => (order = (categories.data ?? []).map((c) => c.id))}
            >{m.common_undo()}</Button
          >
          <Button size="sm" loading={savingOrder} onclick={saveOrder}
            >{savingOrder ? m.common_saving() : m.catalog_save_order()}</Button
          >
        </div>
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
