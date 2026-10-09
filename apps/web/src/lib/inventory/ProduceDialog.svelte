<script lang="ts">
  import {
    ApiError,
    entryUnitsFor,
    fetchInventorySettings,
    fetchPrepRecipe,
    formatMoney,
    formatQuantity,
    invalidatePurchasing,
    inventoryKeys,
    isNegative,
    previewOnHand,
    previewYield,
    produceBatch,
    purchasingKeys,
    qtyForWire,
    scaleBase,
    toMilli,
    toPresentedError,
    toSectionState,
    type InventoryItem,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Dialog,
    Field,
    Input,
    Skeleton,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import QtyUnitField from './QtyUnitField.svelte';

  /**
   * Produce a prep batch (inventory-brief §5.8, §9.3 E): how many batches,
   * what that takes from stock (gross by yield, from the server's recipe),
   * and what actually came out. A yield outside the business's prep
   * tolerance (default ±5 %) needs a note. Ingredients may go below zero
   * (the shelf may be right and the count wrong, D4); the row says so. The
   * cost is the server's (per batch); the prep item's new average is set by
   * the server from what the ingredients cost ÷ the actual yield.
   */
  interface Props {
    open: boolean;
    item: InventoryItem;
    businessId: string;
    currency: string;
    client: PolicyClient;
    seeCost: boolean;
  }
  let { open = $bindable(false), item, businessId, currency, client, seeCost }: Props = $props();
  const queryClient = useQueryClient();

  const recipeQ = createQuery(() => ({
    queryKey: purchasingKeys.prepRecipe(businessId, item.id),
    queryFn: () => fetchPrepRecipe(client, businessId, item.id),
    enabled: open,
  }));
  const settingsQ = createQuery(() => ({
    queryKey: inventoryKeys.settings(businessId),
    queryFn: () => fetchInventorySettings(client, businessId),
    enabled: open,
    staleTime: 60_000,
  }));

  let batches = $state('1');
  let actual = $state('');
  let unit = $state('');
  let note = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      batches = '1';
      actual = '';
      unit = item.displayUnit;
      note = '';
      error = null;
      touched = false;
      attemptKey = crypto.randomUUID();
    }
  });

  const units = $derived.by(() => {
    const list = entryUnitsFor(item.baseUnit, item.units);
    return list.some((u) => u.value === item.displayUnit)
      ? list
      : [{ value: item.displayUnit, label: item.displayUnit }, ...list];
  });
  const show = (base: string | null | undefined, b: string = item.baseUnit, d = item.displayUnit) =>
    formatQuantity(base, b, d);

  const recipe = $derived(recipeQ.data);
  const recipeSection = $derived(toSectionState(recipeQ, { isEmpty: (d) => !d }));
  const batchesOk = $derived.by(() => {
    const m = toMilli(batches.trim());
    return /^\d+(\.\d{1,3})?$/.test(batches.trim()) && m !== null && m > 0n && m <= 100_000n;
  });
  const planned = $derived(
    recipe && batchesOk ? scaleBase(recipe.yieldBase, batches.trim()) : null,
  );
  const actualBase = $derived(
    actual.trim()
      ? (previewOnHand('0', 'add', actual.trim(), unit, item.baseUnit, item.units)?.after ?? null)
      : planned,
  );
  const tolerance = $derived(settingsQ.data?.prepYieldTolerancePct ?? 5);
  const yieldCheck = $derived(
    planned && actualBase ? previewYield(planned, actualBase, tolerance) : null,
  );
  const lines = $derived(
    (recipe?.lines ?? []).map((l) => {
      const take = batchesOk ? scaleBase(l.grossBase, batches.trim()) : null;
      const left =
        take && l.trackStock
          ? (previewOnHand(l.stockBase, 'waste', take, l.baseUnit, l.baseUnit)?.after ?? null)
          : null;
      return { ...l, take, short: !!left && isNegative(left) };
    }),
  );

  const batchesError = $derived(
    touched && !batchesOk ? 'Enter how many batches, e.g. 1 or 1.5' : null,
  );
  const actualError = $derived(
    touched && actual.trim() && (!actualBase || (toMilli(actualBase) ?? 0n) <= 0n)
      ? 'Enter how much came out.'
      : null,
  );
  const noteError = $derived(
    touched && yieldCheck?.outside && !note.trim() ? 'Say why the yield is off.' : null,
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (!recipe || batchesError || actualError || noteError || busy || !batchesOk) return;
    busy = true;
    error = null;
    try {
      const result = await produceBatch(client, businessId, item.id, {
        batches: qtyForWire(batches),
        ...(actual.trim() ? { actualYield: qtyForWire(actual), actualYieldUnit: unit } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        idempotencyKey: attemptKey,
      });
      await invalidatePurchasing(queryClient, businessId);
      open = false;
      toast.success(
        result.idempotentReplay
          ? `That batch of ${item.name} was already recorded`
          : `Made ${show(result.batch.actualYieldBase)} ${item.name}`,
        { description: `${show(result.item.stockBase)} on hand now` },
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRODUCTION_NOTE_REQUIRED') {
        error = e.message;
        touched = true;
      } else if (e instanceof ApiError && e.code === 'PREP_RECIPE_MISSING') {
        error = e.message;
      } else if (e instanceof ApiError && e.code === 'STOCK_UNTRACKED') {
        error = `${item.name} doesn’t track stock. Turn tracking on in its item form first.`;
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>Produce {item.name}</Dialog.Title>
        <Dialog.Description>
          {#if recipe}
            1 batch makes {show(recipe.yieldBase)}{seeCost && recipe.batchCost
              ? ` · ${formatMoney(recipe.batchCost, currency)} per batch at today’s cost`
              : ''}
          {:else}
            {show(item.stockBase)} on hand
          {/if}
        </Dialog.Description>
      </Dialog.Header>

      <SectionView
        state={recipeSection}
        noun="the recipe"
        level={3}
        onRetry={() => recipeQ.refetch()}
        retrying={recipeQ.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-12 w-40" />
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-5 w-full" />{/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <Alert tone="warning"
            >{item.name} has no recipe yet. Add what one batch is made from before producing it.</Alert
          >
        {/snippet}
        {#snippet data()}
          <Field.Root invalid={!!batchesError} required class="max-w-48">
            <Field.Label>Batches</Field.Label>
            <Input
              bind:value={batches}
              inputmode="decimal"
              autocomplete="off"
              class="h-12 text-lg tabular-nums"
            />
            <Field.Description
              >{planned
                ? `Makes ${show(planned)} by the recipe`
                : '×1 is one recipe'}</Field.Description
            >
            <Field.Error message={batchesError ?? undefined} />
          </Field.Root>

          <section aria-labelledby="takes-h" class="flex flex-col gap-1">
            <h3 id="takes-h" class="text-sm font-medium text-foreground">Takes from stock</h3>
            <ul class="divide-y border-y text-sm">
              {#each lines as l (l.inventoryItemId)}
                <li class="flex items-start justify-between gap-3 py-2.5">
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="truncate font-medium text-foreground">{l.name}</span>
                    <span class="text-xs text-muted-foreground tabular-nums">
                      {#if !l.trackStock}
                        Not tracked: costed, never moved
                      {:else}
                        {show(l.stockBase, l.baseUnit, l.displayUnit)} on hand
                      {/if}
                    </span>
                    {#if l.short}
                      <span class="text-xs text-warning-soft-foreground"
                        >Stock would go below zero; count it later.</span
                      >
                    {/if}
                  </span>
                  <span class="flex shrink-0 items-center gap-2 tabular-nums">
                    {#if l.short}<Badge tone="warning">Short</Badge>{/if}
                    <span class="font-medium text-foreground"
                      >{l.take ? show(l.take, l.baseUnit, l.displayUnit) : '—'}</span
                    >
                  </span>
                </li>
              {/each}
            </ul>
          </section>

          <QtyUnitField
            label="Actual yield"
            bind:qty={actual}
            bind:unit
            {units}
            touch
            error={actualError}
            description={planned
              ? `Leave it empty if it came out at ${show(planned)}.`
              : 'What came out of the pot, as measured.'}
          />
          {#if yieldCheck}
            <p class="text-sm text-muted-foreground tabular-nums" role="status">
              {#if yieldCheck.outside}
                <Badge tone="warning">Outside ±{tolerance} %</Badge>
                <span class="ml-1">{yieldCheck.pct} % against the recipe. Add a note.</span>
              {:else}
                <Badge tone="success">Within ±{tolerance} %</Badge>
                <span class="ml-1">{yieldCheck.pct} % against the recipe.</span>
              {/if}
            </p>
          {/if}
          <Field.Root invalid={!!noteError} required={!!yieldCheck?.outside}>
            <Field.Label>Note{yieldCheck?.outside ? '' : ' (optional)'}</Field.Label>
            <Textarea
              bind:value={note}
              rows={2}
              maxlength={500}
              placeholder={yieldCheck?.outside ? 'Reduced longer' : ''}
            />
            <Field.Error message={noteError ?? undefined} />
          </Field.Root>
        {/snippet}
      </SectionView>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" size="touch" loading={busy} disabled={!recipe}>Produce</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
