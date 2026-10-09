<script lang="ts">
  import {
    daysLeftLabel,
    fetchPrepItems,
    fetchProductionBatches,
    formatDateTime,
    formatMoney,
    formatQuantity,
    purchasingKeys,
    toSectionState,
    type PrepItemSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, EmptyState, Icon, Skeleton, Tooltip, cn } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { stockStatus } from '$lib/inventory/format';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import PrepRecipeDialog from '$lib/inventory/PrepRecipeDialog.svelte';
  import ProduceDialog from '$lib/inventory/ProduceDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Prep (inventory-brief §5.8): what the kitchen makes itself (gravy,
   * dough, stock) with its on hand, par, days left and batch size, a
   * Produce action (STAFF+) and its batch recipe (MANAGER+ edit, others
   * read). Recent batches below show planned against actual yield; the ₹
   * of each batch only for the roles that see costs (D19).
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
    !row.item.trackStock
      ? 'This item doesn’t track stock.'
      : 'Add a batch recipe before producing it.';
  /** "-6.00" → "−6.0", "1.25" → "+1.3" (the server's 2 dp, shown to 1 dp). */
  const pct = (v: string) => {
    const neg = v.startsWith('-');
    const [i, f = '00'] = (neg ? v.slice(1) : v).split('.');
    const hundredths = Number(i) * 100 + Number(f.padEnd(2, '0').slice(0, 2));
    const tenths = Math.round(hundredths / 10);
    const body = `${Math.floor(tenths / 10)}.${tenths % 10}`;
    return body === '0.0' ? '0.0' : `${neg ? '−' : '+'}${body}`;
  };
</script>

<svelte:head><title>Prep · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.prep}
  <InventoryHeader page={p} {access} current="prep" title="Prep" lead="What the kitchen makes." />
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? 'Inventory is turned off' : 'You can’t open prep'}
    body={access.reason === 'feature_disabled'
      ? 'Turn on Inventory in Settings → Features.'
      : `Your role in ${p.businessName} doesn’t include stock.`}
  />
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <InventoryHeader
      page={p}
      {access}
      current="prep"
      lead="Gravies, doughs and stocks the kitchen makes: produce a batch to turn ingredients into prep."
    />

    <section aria-labelledby="prep-h" class="flex flex-col gap-3">
      <h2 id="prep-h" class="text-base font-semibold text-foreground">Prep items</h2>
      <SectionView
        state={itemsSection}
        noun="prep items"
        featureLabel="Inventory"
        onRetry={() => items.refetch()}
        retrying={items.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-16" /><Skeleton
                  class="h-4 w-20 max-md:hidden"
                /><Skeleton class="h-9 w-24 rounded-lg" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="kitchen"
            align="start"
            title="No prep items yet"
            description="A prep item is something the kitchen makes and dishes use: makhani gravy, pizza dough, a stock. Add one with the kind Prep, give it a batch recipe, then produce it here."
          >
            {#snippet actions()}
              {#if access.manage}
                <Button variant="outline" href="{p.tenant}/inventory?new=1"
                  ><Icon name="plus" size={16} />Add a prep item</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(rows)}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', items.isFetching && 'opacity-70')}
            >
              <caption class="sr-only">Prep items</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">On hand</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                    >Low below</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Days left</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Batch</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden">Last made</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Status</th>
                  <th scope="col" class="py-2 font-medium"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each rows as row (row.item.id)}
                  {@const it = row.item}
                  {@const st = stockStatus(it.status, it.trackStock)}
                  <tr>
                    <td class="py-3 pr-3">
                      <Button
                        variant="link"
                        href="{p.tenant}/inventory?item={it.id}"
                        class="h-auto min-h-11 px-0 text-left font-medium text-foreground"
                        >{it.name}</Button
                      >
                    </td>
                    <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums"
                      >{it.trackStock ? q(it.stockBase, it.baseUnit, it.displayUnit) : '—'}</td
                    >
                    <td
                      class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-lg:hidden"
                      >{q(it.parBase, it.baseUnit, it.displayUnit)}</td
                    >
                    <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                      >{daysLeftLabel(it.daysLeft)}</td
                    >
                    <td class="py-3 pr-3 text-right tabular-nums">
                      {#if row.yieldBase}
                        <span class="text-foreground"
                          >{q(row.yieldBase, it.baseUnit, it.displayUnit)}</span
                        >
                        <span class="block text-xs text-muted-foreground"
                          >{row.ingredientCount} ingredient{row.ingredientCount === 1
                            ? ''
                            : 's'}</span
                        >
                      {:else}<span class="text-muted-foreground">No recipe</span>{/if}
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground tabular-nums max-xl:hidden"
                      >{row.lastProducedAt ? clock(row.lastProducedAt) : 'Never'}</td
                    >
                    <td class="py-3 pr-3"><Badge tone={st.tone}>{st.label}</Badge></td>
                    <td class="py-2">
                      <span class="flex justify-end gap-2">
                        <Button variant="ghost" onclick={() => openRecipe(row)}
                          >{access.editPrepRecipe
                            ? row.yieldBase
                              ? 'Recipe'
                              : 'Add recipe'
                            : 'Recipe'}</Button
                        >
                        {#if access.produce}
                          {#if canProduce(row)}
                            <Button variant="outline" onclick={() => produce(row)}
                              ><Icon name="kitchen" size={16} />Produce</Button
                            >
                          {:else}
                            <Tooltip content={whyNot(row)}>
                              {#snippet trigger(props)}<Button
                                  {...props}
                                  variant="outline"
                                  aria-disabled="true"
                                  class="opacity-60"
                                  aria-label="Produce {it.name}: {whyNot(row)}"
                                  ><Icon name="kitchen" size={16} />Produce</Button
                                >{/snippet}
                            </Tooltip>
                          {/if}
                        {/if}
                      </span>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label="Prep items">
            {#each rows as row (row.item.id)}
              {@const it = row.item}
              {@const st = stockStatus(it.status, it.trackStock)}
              <li class="flex flex-col gap-2 py-3">
                <div class="flex items-start justify-between gap-3">
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground tabular-nums"
                      >{it.name} · {q(it.stockBase, it.baseUnit, it.displayUnit)}</span
                    >
                    <span class="text-xs text-muted-foreground tabular-nums"
                      >{row.yieldBase
                        ? `Batch ${q(row.yieldBase, it.baseUnit, it.displayUnit)}`
                        : 'No recipe'} · {row.lastProducedAt
                        ? `made ${clock(row.lastProducedAt)}`
                        : 'never made'}</span
                    >
                  </span>
                  <Badge tone={st.tone} class="shrink-0">{st.label}</Badge>
                </div>
                <div class="flex gap-2">
                  <Button variant="outline" class="flex-1" onclick={() => openRecipe(row)}
                    >Recipe</Button
                  >
                  {#if access.produce}
                    <Button class="flex-1" disabled={!canProduce(row)} onclick={() => produce(row)}
                      ><Icon name="kitchen" size={16} />Produce</Button
                    >
                  {/if}
                </div>
                {#if access.produce && !canProduce(row)}
                  <p class="text-xs text-muted-foreground">{whyNot(row)}</p>
                {/if}
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    </section>

    <section aria-labelledby="batches-h" class="flex flex-col gap-3">
      <h2 id="batches-h" class="text-base font-semibold text-foreground">Recent batches</h2>
      <SectionView
        state={batchesSection}
        noun="batches"
        featureLabel="Inventory"
        onRetry={() => batches.refetch()}
        retrying={batches.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-28" /><Skeleton class="h-4 w-40" /><Skeleton
                  class="ml-auto h-4 w-20"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <p class="text-sm text-muted-foreground">
            No batches yet. Each one you produce shows here with its yield against the recipe.
          </p>
        {/snippet}
        {#snippet data(d)}
          <div class="overflow-x-auto max-md:hidden">
            <table class="w-full border-collapse text-[0.875rem]">
              <caption class="sr-only">Recent batches, newest first</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Time</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Item</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Batches</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Planned</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Actual</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Yield</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden">By</th>
                  {#if access.seeCost}<th scope="col" class="py-2 text-right font-medium">Cost</th
                    >{/if}
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.batches as b (b.id)}
                  <tr>
                    <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                      >{clock(b.producedAt)}</td
                    >
                    <td class="py-3 pr-3 font-medium text-foreground">
                      {b.prepItemName}
                      {#if b.note}<span class="block text-xs font-normal text-muted-foreground"
                          >{b.note}</span
                        >{/if}
                    </td>
                    <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                      >×{b.batches.replace(/\.?0+$/, '')}</td
                    >
                    <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                      >{q(b.plannedYieldBase, b.baseUnit, b.displayUnit)}</td
                    >
                    <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums"
                      >{q(b.actualYieldBase, b.baseUnit, b.displayUnit)}</td
                    >
                    <td class="py-3 pr-3 tabular-nums">
                      <span class="flex items-center gap-2">
                        <Badge tone={b.outsideTolerance ? 'warning' : 'success'}
                          >{b.outsideTolerance ? 'Outside band' : 'Within band'}</Badge
                        >
                        <span class="text-muted-foreground">{pct(b.yieldVariancePct)} %</span>
                      </span>
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground max-xl:hidden">{b.producedBy}</td>
                    {#if access.seeCost}
                      <td class="py-3 text-right text-foreground tabular-nums"
                        >{b.ingredientsValue
                          ? formatMoney(b.ingredientsValue, p.currency)
                          : '—'}</td
                      >
                    {/if}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label="Recent batches">
            {#each d.batches as b (b.id)}
              <li class="flex items-start justify-between gap-3 py-3">
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="truncate text-[0.9375rem] font-medium text-foreground tabular-nums"
                    >{b.prepItemName} · {q(b.actualYieldBase, b.baseUnit, b.displayUnit)}</span
                  >
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{pct(b.yieldVariancePct)} % against {q(
                      b.plannedYieldBase,
                      b.baseUnit,
                      b.displayUnit,
                    )} · {clock(b.producedAt)}</span
                  >
                  {#if b.note}<span class="text-xs text-muted-foreground">{b.note}</span>{/if}
                </span>
                <span class="flex shrink-0 flex-col items-end gap-1">
                  <Badge tone={b.outsideTolerance ? 'warning' : 'success'}
                    >{b.outsideTolerance ? 'Outside band' : 'Within band'}</Badge
                  >
                  {#if access.seeCost && b.ingredientsValue}
                    <span class="text-sm text-foreground tabular-nums"
                      >{formatMoney(b.ingredientsValue, p.currency)}</span
                    >
                  {/if}
                </span>
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    </section>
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
