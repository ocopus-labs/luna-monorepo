<script lang="ts">
  import {
    archiveInventoryItem,
    daysLeftLabel,
    describeUnits,
    fetchInventoryItem,
    fetchMovements,
    fetchUsedIn,
    formatDate,
    formatDateTime,
    formatQuantity,
    invalidateInventory,
    inventoryKeys,
    signedMoneyLabel,
    signedQuantity,
    toPresentedError,
    unitCostLabel,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { toSectionState } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import {
    Badge,
    Button,
    ConfirmDialog,
    ErrorState,
    Icon,
    Sheet,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import type { InventoryAccess, InventoryPage } from './access';
  import {
    categoryLabel,
    kindLabel,
    movementRef,
    movementWhat,
    stockStatus,
    type MovementKind,
  } from './format';
  import ItemForm from './ItemForm.svelte';
  import MovementDialog from './MovementDialog.svelte';

  /**
   * One stock item (inventory-brief §5.1 item sheet): on hand big, quick
   * actions by role, label/value rows, "Used in" from the recipes (read-only,
   * links to the catalog) and the paged movements. `?new=1` and Edit open the
   * item form in the same sheet. Costs only for the roles that see them.
   */
  interface Props {
    page: InventoryPage;
    access: InventoryAccess;
    client: PolicyClient;
    itemId: string | null;
    creating: boolean;
    onClose: () => void;
    onCreated: (id: string) => void;
  }
  let { page: p, access, client, itemId, creating, onClose, onCreated }: Props = $props();
  const queryClient = useQueryClient();

  const open = $derived(!!itemId || creating);
  let editing = $state(false);
  let movementKind = $state<MovementKind>('add');
  let movementOpen = $state(false);
  let archiveOpen = $state(false);
  let archiving = $state(false);
  let movesOffset = $state(0);
  const MOVES = 20;

  $effect(() => {
    void itemId;
    editing = false;
    movesOffset = 0;
  });

  const item = createQuery(() => ({
    queryKey: inventoryKeys.item(p.businessId, itemId ?? ''),
    queryFn: () => fetchInventoryItem(client, p.businessId, itemId!),
    enabled: !!itemId,
  }));
  const usedIn = createQuery(() => ({
    queryKey: inventoryKeys.usedIn(p.businessId, itemId ?? ''),
    queryFn: () => fetchUsedIn(client, p.businessId, itemId!),
    enabled: !!itemId,
  }));
  const moves = createQuery(() => ({
    queryKey: inventoryKeys.movements(p.businessId, itemId ?? '', movesOffset),
    queryFn: () => fetchMovements(client, p.businessId, itemId!, movesOffset, MOVES),
    enabled: !!itemId,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchMovements>> | undefined) => prev,
  }));
  const usedInSection = $derived(toSectionState(usedIn));
  const movesSection = $derived(
    toSectionState(moves, { isEmpty: (d) => d.movements.length === 0 }),
  );

  const it = $derived(item.data);
  const status = $derived(it ? stockStatus(it.status, it.trackStock) : null);
  const q = (base: string | null | undefined) =>
    it ? formatQuantity(base, it.baseUnit, it.displayUnit) : '—';
  const clock = (iso: string) => formatDateTime(iso, { timeZone: p.timezone });

  function act(kind: MovementKind) {
    movementKind = kind;
    movementOpen = true;
  }

  async function archive() {
    if (!it) return;
    archiving = true;
    try {
      await archiveInventoryItem(client, p.businessId, it.id);
      await invalidateInventory(queryClient, p.businessId);
      toast.success(`${it.name} archived`);
      archiveOpen = false;
      onClose();
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      archiving = false;
    }
  }

  const tolerance = $derived.by(() => {
    if (!it) return '';
    if (it.tolerancePct === null && it.toleranceAbsBase === null) return 'Category default';
    const pct = it.tolerancePct ? `±${it.tolerancePct.replace(/\.00$/, '')} %` : null;
    const abs = it.toleranceAbsBase ? q(it.toleranceAbsBase) : null;
    return [pct, abs].filter(Boolean).join(' or ');
  });
</script>

<Sheet.Root
  {open}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    {#if creating}
      <header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight">New stock item</Sheet.Title>
        <Sheet.Description class="text-sm text-muted-foreground"
          >An ingredient, a pack you sell, or a supply.</Sheet.Description
        >
      </header>
      <div class="flex-1 overflow-y-auto">
        <ItemForm
          item={null}
          businessId={p.businessId}
          currency={p.currency}
          {client}
          canCost={access.manage && access.seeCost}
          onSaved={(saved) => onCreated(saved.id)}
          onCancel={onClose}
        />
      </div>
    {:else if item.isPending}
      <div class="flex flex-col gap-4 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">Loading the item…</Sheet.Title>
        <Skeleton class="h-6 w-40" /><Skeleton class="h-10 w-32" /><Skeleton class="h-5 w-48" />
        <div class="flex gap-2">
          {#each [0, 1, 2] as i (i)}<Skeleton class="h-11 w-28 rounded-lg" />{/each}
        </div>
        <div class="divide-y">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}<div class="flex justify-between py-3">
              <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-28" />
            </div>{/each}
        </div>
      </div>
    {:else if item.isError || !it}
      <div class="p-6">
        <Sheet.Title class="sr-only">Stock item</Sheet.Title>
        <ErrorState
          title="Couldn’t load this item"
          message={item.error?.message ?? ''}
          onRetry={() => item.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else if editing}
      <header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight">Edit {it.name}</Sheet.Title>
        <Sheet.Description class="text-sm text-muted-foreground"
          >{q(it.stockBase)} on hand</Sheet.Description
        >
      </header>
      <div class="flex-1 overflow-y-auto">
        <ItemForm
          item={it}
          businessId={p.businessId}
          currency={p.currency}
          {client}
          canCost={access.manage && access.seeCost}
          onSaved={() => (editing = false)}
          onCancel={() => (editing = false)}
        />
      </div>
    {:else}
      <header class="flex flex-col gap-3 border-b px-6 pt-6 pb-5">
        <div class="flex flex-wrap items-center gap-2">
          <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
            >{it.name}</Sheet.Title
          >
          {#if status}<Badge tone={status.tone}>{status.label}</Badge>{/if}
          {#if !it.isActive}<Badge tone="neutral">Archived</Badge>{/if}
        </div>
        <div class="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <p
            class="text-[2rem] leading-10 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
          >
            {it.trackStock ? q(it.stockBase) : 'Not tracked'}
          </p>
          {#if it.trackStock}
            <Sheet.Description class="text-sm text-muted-foreground tabular-nums">
              Low below {q(it.parBase)} · {daysLeftLabel(it.daysLeft)}{it.daysLeft ? ' left' : ''}
            </Sheet.Description>
          {:else}
            <Sheet.Description class="text-sm text-muted-foreground"
              >Costed in recipes, never moved.</Sheet.Description
            >
          {/if}
        </div>
        {#if status?.hint}<p class="text-sm text-destructive-soft-foreground">{status.hint}</p>{/if}
        {#if it.isActive && it.trackStock && (access.move || access.manage)}
          <div class="flex flex-wrap gap-2">
            {#if access.move}
              <Button variant="outline" onclick={() => act('add')}
                ><Icon name="plus" size={16} />Add stock</Button
              >
              <Button variant="outline" onclick={() => act('waste')}
                ><Icon name="trash" size={16} />Log waste</Button
              >
            {/if}
            {#if access.adjust}
              <Button variant="outline" onclick={() => act('adjust')}
                ><Icon name="tune" size={16} />Adjust</Button
              >
            {/if}
            {#if access.managePurchasing && it.kind !== 'prep'}
              <Button
                variant="outline"
                href="{p.tenant}/inventory/purchase-orders/new?items={it.id}"
                ><Icon name="cart" size={16} />Add to PO</Button
              >
            {/if}
          </div>
        {/if}
        {#if it.kind === 'prep' && access.prep}
          <p class="text-sm text-muted-foreground">
            Made in the kitchen from its batch recipe.
            <Button
              variant="link"
              href="{p.tenant}/inventory/prep?item={it.id}"
              class="h-auto min-h-11 px-0 align-baseline">Recipe and batches</Button
            >
          </p>
        {/if}
      </header>

      <div class="flex-1 overflow-y-auto">
        <dl class="divide-y px-6 text-[0.9375rem]">
          {#snippet row(label: string, value: string)}
            <div class="flex items-start justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{label}</dt>
              <dd class="text-right text-foreground tabular-nums">{value}</dd>
            </div>
          {/snippet}
          {@render row('Kind', kindLabel(it.kind))}
          {@render row('Category', categoryLabel(it.category))}
          {@render row('SKU', it.sku)}
          {#if it.barcode}{@render row('Barcode', it.barcode)}{/if}
          {@render row(
            'Unit',
            `${it.baseUnit === 'g' ? 'Weight' : it.baseUnit === 'ml' ? 'Volume' : 'Count'} · shown in ${it.displayUnit === 'l' ? 'L' : it.displayUnit === 'piece' ? 'pc' : it.displayUnit}`,
          )}
          {#if it.units.length}{@render row('Units', describeUnits(it.units, it.baseUnit))}{/if}
          {@render row('Yield', `${it.yieldPct.replace(/\.00$/, '')} % usable`)}
          {@render row('Tolerance', tolerance)}
          {#if access.seeCost}
            {@render row(
              'Average cost',
              unitCostLabel(it.avgCostBase, it.displayUnit, it.baseUnit, p.currency),
            )}
            {@render row(
              'Last cost',
              unitCostLabel(it.lastCostBase, it.displayUnit, it.baseUnit, p.currency),
            )}
            {#if it.value}{@render row(
                'Value on hand',
                signedMoneyLabel(it.value, p.currency),
              )}{/if}
          {/if}
          {@render row(
            'Last counted',
            it.lastCountedAt ? formatDate(it.lastCountedAt, { timeZone: p.timezone }) : 'Never',
          )}
        </dl>

        <section class="flex flex-col gap-2 border-t px-6 py-5" aria-labelledby="used-h">
          <h3 id="used-h" class="text-sm font-semibold text-foreground">Used in</h3>
          <SectionView
            state={usedInSection}
            noun="recipes"
            level={3}
            onRetry={() => usedIn.refetch()}
            retrying={usedIn.isFetching}
          >
            {#snippet loading()}<Skeleton class="h-5 w-48" /><Skeleton class="h-5 w-40" />{/snippet}
            {#snippet empty()}
              <p class="text-sm text-muted-foreground">
                No recipe uses it yet. Add it to a dish in the menu.
              </p>
            {/snippet}
            {#snippet data(rows)}
              <ul class="divide-y" aria-label="Recipes using {it.name}">
                {#each rows as u (u.recipeId)}
                  <li class="flex items-center justify-between gap-3 py-1">
                    {#if u.prepItemId}
                      <Button
                        variant="link"
                        href="{p.tenant}/inventory?item={u.prepItemId}"
                        class="h-auto min-h-11 justify-start px-0 text-left font-medium"
                      >
                        {u.prepItemName ?? 'A prep item'}<span
                          class="font-normal text-muted-foreground">&nbsp;· prep, per batch</span
                        >
                      </Button>
                    {:else if u.menuItemId}
                      <Button
                        variant="link"
                        href="{p.tenant}/menu/items/{u.menuItemId}"
                        class="h-auto min-h-11 justify-start px-0 text-left font-medium"
                      >
                        {u.menuItemName}{#if u.optionName}<span
                            class="font-normal text-muted-foreground">&nbsp;· {u.optionName}</span
                          >{/if}
                      </Button>
                    {:else}
                      <span class="py-3 text-sm text-foreground"
                        >{u.optionName ?? 'Shared option'}</span
                      >
                    {/if}
                    <span class="shrink-0 text-sm text-muted-foreground tabular-nums"
                      >{formatQuantity(u.qtyBase, it.baseUnit, u.unit)}{u.mode === 'add'
                        ? ' extra'
                        : ''}</span
                    >
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SectionView>
        </section>

        <section class="flex flex-col gap-2 border-t px-6 py-5" aria-labelledby="moves-h">
          <h3 id="moves-h" class="text-sm font-semibold text-foreground">Movements</h3>
          <SectionView
            state={movesSection}
            noun="movements"
            level={3}
            onRetry={() => moves.refetch()}
            retrying={moves.isFetching}
          >
            {#snippet loading()}
              {#each [0, 1, 2, 3] as i (i)}<div class="flex justify-between py-2">
                  <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-16" />
                </div>{/each}
            {/snippet}
            {#snippet empty()}<p class="text-sm text-muted-foreground">
                Nothing has moved yet.
              </p>{/snippet}
            {#snippet data(md)}
              <ul class="divide-y" aria-label="Movements of {it.name}">
                {#each md.movements as m (m.id)}
                  <li class="flex items-start justify-between gap-3 py-2.5">
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <span class="text-sm text-foreground">
                        {#if m.orderId}
                          <Button
                            variant="link"
                            href="{p.tenant}/orders/{m.orderId}"
                            class="h-auto min-h-11 justify-start px-0 text-left font-medium"
                            >{movementWhat(m)}</Button
                          >
                        {:else}{movementWhat(m)}{/if}
                      </span>
                      <span class="text-xs text-muted-foreground"
                        >{clock(m.performedAt)} · {m.performedBy}{m.note && !movementRef(m)
                          ? ` · ${m.note}`
                          : ''}</span
                      >
                    </div>
                    <div class="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
                      <span class="text-sm font-medium text-foreground"
                        >{signedQuantity(m.qtyBase, it.baseUnit, it.displayUnit)}</span
                      >
                      <span class="text-xs text-muted-foreground">
                        {m.stockAfterBase !== null
                          ? `${q(m.stockAfterBase)} after`
                          : ''}{access.seeCost && m.value
                          ? ` · ${signedMoneyLabel(m.value, p.currency)}`
                          : ''}
                      </span>
                    </div>
                  </li>
                {/each}
              </ul>
              {#if md.total > MOVES}
                <nav
                  class="flex items-center justify-between text-xs text-muted-foreground"
                  aria-label="Movement pages"
                >
                  <span class="tabular-nums"
                    >{movesOffset + 1}–{Math.min(md.total, movesOffset + MOVES)} of {md.total} rows</span
                  >
                  <span class="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={movesOffset === 0}
                      onclick={() => (movesOffset = Math.max(0, movesOffset - MOVES))}>Newer</Button
                    >
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={movesOffset + MOVES >= md.total}
                      onclick={() => (movesOffset += MOVES)}>Older</Button
                    >
                  </span>
                </nav>
              {/if}
            {/snippet}
          </SectionView>
        </section>
      </div>

      {#if it.isActive && (access.manage || access.archive)}
        <footer class="flex justify-between gap-2 border-t px-6 py-4">
          {#if access.archive}
            <Button variant="destructive-ghost" onclick={() => (archiveOpen = true)}>Archive</Button
            >
          {:else}<span></span>{/if}
          {#if access.manage}
            <Button variant="outline" onclick={() => (editing = true)}
              ><Icon name="edit" size={16} />Edit</Button
            >
          {/if}
        </footer>
      {/if}
    {/if}
  </Sheet.Content>
</Sheet.Root>

{#if it}
  <MovementDialog
    bind:open={movementOpen}
    kind={movementKind}
    item={it}
    businessId={p.businessId}
    currency={p.currency}
    {client}
    canCost={access.adjust && access.seeCost}
    seeCost={access.seeCost}
  />
  <ConfirmDialog
    bind:open={archiveOpen}
    title="Archive {it.name}?"
    description="It leaves the stock list. Recipes that use it keep it, and sales still draw from it until you change them."
    confirmLabel="Archive"
    tone="destructive"
    busy={archiving}
    onConfirm={archive}
  />
{/if}
