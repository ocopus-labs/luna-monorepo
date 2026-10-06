<script lang="ts">
  import {
    fetchCatalogCategories,
    fetchCatalogItems,
    catalogKeys,
    formatMoney,
    toPresentedError,
    toSectionState,
    toggleItemAvailability,
    type CatalogItem,
    type CatalogItemPage,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    Checkbox,
    Field,
    Icon,
    IconButton,
    Input,
    Select,
    Skeleton,
    Switch,
    Table,
    toast,
  } from '@ocopus/ui';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import BulkBar from '$lib/catalog/BulkBar.svelte';
  import { applyItems } from '$lib/catalog/cache';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Items (PRD 08 §5.2): a dense row list, never cards. Search, category
   * filter and paging run on the server and live in the URL (CAT-FR-07), so
   * reload and back/forward keep them. Items and categories load as separate
   * sections (CAT-FR-06): a failed category list doesn't blank the items.
   */
  let { data }: PageProps = $props();
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const PAGE_SIZE = 50;
  const params = $derived(page.url.searchParams);
  const categoryFilter = $derived(params.get('categoryId') ?? '');
  const search = $derived(access.search ? (params.get('q') ?? '').trim() : '');
  const pageNumber = $derived(Math.max(1, Number(params.get('page')) || 1));
  const query = $derived({
    limit: PAGE_SIZE,
    offset: (pageNumber - 1) * PAGE_SIZE,
    ...(categoryFilter ? { categoryId: categoryFilter } : {}),
    ...(search ? { q: search } : {}),
  });

  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const items = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, query),
    queryFn: () => fetchCatalogItems(client, businessId, query),
    placeholderData: (previous: CatalogItemPage | undefined) => previous,
  }));

  const categoryName = $derived(
    new Map((categories.data ?? []).map((c) => [c.id, c.name] as const)),
  );
  const filtered = $derived(categoryFilter !== '' || search !== '');
  const noCategories = $derived(categories.isSuccess && categories.data.length === 0);

  const section = $derived(
    toSectionState(items, { isEmpty: (p: CatalogItemPage) => p.items.length === 0 }),
  );

  // ── URL state ──────────────────────────────────────────────────────────
  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [key, value] of Object.entries(next)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  let searchText = $derived(params.get('q') ?? '');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setParams({ q: searchText.trim() || null, page: null }), 300);
  }

  const categoryOptions = $derived([
    { value: 'all', label: 'All categories' },
    ...(categories.data ?? []).map((c) => ({
      value: c.id,
      label: c.name,
      hint: c.isActive ? undefined : 'Hidden',
    })),
  ]);

  // ── Selection (kept across pages, CAT-FR-25/26) ─────────────────────────
  const selectable = $derived(access.bulkAvailability || access.bulkPrice);
  const selected = new SvelteMap<string, CatalogItem>();
  function toggleSelected(item: CatalogItem, on: boolean) {
    if (on) selected.set(item.id, item);
    else selected.delete(item.id);
  }
  function selectPage(rows: readonly CatalogItem[], on: boolean) {
    for (const row of rows) {
      if (on) selected.set(row.id, row);
      else selected.delete(row.id);
    }
  }

  // ── Availability (CAT-FR-24): optimistic, rolled back on failure ───────
  const toggling = new SvelteSet<string>();
  async function toggle(item: CatalogItem) {
    toggling.add(item.id);
    applyItems(queryClient, businessId, [{ ...item, isAvailable: !item.isAvailable }]);
    try {
      const saved = await toggleItemAvailability(client, businessId, item.id);
      applyItems(queryClient, businessId, [saved]);
      void queryClient.invalidateQueries({ queryKey: catalogKeys.menu(businessId) });
    } catch (failure) {
      applyItems(queryClient, businessId, [item]);
      toast.error(`Couldn't update ${item.name}`, {
        description: toPresentedError(failure).message,
      });
    } finally {
      toggling.delete(item.id);
    }
  }

  function range(p: CatalogItemPage) {
    const start = p.total === 0 ? 0 : query.offset + 1;
    return { start, end: query.offset + p.items.length, total: p.total };
  }
</script>

<svelte:head><title>Items · Menu · {catalog.businessName}</title></svelte:head>

<div class="flex min-w-0 flex-col gap-5">
  <div class="flex flex-wrap items-center gap-3">
    {#if access.search}
      <div class="relative w-full sm:w-72">
        <Icon
          name="search"
          class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search items"
          placeholder="Search items"
          class="pl-9"
          bind:value={searchText}
          oninput={onSearchInput}
        />
      </div>
    {/if}
    {#if categories.isError}
      <p class="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name="warning" class="text-warning" />
        Categories didn't load, so the filter is off.
        <Button variant="link" size="sm" class="px-0" onclick={() => categories.refetch()}
          >Retry</Button
        >
      </p>
    {:else}
      <Field.Root class="w-full sm:w-56">
        <Field.Label class="sr-only">Category</Field.Label>
        <Select
          options={categoryOptions}
          value={categoryFilter || 'all'}
          disabled={!categories.isSuccess}
          onValueChange={(v) => setParams({ categoryId: v === 'all' ? null : v, page: null })}
          placeholder="All categories"
        />
      </Field.Root>
    {/if}
    {#if access.editItems && !noCategories}
      <Button
        href="{catalog.base}/items/new{categoryFilter ? `?categoryId=${categoryFilter}` : ''}"
        class="sm:ml-auto"
      >
        <Icon name="plus" /> Add item
      </Button>
    {/if}
  </div>

  <SectionView
    state={section}
    noun="items"
    onRetry={() => items.refetch()}
    retrying={items.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col">
        <div class="flex h-10 items-center border-b"><Skeleton class="h-3 w-24" /></div>
        {#each Array.from({ length: 8 }, (_, i) => i) as i (i)}
          <div class="flex h-16 items-center gap-3 border-b">
            <Skeleton class="size-10 rounded-lg" />
            <div class="flex flex-1 flex-col gap-2">
              <Skeleton class="h-3.5 w-48 max-w-full" />
              <Skeleton class="h-3 w-28" />
            </div>
            <Skeleton class="hidden h-3.5 w-24 md:block" />
            <Skeleton class="h-3.5 w-16" />
            <Skeleton class="h-6 w-10 rounded-full" />
          </div>
        {/each}
      </div>
    {/snippet}

    {#snippet empty()}
      {#if noCategories}
        {#if access.editCategories}
          <StateNotice
            icon="layers"
            title="Start with your categories"
            body="Items sit in categories such as Starters or Drinks; they're also the tabs on your POS. Add one, then add items to it."
            href="{catalog.base}/categories?new=1"
            action="Add a category"
          />
        {:else}
          <StateNotice
            icon="menu"
            title="No menu yet"
            body="Nothing has been added yet. A manager or owner builds the menu."
          />
        {/if}
      {:else if filtered}
        <StateNotice
          icon="search"
          title={search ? `Nothing matches “${search}”` : 'No items in this category'}
          body="Try another category or clear the filter to see every item."
          actions={clearFilter}
        />
      {:else if access.editItems}
        <StateNotice
          icon="menu"
          title="Add your first item"
          body="Give it a name, a price and a category. It shows on your POS as soon as you save."
          href="{catalog.base}/items/new"
          action="Add item"
        />
      {:else}
        <StateNotice
          icon="menu"
          title="No items yet"
          body="A manager or owner adds items to the menu."
        />
      {/if}
    {/snippet}

    {#snippet data(result: CatalogItemPage)}
      {@const rows = result.items}
      {@const pageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))}
      {@const somePageSelected = rows.some((r) => selected.has(r.id))}
      {@const shown = range(result)}
      {@const photos = rows.some((r) => r.image)}
      <div class="flex min-w-0 flex-col gap-4" aria-busy={items.isFetching}>
        <Table.Root
          label="Menu items"
          rowNavigation
          tableClass="min-w-[34rem] md:min-w-0"
          class={items.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}
        >
          <Table.Header>
            <tr class="border-b">
              {#if selectable}
                <Table.Head class="w-10">
                  <Checkbox
                    aria-label="Select all items on this page"
                    checked={pageSelected}
                    indeterminate={!pageSelected && somePageSelected}
                    onCheckedChange={(on) => selectPage(rows, on)}
                  />
                </Table.Head>
              {/if}
              <Table.Head>Item</Table.Head>
              <Table.Head class="hidden md:table-cell">Category</Table.Head>
              <Table.Head numeric>Price</Table.Head>
              <Table.Head class="w-28 text-right">Available</Table.Head>
            </tr>
          </Table.Header>
          <Table.Body>
            {#each rows as item (item.id)}
              {@const category = categoryName.get(item.categoryId)}
              <Table.Row interactive selected={selected.has(item.id)} aria-label={item.name}>
                {#if selectable}
                  <Table.Cell>
                    <Checkbox
                      aria-label="Select {item.name}"
                      checked={selected.has(item.id)}
                      onCheckedChange={(on) => toggleSelected(item, on)}
                    />
                  </Table.Cell>
                {/if}
                <Table.Cell class="max-w-0 min-w-56 md:w-[45%]">
                  <div class="flex min-w-0 items-center gap-3">
                    {#if photos}<ItemThumb name={item.name} src={item.image} />{/if}
                    <div class="flex min-w-0 flex-col">
                      <span class="flex min-w-0 items-center gap-1.5">
                        <VegMark veg={item.isVegetarian} />
                        <a
                          href="{catalog.base}/items/{item.id}"
                          data-row-primary
                          tabindex="-1"
                          class="truncate font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
                          >{item.name}</a
                        >
                        {#if item.isCombo}<Badge tone="outline" class="h-5 px-1.5">Combo</Badge
                          >{/if}
                      </span>
                      <span class="truncate text-xs text-muted-foreground">
                        <span class="md:hidden">{category ?? 'No category'}</span>
                        <span class="hidden md:inline"
                          >{item.description ??
                            (item.modifiers.sizes.length > 0
                              ? `${item.modifiers.sizes.length} sizes`
                              : '')}</span
                        >
                      </span>
                    </div>
                  </div>
                </Table.Cell>
                <Table.Cell class="hidden text-muted-foreground md:table-cell">
                  {category ?? '—'}
                </Table.Cell>
                <Table.Cell numeric class="font-medium">
                  {formatMoney(item.price, catalog.currency)}
                </Table.Cell>
                <Table.Cell class="text-right">
                  {#if access.toggleAvailability}
                    <span class="inline-flex items-center gap-2">
                      {#if !item.isAvailable}
                        <span class="hidden text-xs text-muted-foreground md:inline">Sold out</span>
                      {/if}
                      <Switch
                        aria-label="{item.name} available"
                        checked={item.isAvailable}
                        disabled={toggling.has(item.id)}
                        onCheckedChange={() => toggle(item)}
                      />
                    </span>
                  {:else}
                    {#if item.isAvailable}
                      <span class="text-sm text-muted-foreground">Available</span>
                    {:else}
                      <Badge tone="warning">Sold out</Badge>
                    {/if}
                  {/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>

        <div
          class="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"
        >
          <p class="tabular-nums" aria-live="polite">
            {shown.start}–{shown.end} of {shown.total}
            {shown.total === 1 ? 'item' : 'items'}
          </p>
          {#if shown.total > PAGE_SIZE}
            <div class="flex items-center gap-2">
              <IconButton
                icon="arrow-left"
                label="Previous page"
                variant="outline"
                disabled={pageNumber <= 1}
                onclick={() =>
                  setParams({ page: pageNumber - 1 > 1 ? String(pageNumber - 1) : null })}
              />
              <IconButton
                icon="arrow-right"
                label="Next page"
                variant="outline"
                disabled={shown.end >= shown.total}
                onclick={() => setParams({ page: String(pageNumber + 1) })}
              />
            </div>
          {/if}
        </div>
      </div>
    {/snippet}
  </SectionView>
</div>

{#snippet clearFilter()}
  <Button variant="outline" onclick={() => setParams({ categoryId: null, q: null, page: null })}
    >Show every item</Button
  >
{/snippet}

{#if selectable && selected.size > 0}
  <BulkBar
    {catalog}
    selected={[...selected.values()]}
    onClear={() => selected.clear()}
    onDone={(updated) => {
      for (const i of updated) if (selected.has(i.id)) selected.set(i.id, i);
    }}
  />
{/if}
