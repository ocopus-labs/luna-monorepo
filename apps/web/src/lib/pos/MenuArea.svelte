<script lang="ts" module>
  /** How the menu is drawn: by breakpoint and density (pos-redesign-brief §4–§5). */
  export type MenuLayout = 'photo' | 'compact' | 'row' | 'list';
</script>

<script lang="ts">
  import {
    inlineGroups,
    needsChoices,
    posTabs,
    searchPosItems,
    tabGlyph,
    type PosItem,
    type PosMenu,
  } from '@ocopus/client-core';
  import {
    Button,
    DropdownMenu,
    EmptyState,
    Icon,
    IconButton,
    ItemTile,
    QuantityStepper,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import ExpandingTile from './ExpandingTile.svelte';
  import { money } from './money';

  /**
   * The menu side of the till: category chips with counts, then the items
   * as photo, compact or row tiles (or 64 px rows on a phone). Sold-out items
   * stay in place, disabled (POS-FR-75). The grid is one tab stop with
   * arrow keys between tiles. A simple item (short single-pick choices)
   * expands in place instead of opening the modifier panel.
   */
  interface Props {
    menu: PosMenu;
    favorites: readonly string[];
    inCart: Readonly<Record<string, number>>;
    tab: string;
    query: string;
    layout: MenuLayout;
    /** Large category tiles (≥ 1280) instead of pills. */
    bigChips: boolean;
    canFavorite: boolean;
    canToggleAvailability: boolean;
    /** The view menu at the end of the chip row (tiles, KOT setting, full screen). */
    viewMenu?: Snippet;
    onTab: (key: string) => void;
    onPick: (item: PosItem) => void;
    onAddSimple: (
      item: PosItem,
      choices: import('@ocopus/client-core').LineChoices,
      qty: number,
    ) => void;
    onStep: (item: PosItem, delta: number) => void;
    onFavorite: (item: PosItem, on: boolean) => void;
    onToggleAvailability: (item: PosItem) => void;
    gridRef?: HTMLElement | null;
  }

  let {
    menu,
    favorites,
    inCart,
    tab,
    query,
    layout,
    bigChips,
    canFavorite,
    canToggleAvailability,
    viewMenu,
    onTab,
    onPick,
    onAddSimple,
    onStep,
    onFavorite,
    onToggleAvailability,
    gridRef = $bindable(null),
  }: Props = $props();

  const tabs = $derived(posTabs(menu, favorites));
  const current = $derived(tabs.find((t) => t.key === tab) ?? tabs[0]!);
  const searching = $derived(query.trim().length > 0);
  const results = $derived(searchPosItems(menu, query));
  const items = $derived(
    searching
      ? results
      : current.itemIds.map((id) => menu.byId.get(id)).filter((i): i is PosItem => !!i),
  );
  const favSet = $derived(new Set(favorites));
  const categoryName = $derived(
    Object.fromEntries(menu.categories.map((c) => [c.id, c.name])) as Record<string, string>,
  );

  let expanded = $state<string | null>(null);
  let focusIndex = $state(0);
  const rovingIndex = $derived(Math.min(focusIndex, Math.max(0, items.length - 1)));

  function chipIcon(key: string, label: string): IconName {
    if (key === 'all') return 'columns';
    if (key === 'favorites') return 'favourite';
    return tabGlyph(label) as IconName;
  }

  /** The glyph for an item without a photo: its category's. */
  const itemGlyph = (item: PosItem) => tabGlyph(categoryName[item.categoryId] ?? '') as IconName;

  function qualifier(item: PosItem): { text: string | null; icon: IconName | null } {
    if (item.isCombo) return { text: 'Combo', icon: null };
    if (item.sizes.some((s) => s.priceMinor > 0n)) return { text: 'from', icon: null };
    if (needsChoices(item)) return { text: 'Options', icon: 'tune' };
    return { text: null, icon: null };
  }

  /** The menu price of the cheapest size, for "from ₹x" (a label, not a total). */
  function fromPrice(item: PosItem): bigint {
    if (item.sizes.length === 0) return item.priceMinor;
    const cheapest = item.sizes.reduce(
      (m, s) => (s.priceMinor < m ? s.priceMinor : m),
      item.sizes[0]!.priceMinor,
    );
    return item.priceMinor + cheapest;
  }

  function tap(item: PosItem) {
    if (!item.isAvailable) return;
    if (layout !== 'list' && inlineGroups(item)) {
      expanded = expanded === item.id ? null : item.id;
      return;
    }
    expanded = null;
    onPick(item);
  }

  function tiles(): HTMLButtonElement[] {
    return gridRef ? [...gridRef.querySelectorAll<HTMLButtonElement>('[data-tile-button]')] : [];
  }

  function columns(): number {
    if (!gridRef) return 1;
    return Math.max(
      1,
      getComputedStyle(gridRef).gridTemplateColumns.split(' ').filter(Boolean).length,
    );
  }

  function gridKeys(event: KeyboardEvent) {
    const all = tiles();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      all[i]?.closest('[data-tile]')?.querySelector<HTMLButtonElement>('[data-tile-menu]')?.click();
      return;
    }
    const cols = layout === 'list' ? 1 : columns();
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: cols,
      ArrowUp: -cols,
    };
    let next: number | null = null;
    if (event.key in moves) next = i + moves[event.key]!;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = all.length - 1;
    if (next === null) return;
    event.preventDefault();
    next = Math.max(0, Math.min(all.length - 1, next));
    focusIndex = next;
    all[next]?.focus();
  }

  function tabKeys(event: KeyboardEvent) {
    const i = tabs.findIndex((t) => t.key === current.key);
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    onTab(tabs[next]!.key);
    queueMicrotask(() => document.getElementById(`pos-tab-${tabs[next!]!.key}`)?.focus());
  }

  const gridClass = $derived(
    {
      photo:
        'grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-4 xl:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]',
      compact: 'grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] gap-3',
      row: 'grid-cols-2 gap-3',
      list: 'grid-cols-1 gap-0 divide-y',
    }[layout],
  );
</script>

{#snippet tileMenu(item: PosItem)}
  {#if canFavorite || canToggleAvailability}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <IconButton
            {...props}
            label="More for {item.name}"
            icon="more"
            size="sm"
            tabindex={-1}
            data-tile-menu
            class="bg-background/80 text-muted-foreground opacity-0 backdrop-blur group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-0"
          />
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" class="min-w-52">
        {#if canFavorite}
          <DropdownMenu.Item onSelect={() => onFavorite(item, !favSet.has(item.id))}>
            <Icon name="favourite" variant={favSet.has(item.id) ? 'duotone' : 'linear'} />
            {favSet.has(item.id) ? 'Remove from favourites' : 'Add to favourites'}
          </DropdownMenu.Item>
        {/if}
        {#if canToggleAvailability}
          <DropdownMenu.Item onSelect={() => onToggleAvailability(item)}>
            <Icon name={item.isAvailable ? 'x-circle' : 'check-circle'} />
            {item.isAvailable ? 'Mark sold out' : 'Mark available'}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
{/snippet}

<div class="flex min-w-0 flex-col gap-4">
  {#if !searching}
    <div class="flex items-center gap-2">
      <div
        role="tablist"
        aria-label="Menu sections"
        tabindex="-1"
        class="pos-fade-edge -mx-1 flex min-w-0 flex-1 [scrollbar-width:none] gap-2 overflow-x-auto px-1 py-1"
        onkeydown={tabKeys}
      >
        {#each tabs as t (t.key)}
          {@const selected = t.key === current.key}
          <Button
            id="pos-tab-{t.key}"
            role="tab"
            aria-selected={selected}
            aria-controls="pos-grid"
            tabindex={selected ? 0 : -1}
            variant="outline"
            class={cn(
              'shrink-0 shadow-none',
              bigChips
                ? 'h-20 w-24 flex-col gap-1 rounded-2xl px-2'
                : 'h-12 gap-2 rounded-full px-4',
              selected
                ? 'border-primary bg-primary/10 text-foreground ring-1 ring-primary hover:bg-primary/10'
                : 'bg-card text-foreground',
            )}
            onclick={() => onTab(t.key)}
          >
            {#if bigChips}
              <Icon
                name={chipIcon(t.key, t.label)}
                variant="duotone"
                size={24}
                class={selected ? 'text-primary' : 'text-muted-foreground'}
              />
              <span class="max-w-full truncate text-sm font-semibold">{t.label}</span>
              <span class="text-xs font-normal text-muted-foreground tabular-nums">
                {t.itemIds.length}
                {t.itemIds.length === 1 ? 'item' : 'items'}
              </span>
            {:else}
              <span class="text-sm font-semibold">{t.label}</span>
              <span class="text-xs text-muted-foreground tabular-nums">{t.itemIds.length}</span>
            {/if}
          </Button>
        {/each}
      </div>
      {#if viewMenu}{@render viewMenu()}{/if}
    </div>
  {:else}
    <p class="text-sm text-muted-foreground" aria-live="polite">
      {results.length === 0
        ? `Nothing on the menu matches “${query.trim()}”.`
        : `${results.length} ${results.length === 1 ? 'match' : 'matches'} across the menu · Enter adds the first`}
    </p>
  {/if}

  {#if items.length === 0 && !searching}
    <EmptyState
      align="start"
      icon="menu"
      level={3}
      title={current.key === 'favorites' ? 'No favourites yet' : 'Nothing in this section'}
      description={current.key === 'favorites'
        ? 'Long-press an item, or open its menu, and choose Add to favourites.'
        : 'Items added to this category show up here.'}
    />
  {:else}
    <div
      id="pos-grid"
      role={searching ? 'region' : 'tabpanel'}
      aria-label={searching ? 'Search results' : current.label}
      bind:this={gridRef}
      tabindex="-1"
      onkeydown={gridKeys}
      class={cn('grid grid-flow-dense', gridClass)}
    >
      {#each items as item, index (item.id)}
        {@const q = qualifier(item)}
        {#if expanded === item.id && layout !== 'list'}
          <div class={cn('col-span-2', layout === 'compact' && 'row-span-2')}>
            <ExpandingTile
              {item}
              currency={menu.currency}
              image={layout === 'photo' ? item.image : null}
              onAdd={(choices, qty) => {
                expanded = null;
                onAddSimple(item, choices, qty);
              }}
              onClose={() => (expanded = null)}
            />
          </div>
        {:else if layout === 'list'}
          {@const count = inCart[item.id] ?? 0}
          {@const plain = !needsChoices(item)}
          <div data-tile class="group/tile flex min-h-16 items-center gap-1">
            <Button
              variant="ghost"
              class="h-auto min-h-16 min-w-0 flex-1 justify-start gap-3 rounded-none px-1 py-2 text-left"
              tabindex={index === rovingIndex ? 0 : -1}
              data-tile-button
              aria-disabled={!item.isAvailable || undefined}
              onfocus={() => (focusIndex = index)}
              onclick={() => item.isAvailable && onPick(item)}
            >
              <span
                class="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-muted-foreground/70"
              >
                {#if item.image}
                  <img
                    src={item.image}
                    alt=""
                    width="96"
                    height="96"
                    loading="lazy"
                    class={cn(
                      'size-full object-cover',
                      !item.isAvailable && 'opacity-60 grayscale',
                    )}
                  />
                {:else}
                  <Icon name={itemGlyph(item)} variant="duotone" size={24} />
                {/if}
              </span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex items-center gap-1.5">
                  <VegMark veg={item.isVegetarian} />
                  <span
                    class={cn(
                      'truncate text-[0.9375rem] leading-5 font-medium',
                      item.isAvailable ? 'text-foreground' : 'text-muted-foreground',
                    )}>{item.name}</span
                  >
                </span>
                <span class="text-[0.8125rem] text-muted-foreground">
                  {#if !item.isAvailable}Sold out{:else if q.text}{q.text === 'from'
                      ? 'Choose size'
                      : q.text}{/if}
                </span>
              </span>
              {#if item.isAvailable && !(plain && count > 0)}
                <span class="text-[0.9375rem] font-medium text-foreground tabular-nums">
                  {money(item.priceMinor, menu.currency)}
                </span>
              {/if}
            </Button>
            {#if item.isAvailable}
              {#if plain && count > 0}
                <QuantityStepper
                  value={count}
                  label={item.name}
                  size="compact"
                  min={0}
                  onValueChange={(v) => onStep(item, v - count)}
                  class="pr-1"
                />
              {:else}
                <IconButton
                  label={plain ? `Add ${item.name}` : `Choose options for ${item.name}`}
                  icon={plain ? 'plus' : 'chevron-right'}
                  variant={plain ? 'secondary' : 'ghost'}
                  class="shrink-0"
                  tabindex={-1}
                  onclick={() => onPick(item)}
                />
              {/if}
            {/if}
          </div>
        {:else}
          <div data-tile class="min-w-0">
            <ItemTile
              variant={layout}
              name={item.name}
              price={money(fromPrice(item), menu.currency)}
              qualifier={q.text}
              qualifierIcon={q.icon}
              image={layout === 'photo' || layout === 'row' ? item.image : null}
              fallbackIcon={itemGlyph(item)}
              soldOut={!item.isAvailable}
              inCart={inCart[item.id] ?? 0}
              tabindex={index === rovingIndex ? 0 : -1}
              data-tile-button
              onfocus={() => (focusIndex = index)}
              onclick={() => tap(item)}
              onlongpress={canFavorite || canToggleAvailability
                ? () =>
                    (
                      document
                        .getElementById(`tile-${item.id}`)
                        ?.closest('[data-tile]')
                        ?.querySelector('[data-tile-menu]') as HTMLButtonElement | null
                    )?.click()
                : undefined}
              id="tile-{item.id}"
              class="h-full"
            >
              {#snippet leading()}<VegMark veg={item.isVegetarian} />{/snippet}
              {#snippet actions()}{@render tileMenu(item)}{/snippet}
            </ItemTile>
          </div>
        {/if}
      {/each}
    </div>
  {/if}
</div>

<style>
  .pos-fade-edge {
    mask-image: linear-gradient(to right, black calc(100% - 2rem), transparent);
  }
</style>
