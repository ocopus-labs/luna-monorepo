<script lang="ts">
  import { lineProblemText } from '$lib/catalog/recipe/line-problem';
  import {
    ApiError,
    entryUnitsFor,
    fetchPrepRecipe,
    formatMoney,
    formatQuantity,
    inUnit,
    invalidatePurchasing,
    lineDraftFrom,
    purchasingKeys,
    qtyForWire,
    recipeLineBody,
    savePrepRecipe,
    toMilli,
    toPresentedError,
    toSectionState,
    unitCostLabel,
    type InventoryItem,
    type PolicyClient,
    type PrepRecipe,
    type RecipeLineDraft,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, ConfirmDialog, Dialog, Skeleton, toast } from '@ocopus/ui';
  import RecipeLines from '$lib/catalog/recipe/RecipeLines.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { m } from '@ocopus/i18n/messages';
  import QtyUnitField from './QtyUnitField.svelte';

  /**
   * A prep item's batch recipe (inventory-brief §5.8, §6.3, D18): how much
   * one batch makes and what it's made from, `[qty] [unit] ingredient` rows
   * as on a dish's recipe. Line costs, the batch cost and the planned cost
   * per unit are the server's, for the roles that see costs. Prep items may
   * use other prep items, never themselves (422 RECIPE_CYCLE).
   */
  interface Props {
    open: boolean;
    item: InventoryItem;
    businessId: string;
    currency: string;
    client: PolicyClient;
    seeCost: boolean;
    readOnly: boolean;
  }
  let {
    open = $bindable(false),
    item,
    businessId,
    currency,
    client,
    seeCost,
    readOnly,
  }: Props = $props();
  const queryClient = useQueryClient();

  const recipeQ = createQuery(() => ({
    queryKey: purchasingKeys.prepRecipe(businessId, item.id),
    queryFn: () => fetchPrepRecipe(client, businessId, item.id),
    enabled: open,
  }));
  // A missing recipe is a valid start (a new one), never "empty".
  const recipeSection = $derived(toSectionState(recipeQ, { isEmpty: () => false }));

  let lines = $state<RecipeLineDraft[]>([]);
  let yieldQty = $state('');
  let yieldUnit = $state('');
  let errors = $state<Record<number, string>>({});
  let yieldError = $state<string | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let removeOpen = $state(false);
  let seededFor = $state<string | null>(null);

  function seed(r: PrepRecipe | null) {
    lines = (r?.lines ?? []).map((l) => lineDraftFrom(l as never));
    yieldUnit = item.displayUnit;
    yieldQty = r ? inUnit(r.yieldBase, item.displayUnit, item.baseUnit, item.units) : '';
    errors = {};
    yieldError = null;
    error = null;
  }
  // Seed once per open, when the recipe has loaded (never re-seed mid-edit).
  $effect(() => {
    if (!open) {
      seededFor = null;
      return;
    }
    if (recipeQ.isSuccess && seededFor !== item.id) {
      seed(recipeQ.data);
      seededFor = item.id;
    }
  });

  const units = $derived.by(() => {
    const list = entryUnitsFor(item.baseUnit, item.units);
    return list.some((u) => u.value === item.displayUnit)
      ? list
      : [{ value: item.displayUnit, label: item.displayUnit }, ...list];
  });
  const r = $derived(recipeQ.data ?? null);

  function validate(): boolean {
    const e: Record<number, string> = {};
    lines.forEach((l, i) => {
      const p = lineProblemText(l);
      if (p) e[i] = p;
    });
    errors = e;
    const y = yieldQty.trim();
    yieldError =
      !/^\d+(\.\d{1,3})?$/.test(y) || (toMilli(y) ?? 0n) <= 0n ? m.inv_prep_err_yield() : null;
    return Object.keys(e).length === 0 && !yieldError;
  }

  async function save(remove = false) {
    if (busy) return;
    if (!remove && !lines.length) {
      error = m.inv_prep_err_no_lines();
      return;
    }
    if (!remove && !validate()) return;
    busy = true;
    error = null;
    try {
      await savePrepRecipe(client, businessId, item.id, {
        yieldQty: remove ? 1 : qtyForWire(yieldQty),
        yieldUnit: remove ? item.displayUnit : yieldUnit,
        lines: remove ? [] : lines.map(recipeLineBody),
      });
      await invalidatePurchasing(queryClient, businessId);
      toast.success(
        remove
          ? m.inv_prep_toast_removed({ name: item.name })
          : m.inv_prep_toast_saved({ name: item.name }),
      );
      removeOpen = false;
      open = false;
    } catch (e) {
      if (e instanceof ApiError) {
        const d = (e.details ?? {}) as { lineIndex?: unknown; field?: unknown };
        if (typeof d.lineIndex === 'number') {
          errors = { ...errors, [d.lineIndex]: e.message };
          error = m.inv_fix_marked_row();
        } else if (d.field === 'yieldUnit' || d.field === 'yieldQty') {
          yieldError = e.message;
        } else error = e.code === 'RECIPE_CYCLE' ? e.message : toPresentedError(e).message;
      } else error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-2xl">
    <div class="flex flex-col gap-5">
      <Dialog.Header>
        <Dialog.Title>{m.inv_prep_recipe_title({ name: item.name })}</Dialog.Title>
        <Dialog.Description>{m.inv_prep_recipe_lead()}</Dialog.Description>
      </Dialog.Header>

      <SectionView
        state={recipeSection}
        noun={m.inv_noun_the_recipe()}
        level={3}
        onRetry={() => recipeQ.refetch()}
        retrying={recipeQ.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-12 w-56" />
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-11 w-full" />{/each}
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data()}
          {#if readOnly}
            <p class="text-sm text-foreground tabular-nums">
              {r
                ? m.inv_prep_one_batch_makes_qty({
                    qty: formatQuantity(r.yieldBase, item.baseUnit, item.displayUnit),
                  })
                : m.inv_prep_no_recipe()}
            </p>
          {:else}
            <div class="max-w-sm">
              <QtyUnitField
                label={m.inv_prep_one_batch_makes()}
                bind:qty={yieldQty}
                bind:unit={yieldUnit}
                {units}
                required
                error={yieldError}
              />
            </div>
          {/if}

          <section aria-labelledby="made-h" class="flex flex-col gap-2">
            <div class="flex items-baseline justify-between gap-3">
              <h3 id="made-h" class="text-sm font-medium text-foreground">
                {m.inv_prep_made_from()}
              </h3>
              {#if seeCost && r?.batchCost}
                <span class="text-sm text-muted-foreground tabular-nums"
                  >{m.inv_prep_batch_cost({
                    amount: formatMoney(r.batchCost, currency),
                    unitCost: unitCostLabel(
                      r.plannedUnitCostBase ?? null,
                      item.displayUnit,
                      item.baseUnit,
                      currency,
                    ),
                  })}</span
                >
              {/if}
            </div>
            <RecipeLines
              bind:lines
              {businessId}
              {currency}
              label={m.inv_prep_ingredients_of({ name: item.name })}
              {readOnly}
              {seeCost}
              {errors}
              emptyText={readOnly ? m.inv_prep_no_ingredients() : m.inv_prep_no_ingredients_add()}
            />
            {#if seeCost && r && !readOnly}
              <p class="text-xs text-muted-foreground">
                {m.inv_prep_costs_note()}
              </p>
            {/if}
          </section>
        {/snippet}
      </SectionView>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer class="sm:justify-between">
        {#if !readOnly && r}
          <Button variant="destructive-ghost" onclick={() => (removeOpen = true)}
            >{m.inv_prep_remove_recipe()}</Button
          >
        {:else}<span></span>{/if}
        <span class="flex gap-2 max-sm:flex-col-reverse">
          <Button variant="outline" onclick={() => (open = false)}
            >{readOnly ? m.common_close() : m.common_cancel()}</Button
          >
          {#if !readOnly}
            <Button loading={busy} disabled={recipeQ.isPending} onclick={() => save()}
              >{m.inv_prep_save_recipe()}</Button
            >
          {/if}
        </span>
      </Dialog.Footer>
    </div>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={removeOpen}
  title={m.inv_prep_remove_title({ name: item.name })}
  description={m.inv_prep_remove_desc()}
  confirmLabel={m.common_remove()}
  tone="destructive"
  {busy}
  onConfirm={() => save(true)}
/>
