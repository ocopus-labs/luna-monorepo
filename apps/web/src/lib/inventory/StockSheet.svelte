<script lang="ts">
  import {
    archiveInventoryItem,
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
    FactList,
    Icon,
    ListSkeleton,
    Sheet,
    Skeleton,
    toast,
    type Fact,
  } from '@ocopus/ui';
  import { businessVertical } from '$lib/i18n/vertical';
  import type { InventoryAccess, InventoryPage } from './access';
  import {
    categoryLabel,
    kindLabel,
    movementRef,
    movementWhat,
    stockStatus,
    type MovementKind,
  } from './format';
  import { m } from '@ocopus/i18n/messages';
  import { coverText, unitFamilyLabel } from './labels';
  import ItemForm from './ItemForm.svelte';
  import MovementDialog from './MovementDialog.svelte';
  import StockElsewhere from './StockElsewhere.svelte';

  /**
   * One stock item (inventory-brief §5.1 item sheet; UI-4b): the facts row
   * (on hand, reorder level, days of cover, value or last count), quick
   * actions by role, the details, "Used in" (a shop: "Sold as") from the
   * recipes (read-only, links to the catalog) and the paged movements. `?new=1` and Edit open the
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
    enabled: !!itemId && access.usedIn,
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

  const vertical = $derived(businessVertical());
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
      toast.success(m.inv_toast_archived({ name: it.name }));
      archiveOpen = false;
      onClose();
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      archiving = false;
    }
  }

  const facts = $derived.by<Fact[]>(() => {
    if (!it) return [];
    const out: Fact[] = [
      {
        id: 'onHand',
        label: m.inv_on_hand(),
        value: it.trackStock ? q(it.stockBase) : m.inv_status_not_tracked(),
        tone: it.trackStock && Number(it.stockBase) < 0 ? 'destructive' : 'default',
      },
    ];
    if (it.trackStock) {
      out.push({
        id: 'par',
        label: m.inv_ui_reorder_level(),
        value: Number(it.parBase) > 0 ? q(it.parBase) : m.inv_ui_not_set(),
      });
      const cover = coverText(it);
      if (cover) out.push({ id: 'days', label: m.inv_ui_days_of_cover(), value: cover });
    }
    if (access.seeCost && it.value)
      out.push({
        id: 'value',
        label: m.inv_value_on_hand(),
        value: signedMoneyLabel(it.value, p.currency),
      });
    else
      out.push({
        id: 'counted',
        label: m.inv_last_counted(),
        value: it.lastCountedAt
          ? formatDate(it.lastCountedAt, { timeZone: p.timezone })
          : m.inv_never(),
      });
    return out;
  });

  const tolerance = $derived.by(() => {
    if (!it) return '';
    if (it.tolerancePct === null && it.toleranceAbsBase === null) return m.inv_category_default();
    const pct = it.tolerancePct ? `±${it.tolerancePct.replace(/\.00$/, '')} %` : null;
    const abs = it.toleranceAbsBase ? q(it.toleranceAbsBase) : null;
    return pct && abs ? m.inv_sheet_tol_or({ pct, abs }) : (pct ?? abs ?? '');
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
        <Sheet.Title class="text-xl font-semibold tracking-tight"
          >{m.inv_new_stock_item()}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground"
          >{m.inv_sheet_new_lead()}</Sheet.Description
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
      <div class="flex flex-col gap-5 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">{m.inv_sheet_loading()}</Sheet.Title>
        <Skeleton class="h-6 w-48" />
        <FactList label={m.inv_stock_item()} facts={[]} loading skeleton={3} />
        <ListSkeleton rows={6} plain />
      </div>
    {:else if item.isError || !it}
      <div class="p-6">
        <Sheet.Title class="sr-only">{m.inv_stock_item()}</Sheet.Title>
        <ErrorState
          title={m.inv_sheet_load_error()}
          message={item.error?.message ?? ''}
          onRetry={() => item.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else if editing}
      <header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight"
          >{m.inv_edit_name({ name: it.name })}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground"
          >{m.inv_on_hand_qty({ qty: q(it.stockBase) })}</Sheet.Description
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
          {#if !it.isActive}<Badge tone="neutral">{m.inv_archived()}</Badge>{/if}
        </div>
        <Sheet.Description class="-mt-2 text-sm text-muted-foreground"
          >{it.trackStock
            ? [categoryLabel(it.category), it.sku].join(' · ')
            : m.inv_sheet_untracked()}</Sheet.Description
        >
        <FactList label={m.inv_stock_item()} {facts} />
        {#if status?.hint}<p class="text-sm text-destructive-soft-foreground">{status.hint}</p>{/if}
        {#if access.stockElsewhere && it.trackStock}
          <StockElsewhere
            {client}
            businessId={p.businessId}
            target={{ inventoryItemId: it.id }}
            name={it.name}
            class="self-start"
          />
        {/if}
        {#if it.isActive && it.trackStock && (access.move || access.manage)}
          <div class="flex flex-wrap gap-2">
            {#if access.move}
              <Button variant="outline" onclick={() => act('add')}
                ><Icon name="plus" size={16} />{m.inv_add_stock()}</Button
              >
              {#if access.logWaste}
                <Button variant="outline" onclick={() => act('waste')}
                  ><Icon name="trash" size={16} />{m.inv_ui_write_off_action({ vertical })}</Button
                >
              {/if}
            {/if}
            {#if access.adjust}
              <Button variant="outline" onclick={() => act('adjust')}
                ><Icon name="tune" size={16} />{m.inv_adjust_action()}</Button
              >
            {/if}
            {#if access.managePurchasing && it.kind !== 'prep'}
              <Button
                variant="outline"
                href="{p.tenant}/inventory/purchase-orders/new?items={it.id}"
                ><Icon name="cart" size={16} />{m.inv_add_to_po()}</Button
              >
            {/if}
          </div>
        {/if}
        {#if it.kind === 'prep' && access.prep}
          <p class="text-sm text-muted-foreground">
            {m.inv_sheet_prep_made()}
            <Button
              variant="link"
              href="{p.tenant}/inventory/prep?item={it.id}"
              class="h-auto min-h-11 px-0 align-baseline">{m.inv_sheet_recipe_batches()}</Button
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
          {@render row(m.inv_kind(), kindLabel(it.kind))}
          {@render row(m.inv_category(), categoryLabel(it.category))}
          {@render row(m.inv_sku(), it.sku)}
          {#if it.barcode}{@render row(m.inv_item_barcode(), it.barcode)}{/if}
          {@render row(
            m.inv_unit(),
            m.inv_sheet_unit_value({
              family: unitFamilyLabel(
                it.baseUnit === 'g' || it.baseUnit === 'ml' ? it.baseUnit : 'pc',
              ),
              unit:
                it.displayUnit === 'l' ? 'L' : it.displayUnit === 'piece' ? 'pc' : it.displayUnit,
            }),
          )}
          {#if it.units.length}{@render row(
              m.inv_units(),
              describeUnits(it.units, it.baseUnit),
            )}{/if}
          {#if vertical !== 'retail'}
            <!-- Restaurant words: a shop's pieces have no yield or count tolerance band. -->
            {@render row(
              m.inv_yield(),
              m.inv_yield_usable({ pct: it.yieldPct.replace(/\.00$/, '') }),
            )}
            {@render row(m.inv_tolerance(), tolerance)}
          {/if}
          {#if access.seeCost}
            {@render row(
              m.inv_avg_cost(),
              unitCostLabel(it.avgCostBase, it.displayUnit, it.baseUnit, p.currency),
            )}
            {@render row(
              m.inv_last_cost(),
              unitCostLabel(it.lastCostBase, it.displayUnit, it.baseUnit, p.currency),
            )}
          {/if}
          {#if access.seeCost && it.value}
            {@render row(
              m.inv_last_counted(),
              it.lastCountedAt
                ? formatDate(it.lastCountedAt, { timeZone: p.timezone })
                : m.inv_never(),
            )}
          {/if}
        </dl>

        {#if access.usedIn}
          <section class="flex flex-col gap-2 border-t px-6 py-5" aria-labelledby="used-h">
            <h3 id="used-h" class="text-sm font-semibold text-foreground">
              {m.inv_ui_used_in({ vertical })}
            </h3>
            <SectionView
              state={usedInSection}
              noun={m.inv_noun_recipes()}
              level={3}
              onRetry={() => usedIn.refetch()}
              retrying={usedIn.isFetching}
            >
              {#snippet loading()}<ListSkeleton rows={2} plain />{/snippet}
              {#snippet empty()}
                <p class="text-sm text-muted-foreground">
                  {m.inv_ui_used_in_empty({ vertical })}
                </p>
              {/snippet}
              {#snippet data(rows)}
                <ul class="divide-y" aria-label={m.inv_sheet_recipes_using({ name: it.name })}>
                  {#each rows as u (u.recipeId)}
                    <li class="flex items-center justify-between gap-3 py-1">
                      {#if u.prepItemId}
                        <Button
                          variant="link"
                          href="{p.tenant}/inventory?item={u.prepItemId}"
                          class="h-auto min-h-11 justify-start px-0 text-left font-medium"
                        >
                          {u.prepItemName ?? m.inv_sheet_a_prep_item()}<span
                            class="font-normal text-muted-foreground"
                            >&nbsp;· {m.inv_sheet_prep_per_batch()}</span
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
                          >{u.optionName ?? m.inv_sheet_shared_option()}</span
                        >
                      {/if}
                      <span class="shrink-0 text-sm text-muted-foreground tabular-nums"
                        >{u.mode === 'add'
                          ? m.inv_sheet_qty_extra({
                              qty: formatQuantity(u.qtyBase, it.baseUnit, u.unit),
                            })
                          : formatQuantity(u.qtyBase, it.baseUnit, u.unit)}</span
                      >
                    </li>
                  {/each}
                </ul>
              {/snippet}
            </SectionView>
          </section>
        {/if}

        <section class="flex flex-col gap-2 border-t px-6 py-5" aria-labelledby="moves-h">
          <h3 id="moves-h" class="text-sm font-semibold text-foreground">{m.inv_movements()}</h3>
          <SectionView
            state={movesSection}
            noun={m.inv_noun_movements()}
            level={3}
            onRetry={() => moves.refetch()}
            retrying={moves.isFetching}
          >
            {#snippet loading()}<ListSkeleton rows={4} plain />{/snippet}
            {#snippet empty()}<p class="text-sm text-muted-foreground">
                {m.inv_sheet_moves_empty()}
              </p>{/snippet}
            {#snippet data(md)}
              <ul class="divide-y" aria-label={m.inv_sheet_moves_of({ name: it.name })}>
                {#each md.movements as mv (mv.id)}
                  <li class="flex items-start justify-between gap-3 py-2.5">
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <span class="text-sm text-foreground">
                        {#if mv.orderId}
                          <Button
                            variant="link"
                            href="{p.tenant}/orders/{mv.orderId}"
                            class="h-auto min-h-11 justify-start px-0 text-left font-medium"
                            >{movementWhat(mv)}</Button
                          >
                        {:else}{movementWhat(mv)}{/if}
                      </span>
                      <span class="text-xs text-muted-foreground"
                        >{clock(mv.performedAt)} · {mv.performedBy}{mv.note && !movementRef(mv)
                          ? ` · ${mv.note}`
                          : ''}</span
                      >
                    </div>
                    <div class="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
                      <span class="text-sm font-medium text-foreground"
                        >{signedQuantity(mv.qtyBase, it.baseUnit, it.displayUnit)}</span
                      >
                      <span class="text-xs text-muted-foreground">
                        {mv.stockAfterBase !== null
                          ? m.inv_sheet_qty_after({ qty: q(mv.stockAfterBase) })
                          : ''}{access.seeCost && mv.value
                          ? ` · ${signedMoneyLabel(mv.value, p.currency)}`
                          : ''}
                      </span>
                    </div>
                  </li>
                {/each}
              </ul>
              {#if md.total > MOVES}
                <nav
                  class="flex items-center justify-between text-xs text-muted-foreground"
                  aria-label={m.inv_sheet_move_pages()}
                >
                  <span class="tabular-nums"
                    >{m.inv_rows_range({
                      from: movesOffset + 1,
                      to: Math.min(md.total, movesOffset + MOVES),
                      total: md.total,
                    })}</span
                  >
                  <span class="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={movesOffset === 0}
                      onclick={() => (movesOffset = Math.max(0, movesOffset - MOVES))}
                      >{m.inv_newer()}</Button
                    >
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={movesOffset + MOVES >= md.total}
                      onclick={() => (movesOffset += MOVES)}>{m.inv_older()}</Button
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
            <Button variant="destructive-ghost" onclick={() => (archiveOpen = true)}
              >{m.inv_archive()}</Button
            >
          {:else}<span></span>{/if}
          {#if access.manage}
            <Button variant="outline" onclick={() => (editing = true)}
              ><Icon name="edit" size={16} />{m.common_edit()}</Button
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
    title={m.inv_archive_title({ name: it.name })}
    description={m.inv_archive_desc()}
    confirmLabel={m.inv_archive()}
    tone="destructive"
    busy={archiving}
    onConfirm={archive}
  />
{/if}
