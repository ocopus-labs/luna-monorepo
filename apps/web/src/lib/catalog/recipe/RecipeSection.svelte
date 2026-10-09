<script lang="ts">
  import { browser } from '$app/environment';
  import {
    ApiError,
    fetchItemRecipe,
    formatMoney,
    invalidateInventory,
    inventoryKeys,
    saveItemRecipe,
    toPresentedError,
    type CatalogItem,
    type ItemRecipe,
  } from '@ocopus/client-core';
  import { toSectionState } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { Alert, Badge, Field, Input, SegmentedControl, Skeleton, Switch } from '@ocopus/ui';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from '../access';
  import { RecipeForm } from './recipe-form.svelte';
  import RecipeLines from './RecipeLines.svelte';

  /**
   * The Recipe section of the item editor (inventory-brief §5.2, D6, D7,
   * D16), shown only with the `inventory` feature on. The base recipe, a
   * mode per size (base ×1, scaled, its own recipe), lines per add-on, and
   * "Stop selling when out". Food cost and margin are the server's figures
   * (`costing`, D19: managers, owners and accountants only), refreshed on
   * save. The parent saves the item first, then calls {@link save}.
   */
  interface Props {
    catalog: CatalogPage;
    item: CatalogItem | null;
  }

  let { catalog, item }: Props = $props();
  const stock = $derived(catalog.stock!);
  const readOnly = $derived(!stock.editRecipes);
  const seeCost = $derived(stock.seeCost);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const recipe = createQuery(() => ({
    queryKey: inventoryKeys.recipe(catalog.businessId, item?.id ?? ''),
    queryFn: () => fetchItemRecipe(client, catalog.businessId, item!.id),
    enabled: browser && !!item,
    refetchOnWindowFocus: false,
  }));
  const recipeSection = $derived(toSectionState(recipe, { isEmpty: () => false }));

  const sizes = $derived((item?.modifiers.sizes ?? []).filter((s) => s.id));
  const addOns = $derived((item?.modifiers.addOns ?? []).filter((s) => s.id));
  const form = $derived(
    !item
      ? new RecipeForm(null, [], [])
      : recipe.data
        ? new RecipeForm(
            recipe.data,
            sizes.map((s) => s.id),
            addOns.map((a) => a.id),
          )
        : null,
  );
  const d = $derived(form?.draft);
  const costing = $derived(recipe.data?.costing ?? null);
  const touch = () => form?.touch();
  const cur = $derived(catalog.currency);

  /** Is there anything to send? */
  export function isDirty(): boolean {
    return !!form && form.dirty;
  }

  /** Local checks; marks the rows. */
  export function validate(): boolean {
    return !form || form.validate();
  }

  /**
   * Save the recipe for this item id (after the item itself saved). Returns
   * an error message for the form, or null.
   */
  export async function save(itemId: string): Promise<string | null> {
    if (!form || readOnly || !form.dirty) return null;
    if (!form.validate()) return 'Check the recipe rows marked in red.';
    try {
      const saved: ItemRecipe = await saveItemRecipe(
        client,
        catalog.businessId,
        itemId,
        form.body(),
      );
      queryClient.setQueryData(inventoryKeys.recipe(catalog.businessId, itemId), saved);
      await invalidateInventory(queryClient, catalog.businessId);
      return null;
    } catch (failure) {
      const presented = toPresentedError(failure);
      const details = failure instanceof ApiError ? failure.details : undefined;
      if (form.applyServerError(details, presented.message)) {
        return 'The item saved, but a recipe row needs fixing.';
      }
      return presented.message;
    }
  }

  const sizeModes = [
    { value: 'base', label: 'Base recipe' },
    { value: 'scale', label: 'Scale' },
    { value: 'replace', label: 'Own recipe' },
  ];
  const costDelta = (optionId: string) => {
    const c = costing?.options.find((o) => o.optionId === optionId);
    if (!c) return null;
    // A true minus, never a hyphen (brief §1 rules).
    return formatMoney(c.costDelta, cur, { signDisplay: 'exceptZero' }).replace(/^-/, '−');
  };
</script>

<SettingsSection
  id="item-recipe"
  title="Recipe"
  description="What one portion takes from stock. Sales use it, and it costs the dish."
>
  {#if item && (recipe.isPending || recipe.isError)}
    <SectionView
      state={recipeSection}
      noun="the recipe"
      level={3}
      featureLabel="Inventory"
      onRetry={() => recipe.refetch()}
      retrying={recipe.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-3">
          <Skeleton class="h-5 w-64" />
          <div class="divide-y border-y">
            {#each [0, 1] as i (i)}<div class="flex gap-3 py-3">
                <Skeleton class="h-11 w-24" /><Skeleton class="h-11 w-28" /><Skeleton
                  class="h-5 w-40 self-center"
                />
              </div>{/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data()}{/snippet}
    </SectionView>
  {:else if form && d}
    {#if seeCost && costing && d.lines.length > 0}
      <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1" aria-live="polite">
        <p class="text-[0.9375rem] text-foreground tabular-nums">
          Food cost <span class="font-semibold">{formatMoney(costing.foodCost, cur)}</span>
          {#if costing.foodCostPct}
            · {costing.foodCostPct.replace(/\.0$/, '')} % of {formatMoney(costing.price, cur)}
          {/if}
          {#if costing.high}<Badge tone="warning" class="ml-1.5 align-middle">High</Badge>{/if}
        </p>
        <p class="text-sm text-muted-foreground tabular-nums">
          Margin {formatMoney(costing.margin, cur)}
        </p>
        {#if form.dirty}<p class="text-sm text-muted-foreground">Save to update the cost.</p>{/if}
      </div>
    {/if}
    {#if recipe.data?.needsReview}
      <Alert tone="warning" title="Check this recipe's units">
        It came from your old menu with a unit that doesn't match the ingredient. Check each row,
        then save.
      </Alert>
    {/if}

    <div class="flex flex-col gap-2" data-field="recipe.base">
      <h3 class="text-sm font-medium" id="recipe-base-title">One portion</h3>
      <RecipeLines
        bind:lines={d.lines}
        businessId={catalog.businessId}
        currency={cur}
        label="Recipe of {item?.name ?? 'this item'}"
        {readOnly}
        {seeCost}
        errors={form.errorsFor('base')}
        emptyText="No recipe. Sales of this item won't use stock and it won't go out of stock on its own."
        onChange={touch}
      />
    </div>

    {#if d.lines.length > 0}
      {#if sizes.length > 0}
        <div class="flex flex-col gap-3 border-t pt-5">
          <h3 class="text-sm font-medium">Sizes</h3>
          <ul class="divide-y border-y" aria-label="Recipe by size">
            {#each sizes as size (size.id)}
              {@const s = d.sizes[size.id]}
              {#if s}
                <li class="flex flex-col gap-3 py-3">
                  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span class="min-w-24 text-sm font-medium">{size.name}</span>
                    <SegmentedControl
                      aria-label="Recipe for {size.name}"
                      value={s.mode}
                      options={sizeModes}
                      disabled={readOnly}
                      onValueChange={(v) => {
                        s.mode = v as typeof s.mode;
                        touch();
                      }}
                    />
                    {#if s.mode === 'scale'}
                      {@const err = form.errors[`${size.id}:scale`]}
                      <Field.Root orientation="horizontal" invalid={!!err} class="gap-2">
                        <Field.Label class="text-sm text-muted-foreground">×</Field.Label>
                        <Input
                          bind:value={s.scaleFactor}
                          inputmode="decimal"
                          class="w-20 text-right tabular-nums"
                          disabled={readOnly}
                          aria-label="Scale {size.name} by"
                          oninput={touch}
                        />
                        {#if err}<Field.Error>{err}</Field.Error>{/if}
                      </Field.Root>
                    {/if}
                    {#if seeCost && costDelta(size.id)}
                      <span class="ml-auto text-sm text-muted-foreground tabular-nums"
                        >{costDelta(size.id)}</span
                      >
                    {/if}
                  </div>
                  <p class="text-xs text-muted-foreground">
                    {#if s.mode === 'base'}Uses the recipe above as it is.{:else if s.mode === 'scale'}Uses
                      the recipe above × {s.scaleFactor || '…'}.{:else}Its own rows, instead of the
                      recipe above.{/if}
                  </p>
                  {#if s.mode === 'replace'}
                    <RecipeLines
                      bind:lines={s.lines}
                      businessId={catalog.businessId}
                      currency={cur}
                      label="Recipe of {size.name}"
                      {readOnly}
                      {seeCost}
                      errors={form.errorsFor(size.id)}
                      onChange={touch}
                    />
                  {/if}
                </li>
              {/if}
            {/each}
          </ul>
        </div>
      {/if}

      {#if addOns.length > 0}
        <div class="flex flex-col gap-3 border-t pt-5">
          <h3 class="text-sm font-medium">Add-ons</h3>
          <p class="text-sm text-muted-foreground">What each add-on adds, on top of any size.</p>
          <ul class="divide-y border-y" aria-label="Recipe by add-on">
            {#each addOns as addOn (addOn.id)}
              {#if d.addOns[addOn.id]}
                <li class="flex flex-col gap-2 py-3">
                  <div class="flex items-center gap-3">
                    <span class="text-sm font-medium">{addOn.name}</span>
                    {#if seeCost && costDelta(addOn.id)}<span
                        class="ml-auto text-sm text-muted-foreground tabular-nums"
                        >{costDelta(addOn.id)}</span
                      >{/if}
                  </div>
                  <RecipeLines
                    bind:lines={d.addOns[addOn.id]!}
                    businessId={catalog.businessId}
                    currency={cur}
                    label="Recipe of {addOn.name}"
                    {readOnly}
                    {seeCost}
                    errors={form.errorsFor(addOn.id)}
                    emptyText="Adds nothing to stock."
                    onChange={touch}
                  />
                </li>
              {/if}
            {/each}
          </ul>
        </div>
      {/if}

      {#if !item}
        <p class="text-sm text-muted-foreground">
          Save the item to give new sizes and add-ons their own recipes.
        </p>
      {/if}

      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-6 border-t pt-5"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>Stop selling when out</Field.Label>
          <Field.Description>
            {d.stopWhenOut
              ? 'When the stock can’t make another portion, QR and online show it sold out and the POS asks first.'
              : 'It still uses stock, but never sells out on its own.'}
          </Field.Description>
        </div>
        <Switch bind:checked={d.stopWhenOut} disabled={readOnly} onCheckedChange={touch} />
      </Field.Root>
    {/if}
  {/if}
</SettingsSection>
