<script lang="ts">
  import { Button, Checkbox, Field, FilterBar, Icon, Input, PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { SvelteSet } from 'svelte/reactivity';
  import type { StarterItem, StarterPack } from '@ocopus/domain/starter-library';
  import { pickState, starterGroups, togglePicks } from './starter-picker';
  import { starterLabel, starterTaxLine } from './starter-labels';

  /**
   * RX-71: the library's list: the kind of shop, a search, category chips,
   * then the items grouped by category with a "select all" per group. Rows
   * are plain hairline rows (no cards); each is a labelled checkbox.
   */
  interface Props {
    packs: readonly StarterPack[];
    packId: string;
    picked: SvelteSet<string>;
    locale: string;
    disabled?: boolean;
  }

  let { packs, packId = $bindable(), picked, locale, disabled = false }: Props = $props();

  let query = $state('');
  let category = $state<string | null>(null);
  const pack = $derived(packs.find((p) => p.id === packId) ?? packs[0]!);
  const groups = $derived(starterGroups(pack, { query, category }));
  const counts = $derived(
    new Map(
      pack.categories.map((c) => [c.key, pack.items.filter((i) => i.category === c.key).length]),
    ),
  );

  function choosePack(id: string) {
    packId = id;
    category = null;
  }

  function setPicked(item: StarterItem, on: boolean) {
    if (on) picked.add(item.id);
    else picked.delete(item.id);
  }
</script>

<div class="flex flex-col gap-4">
  {#if packs.length > 1}
    <div
      class="flex flex-wrap items-center gap-2"
      role="group"
      aria-label={m.catalog_starter_pack()}
    >
      {#each packs as p (p.id)}
        <Button
          size="sm"
          variant={p.id === pack.id ? 'secondary' : 'outline'}
          aria-pressed={p.id === pack.id}
          onclick={() => choosePack(p.id)}
        >
          {starterLabel(p, locale)}
        </Button>
      {/each}
    </div>
  {/if}

  <FilterBar>
    {#snippet search()}
      <Input
        type="search"
        bind:value={query}
        placeholder={m.catalog_starter_search()}
        aria-label={m.catalog_starter_search()}
      />
    {/snippet}
  </FilterBar>

  <div class="flex flex-wrap gap-2" role="group" aria-label={m.catalog_starter_categories()}>
    <Button
      size="sm"
      variant={category === null ? 'secondary' : 'ghost'}
      aria-pressed={category === null}
      onclick={() => (category = null)}
    >
      {m.common_all()} <span class="text-muted-foreground tabular-nums">{pack.items.length}</span>
    </Button>
    {#each pack.categories as c (c.key)}
      <Button
        size="sm"
        variant={category === c.key ? 'secondary' : 'ghost'}
        aria-pressed={category === c.key}
        onclick={() => (category = category === c.key ? null : c.key)}
      >
        {starterLabel(c, locale)}
        <span class="text-muted-foreground tabular-nums">{counts.get(c.key) ?? 0}</span>
      </Button>
    {/each}
  </div>

  {#if groups.length === 0}
    <PageEmpty
      kind="filtered"
      title={m.catalog_starter_none_found({ q: query.trim() })}
      onClear={() => (query = '')}
    />
  {:else}
    <div class="flex flex-col gap-6">
      {#each groups as g (g.category.key)}
        {@const state = pickState(g.items, picked)}
        <section class="flex flex-col" aria-labelledby="starter-cat-{pack.id}-{g.category.key}">
          <div class="flex min-h-11 items-center gap-3 border-b pb-2">
            <h3
              id="starter-cat-{pack.id}-{g.category.key}"
              class="min-w-0 flex-1 text-sm font-semibold text-foreground"
            >
              {starterLabel(g.category, locale)}
              <span class="font-normal text-muted-foreground tabular-nums">{g.items.length}</span>
            </h3>
            <Field.Root orientation="horizontal" {disabled} class="w-auto">
              <Checkbox
                checked={state === 'all'}
                indeterminate={state === 'some'}
                onCheckedChange={(v) => togglePicks(picked, g.items, v === true)}
                aria-label={m.catalog_starter_select_all({
                  category: starterLabel(g.category, locale),
                })}
              />
              <Field.Label class="text-sm text-muted-foreground">{m.common_all()}</Field.Label>
            </Field.Root>
          </div>
          <ul class="flex flex-col divide-y">
            {#each g.items as item (item.id)}
              <li class="py-2.5">
                <Field.Root orientation="horizontal" {disabled}>
                  <Checkbox
                    checked={picked.has(item.id)}
                    onCheckedChange={(v) => setPicked(item, v === true)}
                    data-starter-item={item.id}
                  />
                  <Field.Label class="flex min-w-0 flex-col gap-0.5">
                    <span class="font-medium text-foreground">{starterLabel(item, locale)}</span>
                    <span class="text-xs font-normal text-muted-foreground">
                      {starterTaxLine(item)}
                    </span>
                  </Field.Label>
                  {#if item.axes}
                    <Icon name="layers" size={16} class="shrink-0 text-muted-foreground" />
                  {/if}
                </Field.Root>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    </div>
  {/if}
</div>
