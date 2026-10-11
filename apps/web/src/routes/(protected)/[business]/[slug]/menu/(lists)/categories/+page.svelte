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

  /**
   * Categories (PRD 08 §5.5): plain rows in POS order. Managers drag a row
   * or move it with the keyboard, then save the new order in one request
   * (CAT-FR-32); that order is the POS tab order. Create and edit open a side
   * sheet over the list.
   */
  let { data }: PageProps = $props();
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
      toast.success('Order saved. The POS tabs follow it.');
    } catch (failure) {
      toast.error("Couldn't save the order", { description: toPresentedError(failure).message });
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
      throw new Error(
        `${count} ${count === '1' ? 'item is' : 'items are'} still in ${deleting.name}. Move ${count === '1' ? 'it' : 'them'} to another category from the item page, then delete.`,
        { cause: failure },
      );
    }
    await invalidateCatalog(queryClient, businessId);
    toast.success(`${deleting.name} deleted`);
  }
</script>

<svelte:head><title>Categories · Menu · {catalog.businessName}</title></svelte:head>

<div class="flex min-w-0 flex-col gap-5">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="max-w-xl text-sm text-muted-foreground">
      This order is the order of the tabs on your POS and the sections of your online menu.
    </p>
    {#if access.editCategories && categories.isSuccess && categories.data.length > 0}
      <Button onclick={openCreate}><Icon name="plus" /> Add category</Button>
    {/if}
  </div>

  <SectionView
    state={section}
    noun="categories"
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
          title="Add your first category"
          body="Start with how your menu card is split: Starters, Mains, Breads, Drinks. You can reorder them any time."
        >
          {#snippet actions()}
            <Button onclick={openCreate}><Icon name="plus" /> Add category</Button>
          {/snippet}
        </StateNotice>
      {:else}
        <StateNotice
          icon="layers"
          title="No categories yet"
          body="A manager or owner sets up the menu's categories."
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
          listLabel="Categories in POS order"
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
                  {#if !category.isActive}<Badge>Hidden</Badge>{/if}
                </span>
                {#if !category.requiresKitchen || stationOf.has(category.id) || category.description}
                  {@const st = stationOf.get(category.id)}
                  <span class="flex min-w-0 items-center gap-x-3 text-sm text-muted-foreground">
                    {#if !category.requiresKitchen}
                      <ReadyToServeMark class="shrink-0 text-sm" />
                    {:else if st}
                      <span class="inline-flex shrink-0 items-center gap-1.5">
                        <span
                          class="size-2 rounded-full ring-1 ring-border"
                          style="background-color: {st.displayColor}"
                          aria-hidden="true"
                        ></span><span class="sr-only">Station: </span>{st.name}
                      </span>
                    {/if}
                    {#if category.description}<span class="truncate">{category.description}</span>{/if}
                  </span>
                {/if}
              </div>
              {#if category.itemCount !== null}
                <span class="text-sm text-muted-foreground tabular-nums"
                  >{category.itemCount} {category.itemCount === 1 ? 'item' : 'items'}</span
                >
              {/if}
              <a
                href="{catalog.base}/items?categoryId={category.id}"
                class="hidden h-9 items-center rounded-lg px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline-flex"
                >View items</a
              >
              {#if access.editCategories}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton {...props} icon="more" label="Actions for {category.name}" />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item onSelect={() => openEdit(category)}>
                      <Icon name="edit" /> Edit
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => goto(`${catalog.base}/items?categoryId=${category.id}`)}
                    >
                      <Icon name="menu" /> View items
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item onSelect={() => askDelete(category)} variant="destructive">
                      <Icon name="trash" /> Delete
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
          aria-label="Unsaved order"
        >
          <p class="mr-auto text-sm font-medium">The order changed</p>
          <Button
            variant="ghost"
            size="sm"
            disabled={savingOrder}
            onclick={() => (order = (categories.data ?? []).map((c) => c.id))}>Undo</Button
          >
          <Button size="sm" loading={savingOrder} onclick={saveOrder}
            >{savingOrder ? 'Saving…' : 'Save order'}</Button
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
    title="Delete {deleting?.name ?? 'category'}?"
    description="Only an empty category can be deleted. Move its items to another category first."
    confirmLabel="Delete category"
    busyLabel="Deleting…"
    tone="destructive"
    onConfirm={confirmDelete}
  />
{/if}
