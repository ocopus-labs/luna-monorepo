<script lang="ts">
  import {
    fetchPrepItems,
    fetchProductionBatches,
    formatDateTime,
    formatMoney,
    formatQuantity,
    purchasingKeys,
    toSectionState,
    type PrepItemSummary,
    type ProductionBatch,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Cell,
    DataTable,
    PageEmpty,
    PageHeader,
    Section,
    actionsColumn,
    createDataTable,
    moneyColumn,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { m } from '@ocopus/i18n/messages';
  import { stockStatus } from '$lib/inventory/format';
  import { daysText } from '$lib/inventory/labels';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import PrepRecipeDialog from '$lib/inventory/PrepRecipeDialog.svelte';
  import ProduceDialog from '$lib/inventory/ProduceDialog.svelte';
  import { pctLabel, trimQty } from '$lib/inventory/purchasing';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Prep (inventory-brief §5.8): what the kitchen makes itself (gravy,
   * dough, stock) with its on hand, par, days left and batch size, a
   * Produce action (STAFF+) and its batch recipe (MANAGER+ edit, others
   * read). Recent batches below show planned against actual yield; the ₹
   * of each batch only for the roles that see costs (D19). UI-4b: both
   * lists on the shared `DataTable`; Produce and the recipe sit in each
   * row's menu, and why an item can't be made yet is its sub-line.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();

  const items = createQuery(() => ({
    queryKey: purchasingKeys.prepItems(p?.businessId ?? ''),
    queryFn: () => fetchPrepItems(client, p!.businessId),
    enabled: !!p && !!access?.prep,
    refetchOnWindowFocus: true,
  }));
  const batches = createQuery(() => ({
    queryKey: purchasingKeys.batches(p?.businessId ?? ''),
    queryFn: () => fetchProductionBatches(client, p!.businessId, { limit: 20 }),
    enabled: !!p && !!access?.prep,
    refetchOnWindowFocus: true,
  }));
  const itemsSection = $derived(toSectionState(items, { isEmpty: (d) => d.length === 0 }));
  const batchesSection = $derived(toSectionState(batches, { isEmpty: (d) => d.total === 0 }));

  let producing = $state<PrepItemSummary | null>(null);
  let produceOpen = $state(false);
  let recipeFor = $state<PrepItemSummary | null>(null);
  let recipeOpen = $state(false);

  // `?item=` (from the stock sheet) opens that item's recipe.
  $effect(() => {
    const id = page.url.searchParams.get('item');
    if (!id || !items.data) return;
    const hit = items.data.find((i) => i.item.id === id);
    if (hit) {
      recipeFor = hit;
      recipeOpen = true;
    }
    const url = new URL(page.url);
    url.searchParams.delete('item');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  });

  function produce(row: PrepItemSummary) {
    producing = row;
    produceOpen = true;
  }
  function openRecipe(row: PrepItemSummary) {
    recipeFor = row;
    recipeOpen = true;
  }

  const q = (base: string | null | undefined, b: string, d: string) => formatQuantity(base, b, d);
  const clock = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const canProduce = (row: PrepItemSummary) =>
    !!access?.produce && !!row.yieldBase && row.ingredientCount > 0 && row.item.trackStock;
  const whyNot = (row: PrepItemSummary) =>
    !row.item.trackStock ? m.inv_prep_why_untracked() : m.inv_prep_why_no_recipe();

  const itemColumns = $derived<ColumnDef<PrepItemSummary>[]>([
    textColumn<PrepItemSummary>({
      id: 'name',
      header: m.common_name(),
      primary: true,
      value: (r) => r.item.name,
      sub: (r) =>
        r.yieldBase
          ? m.inv_ui_prep_batch_sub({
              qty: q(r.yieldBase, r.item.baseUnit, r.item.displayUnit),
              count: r.ingredientCount,
            })
          : access?.produce
            ? whyNot(r)
            : m.inv_no_recipe(),
      def: { size: 280 },
    }),
    {
      id: 'onHand',
      header: m.inv_on_hand(),
      meta: { numeric: true, label: m.inv_on_hand() },
      cell: ({ row }) => renderSnippet(onHandCell, row.original),
    },
    textColumn<PrepItemSummary>({
      id: 'made',
      header: m.inv_last_made(),
      value: (r) => (r.lastProducedAt ? clock(r.lastProducedAt) : m.inv_never()),
      def: { meta: { headerClass: 'max-xl:hidden', cellClass: 'max-xl:hidden' } },
    }),
    {
      id: 'status',
      header: m.inv_status(),
      meta: { label: m.inv_status(), align: 'end' },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    actionsColumn<PrepItemSummary>({
      label: (r) => r.item.name,
      actions: (r) => [
        ...(access?.produce && canProduce(r)
          ? [{ label: m.inv_produce(), icon: 'kitchen' as const, onSelect: () => produce(r) }]
          : []),
        {
          label: access?.editPrepRecipe && !r.yieldBase ? m.inv_add_recipe() : m.inv_recipe(),
          icon: 'note' as const,
          onSelect: () => openRecipe(r),
        },
        {
          label: m.inv_ui_open_stock_item(),
          icon: 'inventory' as const,
          href: `${p?.tenant}/inventory?item=${r.item.id}`,
        },
      ],
    }),
  ]);
  const itemModel = createDataTable<PrepItemSummary>({
    get data() {
      return items.data ?? [];
    },
    get columns() {
      return itemColumns;
    },
    getRowId: (r) => r.item.id,
  });

  const batchColumns = $derived<ColumnDef<ProductionBatch>[]>([
    textColumn<ProductionBatch>({
      id: 'item',
      header: m.inv_item(),
      primary: true,
      value: (b) => b.prepItemName,
      sub: (b) =>
        [clock(b.producedAt), b.producedBy, b.note].filter(Boolean).join(' · ') || null,
      def: { size: 280 },
    }),
    textColumn<ProductionBatch>({
      id: 'batches',
      header: m.inv_batches(),
      value: (b) => `×${trimQty(b.batches)}`,
      def: { meta: { numeric: true } },
    }),
    {
      id: 'yield',
      header: m.inv_actual(),
      meta: { numeric: true, label: m.inv_actual() },
      cell: ({ row }) => renderSnippet(yieldCell, row.original),
    },
    ...(access?.seeCost && p
      ? [
          moneyColumn<ProductionBatch>({
            id: 'cost',
            header: m.inv_cost(),
            amount: (b) => b.ingredientsValue ?? null,
            currency: () => p!.currency,
          }),
        ]
      : []),
  ]);
  const batchModel = createDataTable<ProductionBatch>({
    get data() {
      return batches.data?.batches ?? [];
    },
    get columns() {
      return batchColumns;
    },
    getRowId: (b) => b.id,
  });
  const statusOf = (s: { status: string }) =>
    s.status === 'loading' ? 'loading' : s.status === 'empty' ? 'empty' : s.status === 'data' ? 'data' : 'error';
</script>

{#snippet onHandCell(r: PrepItemSummary)}
  {#if r.item.trackStock}
    <Cell
      numeric
      showZero
      value={q(r.item.stockBase, r.item.baseUnit, r.item.displayUnit)}
      sub={r.item.daysLeft ? daysText(r.item.daysLeft) : null}
    />
  {:else}
    <Cell numeric quiet value={m.inv_status_not_tracked()} />
  {/if}
{/snippet}

{#snippet statusCell(r: PrepItemSummary)}
  {#if r.item.trackStock && r.item.status !== 'in_stock'}
    {@const st = stockStatus(r.item.status, r.item.trackStock)}
    <Badge tone={st.tone}>{st.label}</Badge>
  {/if}
{/snippet}

{#snippet yieldCell(b: ProductionBatch)}
  <Cell
    numeric
    value={q(b.actualYieldBase, b.baseUnit, b.displayUnit)}
    tone={b.outsideTolerance ? 'warning' : 'default'}
    sub={m.inv_prep_batch_against({
      pct: pctLabel(b.yieldVariancePct),
      qty: q(b.plannedYieldBase, b.baseUnit, b.displayUnit),
    })}
  />
{/snippet}

<svelte:head
  ><title>{m.inv_tab_prep()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.prep}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_prep()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="prep" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_prep_forbidden_title()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_prep()} description={m.inv_prep_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="prep" />{/snippet}
    </PageHeader>

    <Section title={m.inv_tol_prep()} count={items.data?.length ?? null}>
      <DataTable
        model={itemModel}
        label={m.inv_tol_prep()}
        status={statusOf(itemsSection)}
        errorMessage={'error' in itemsSection ? itemsSection.error.message : undefined}
        onRetry={() => items.refetch()}
        retrying={items.isFetching}
        stickyFirstColumn
        skeletonRows={4}
      >
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            icon="kitchen"
            title={m.inv_prep_empty_title()}
            description={m.inv_prep_empty_desc()}
            action={access.manage
              ? { label: m.inv_prep_add_item(), icon: 'plus', href: `${p.tenant}/inventory?new=1` }
              : null}
          />
        {/snippet}
      </DataTable>
    </Section>

    {#if (items.data?.length ?? 0) > 0}
      <Section title={m.inv_recent_batches()}>
        {#if batchesSection.status === 'empty'}
          <p class="text-sm text-muted-foreground">{m.inv_batches_empty()}</p>
        {:else}
          <DataTable
            model={batchModel}
            label={m.inv_batches_caption()}
            status={statusOf(batchesSection)}
            errorMessage={'error' in batchesSection ? batchesSection.error.message : undefined}
            onRetry={() => batches.refetch()}
            retrying={batches.isFetching}
            stickyFirstColumn
            skeletonRows={3}
          />
        {/if}
      </Section>
    {/if}
  </div>

  {#if producing}
    <ProduceDialog
      bind:open={produceOpen}
      item={producing.item}
      businessId={p.businessId}
      currency={p.currency}
      {client}
      seeCost={access.seeCost}
    />
  {/if}
  {#if recipeFor}
    <PrepRecipeDialog
      bind:open={recipeOpen}
      item={recipeFor.item}
      businessId={p.businessId}
      currency={p.currency}
      {client}
      seeCost={access.seeCost}
      readOnly={!access.editPrepRecipe}
    />
  {/if}
{/if}
