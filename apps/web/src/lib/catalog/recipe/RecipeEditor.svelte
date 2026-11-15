<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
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
    draftCosting,
    type ItemRecipe,
  } from '@ocopus/client-core';
  import { toSectionState } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import {
    Alert,
    Badge,
    Field,
    FormSkeleton,
    Input,
    SegmentedControl,
    SettingsGroup,
    Switch,
  } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from '../access';
  import { RecipeForm } from './recipe-form.svelte';
  import RecipeLines from './RecipeLines.svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * The Recipe (restaurant) / Stock (shop, a product without sizes) group of
   * the item editor, on the shared `SettingsGroup` (UI-4b) (inventory-brief §5.2, D6, D7,
   * D16), shown only with the `inventory` feature on. The base recipe, a
   * mode per size (base ×1, scaled, its own recipe), lines per add-on, and
   * "Stop selling when out". Food cost and margin (D19: managers, owners and
   * accountants only) follow the base rows as they're typed (CE-11), from
   * each ingredient's average cost; the server's `costing` stands when a row
   * can't be costed here, refreshed on save. The parent saves the item
   * first, then calls {@link save}.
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
  /** The base rows costed as they stand; null falls back to `costing`. */
  const live = $derived(
    seeCost && d
      ? draftCosting(d.lines, {
          price: costing?.price ?? item?.price,
          targetPct: costing?.targetPct,
        })
      : null,
  );
  const shownCost = $derived(live ?? costing);
  const touch = () => form?.touch();
  const cur = $derived(catalog.currency);

  const vertical = $derived(businessVertical());

  /** Back to the recipe as it opened (the editor's Discard). */
  export function reset(): void {
    form?.reset();
  }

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
    if (!form.validate()) return m.catalog_item_recipe_check();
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
        return m.catalog_rec_saved_row_fix();
      }
      return presented.message;
    }
  }

  const sizeModes = $derived([
    { value: 'base', label: m.catalog_rec_mode_base() },
    { value: 'scale', label: m.catalog_rec_mode_scale() },
    { value: 'replace', label: m.catalog_rec_mode_replace() },
  ]);
  const costDelta = (optionId: string) => {
    const c = costing?.options.find((o) => o.optionId === optionId);
    if (!c) return null;
    // A true minus, never a hyphen (brief §1 rules).
    return formatMoney(c.costDelta, cur, { signDisplay: 'exceptZero' }).replace(/^-/, '−');
  };
</script>

<SettingsGroup
  id="item-recipe"
  title={m.catalog_rec_title({ vertical })}
  description={m.catalog_rec_desc({ vertical })}
>
  <div class="flex flex-col gap-5">
    {#if item && (recipe.isPending || recipe.isError)}
      <SectionView
        state={recipeSection}
        noun={m.catalog_noun_recipe()}
        level={3}
        featureLabel={m.nav_inventory()}
        onRetry={() => recipe.refetch()}
        retrying={recipe.isFetching}
      >
        {#snippet loading()}<FormSkeleton rows={2} />{/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data()}{/snippet}
      </SectionView>
    {:else if form && d}
      {#if seeCost && shownCost && d.lines.length > 0}
        <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1" aria-live="polite">
          <p class="text-[0.9375rem] text-foreground tabular-nums">
            <RichText text={m.catalog_rec_food_cost({ vertical: vertical, amount: slot('amount') })}
              >{#snippet part()}<span class="font-semibold"
                  >{formatMoney(shownCost.foodCost, cur)}</span
                >{/snippet}</RichText
            >
            {#if shownCost.foodCostPct}
              {m.catalog_rec_food_cost_pct({
                pct: shownCost.foodCostPct.replace(/\.0$/, ''),
                price: formatMoney(costing?.price ?? item?.price ?? '0', cur),
              })}
            {/if}
            {#if shownCost.high}<Badge tone="warning" class="ml-1.5 align-middle"
                >{m.catalog_rec_high()}</Badge
              >{/if}
          </p>
          <p class="text-sm text-muted-foreground tabular-nums">
            {m.catalog_rec_margin({ amount: formatMoney(shownCost.margin, cur) })}
          </p>
          {#if form.dirty && !live}<p class="text-sm text-muted-foreground">
              {m.catalog_rec_save_to_update()}
            </p>{/if}
        </div>
      {/if}
      {#if recipe.data?.needsReview}
        <Alert tone="warning" title={m.catalog_rec_units_title()}>
          {m.catalog_rec_units_body()}
        </Alert>
      {/if}

      <div class="flex flex-col gap-2" data-field="recipe.base">
        {#if vertical !== 'retail'}
          <!-- A shop links one stock item; "One sale" said nothing (UI-0). -->
          <h3 class="text-sm font-medium" id="recipe-base-title">
            {m.catalog_rec_one_portion({ vertical })}
          </h3>
        {/if}
        <RecipeLines
          bind:lines={d.lines}
          businessId={catalog.businessId}
          currency={cur}
          label={item ? m.catalog_rec_of({ name: item.name }) : m.catalog_rec_of_this_item()}
          {readOnly}
          {seeCost}
          errors={form.errorsFor('base')}
          emptyText={m.catalog_rec_empty({ vertical: vertical })}
          onChange={touch}
        />
      </div>

      {#if d.lines.length > 0}
        {#if sizes.length > 0}
          <div class="flex flex-col gap-3 border-t pt-5">
            <h3 class="text-sm font-medium">{m.catalog_sizes()}</h3>
            <ul class="divide-y border-y" aria-label={m.catalog_rec_by_size()}>
              {#each sizes as size (size.id)}
                {@const s = d.sizes[size.id]}
                {#if s}
                  <li class="flex flex-col gap-3 py-3">
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <span class="min-w-24 text-sm font-medium">{size.name}</span>
                      <SegmentedControl
                        aria-label={m.catalog_rec_for({ name: size.name })}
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
                            aria-label={m.catalog_rec_scale_by({ name: size.name })}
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
                      {#if s.mode === 'base'}{m.catalog_rec_uses_base()}{:else if s.mode === 'scale'}{m.catalog_rec_uses_scaled(
                          { factor: s.scaleFactor || '…' },
                        )}{:else}{m.catalog_rec_uses_own()}{/if}
                    </p>
                    {#if s.mode === 'replace'}
                      <RecipeLines
                        bind:lines={s.lines}
                        businessId={catalog.businessId}
                        currency={cur}
                        label={m.catalog_rec_of({ name: size.name })}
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
            <h3 class="text-sm font-medium">{m.catalog_addons()}</h3>
            <p class="text-sm text-muted-foreground">{m.catalog_rec_addons_hint()}</p>
            <ul class="divide-y border-y" aria-label={m.catalog_rec_by_addon()}>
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
                      label={m.catalog_rec_of({ name: addOn.name })}
                      {readOnly}
                      {seeCost}
                      errors={form.errorsFor(addOn.id)}
                      emptyText={m.catalog_rec_adds_nothing()}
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
            {m.catalog_rec_save_first()}
          </p>
        {/if}

        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-6 border-t pt-5"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.catalog_rec_stop_when_out()}</Field.Label>
            <Field.Description>
              {d.stopWhenOut
                ? m.catalog_rec_stop_on({ vertical: vertical })
                : m.catalog_rec_stop_off()}
            </Field.Description>
          </div>
          <Switch bind:checked={d.stopWhenOut} disabled={readOnly} onCheckedChange={touch} />
        </Field.Root>
      {/if}
    {/if}
  </div>
</SettingsGroup>
