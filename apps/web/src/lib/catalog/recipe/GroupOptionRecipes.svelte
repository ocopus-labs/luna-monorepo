<script lang="ts">
  import { browser } from '$app/environment';
  import SectionView from '$lib/section/SectionView.svelte';
  import {
    fetchGroupRecipes,
    invalidateInventory,
    inventoryKeys,
    lineDraftFrom,
    recipeLineBody,
    saveGroupOptionRecipe,
    toPresentedError,
    toSectionState,
    type GroupRecipes,
    type ModifierGroup,
    type RecipeLineDraft,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { SegmentedControl, Skeleton } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from '../access';
  import RecipeLines from './RecipeLines.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { lineProblemText } from './line-problem';

  /**
   * Stock per library option (inventory-brief D7): what choosing it adds to
   * (or uses instead of) the dish's recipe, on every item the group is
   * attached to. Saved per option after the group saves.
   */
  interface Props {
    catalog: CatalogPage;
    group: ModifierGroup;
  }

  let { catalog, group }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const readOnly = $derived(!catalog.stock?.editRecipes);
  const seeCost = $derived(!!catalog.stock?.seeCost);

  const recipes = createQuery(() => ({
    queryKey: inventoryKeys.groupRecipes(catalog.businessId, group.id),
    queryFn: () => fetchGroupRecipes(client, catalog.businessId, group.id),
    enabled: browser,
    refetchOnWindowFocus: false,
  }));
  const recipesSection = $derived(toSectionState(recipes, { isEmpty: () => false }));

  interface OptionDraft {
    mode: 'add' | 'replace';
    lines: RecipeLineDraft[];
    had: boolean;
  }
  class Drafts {
    byOption = $state<Record<string, OptionDraft>>({});
    errors = $state<Record<string, string>>({});
    #original: Record<string, string> = {};
    constructor(data: GroupRecipes) {
      for (const o of group.options) {
        const r = data.options.find((x) => x.optionId === o.id);
        this.byOption[o.id] = {
          mode: r?.mode === 'replace' ? 'replace' : 'add',
          lines: (r?.lines ?? []).map(lineDraftFrom),
          had: !!r,
        };
        this.#original[o.id] = this.print(o.id);
      }
    }
    print(id: string): string {
      const d = this.byOption[id];
      return d
        ? JSON.stringify([
            d.mode,
            d.lines.map((l) => [l.inventoryItemId, l.qty, l.unit, l.fullYield]),
          ])
        : '';
    }
    changed(): string[] {
      return Object.keys(this.byOption).filter((id) => this.print(id) !== this.#original[id]);
    }
  }
  const drafts = $derived(recipes.data ? new Drafts(recipes.data) : null);

  export function isDirty(): boolean {
    return (drafts?.changed().length ?? 0) > 0;
  }

  /** Save every changed option; returns an error message or null. */
  export async function save(): Promise<string | null> {
    if (!drafts || readOnly) return null;
    const ids = drafts.changed();
    const errors: Record<string, string> = {};
    for (const id of ids) {
      drafts.byOption[id]!.lines.forEach((l, i) => {
        const p = lineProblemText(l);
        if (p) errors[`${id}:${i}`] = p;
      });
    }
    drafts.errors = errors;
    if (Object.keys(errors).length) return m.catalog_grp_rec_check();
    try {
      let last: GroupRecipes | null = null;
      for (const id of ids) {
        const d = drafts.byOption[id]!;
        if (d.lines.length === 0 && !d.had) continue;
        last = await saveGroupOptionRecipe(
          client,
          catalog.businessId,
          group.id,
          id,
          d.lines.length
            ? {
                mode: d.mode,
                lines: d.lines.map(recipeLineBody),
              }
            : null,
        );
      }
      if (last)
        queryClient.setQueryData(inventoryKeys.groupRecipes(catalog.businessId, group.id), last);
      await invalidateInventory(queryClient, catalog.businessId);
      return null;
    } catch (failure) {
      return toPresentedError(failure).message;
    }
  }

  const errorsFor = (id: string): Record<number, string> => {
    const out: Record<number, string> = {};
    for (const [k, v] of Object.entries(drafts?.errors ?? {})) {
      const [s, i] = k.split(':');
      if (s === id) out[Number(i)] = v;
    }
    return out;
  };
</script>

<div class="flex flex-col gap-2 border-t pt-6">
  <h3 class="text-sm font-medium">{m.catalog_grp_rec_title()}</h3>
  <p class="text-sm text-muted-foreground">
    {m.catalog_grp_rec_desc()}
  </p>
  {#if recipes.isPending || recipes.isError}
    <SectionView
      state={recipesSection}
      noun={m.catalog_noun_option_recipes()}
      level={3}
      featureLabel={m.nav_inventory()}
      onRetry={() => recipes.refetch()}
      retrying={recipes.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-2 py-2">
          <Skeleton class="h-5 w-48" /><Skeleton class="h-11 w-full" />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data()}{/snippet}
    </SectionView>
  {:else if drafts}
    <ul class="divide-y border-y">
      {#each group.options.filter((o) => drafts.byOption[o.id]) as option (option.id)}
        {@const d = drafts.byOption[option.id]!}
        <li class="flex flex-col gap-2 py-3">
          <div class="flex flex-wrap items-center gap-3">
            <span class="text-sm font-medium">{option.name}</span>
            {#if d.lines.length > 0}
              <SegmentedControl
                aria-label={m.catalog_grp_rec_how({ name: option.name })}
                value={d.mode}
                disabled={readOnly}
                options={[
                  { value: 'add', label: m.catalog_grp_rec_adds() },
                  { value: 'replace', label: m.catalog_grp_rec_replaces() },
                ]}
                onValueChange={(v) => (d.mode = v as 'add' | 'replace')}
              />
            {/if}
          </div>
          <RecipeLines
            bind:lines={d.lines}
            businessId={catalog.businessId}
            currency={catalog.currency}
            label={m.catalog_grp_rec_stock_for({ name: option.name })}
            {readOnly}
            {seeCost}
            errors={errorsFor(option.id)}
            emptyText={m.catalog_grp_rec_uses_none()}
          />
        </li>
      {/each}
    </ul>
  {/if}
</div>
