<script lang="ts" module>
  /** How the menu is drawn: by breakpoint and density (pos-redesign-brief §4–§5). */
  export type MenuLayout = 'photo' | 'compact' | 'row' | 'list';
  /** The performance mark for the first frame with menu tiles (perf PR 5). */
  export const POS_INTERACTIVE_MARK = 'luna:pos-interactive';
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
    Badge,
    Button,
    CategoryChip,
    DropdownMenu,
    EmptyState,
    Icon,
    IconButton,
    Img,
    ItemTile,
    TILE_TONES,
    type TileTone,
    QuantityStepper,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { Snippet } from 'svelte';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { cloudImage } from '$lib/media/image';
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
    /** Stock words for a tile ("Out · stock", "5 left"), when inventory is on. */
    stockOf?: (itemId: string) => { tone: 'out' | 'low'; text: string } | null;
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
    stockOf = () => null,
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

  // `luna:pos-interactive` (perf PR 5): the first frame with menu tiles on
  // screen, once per page load. Cold-start measurements read it
  // (`docs/benchmarks/…-cold-start.md`); nothing in the app does.
  $effect(() => {
    if (items.length === 0 || performance.getEntriesByName(POS_INTERACTIVE_MARK).length) return;
    requestAnimationFrame(() => {
      if (!performance.getEntriesByName(POS_INTERACTIVE_MARK).length) {
        performance.mark(POS_INTERACTIVE_MARK);
      }
    });
  });

  let expanded = $state<string | null>(null);
  let focusIndex = $state(0);
  const rovingIndex = $derived(Math.min(focusIndex, Math.max(0, items.length - 1)));

  function chipIcon(key: string, label: string): IconName {
    if (key === 'all') return 'columns';
    if (key === 'favorites') return 'favourite';
    return tabGlyph(label) as IconName;
  }

  /** Each category gets a steady tone (by its position) for photo-less items. */
  const toneOf = $derived(
    Object.fromEntries(menu.categories.map((c, i) => [c.id, ((i % 8) + 1) as TileTone])) as Record<
      string,
      TileTone
    >,
  );

  /** The glyph for an item without a photo: its category's. */
  const itemGlyph = (item: PosItem) => tabGlyph(categoryName[item.categoryId] ?? '') as IconName;

  function qualifier(item: PosItem): { text: string | null; icon: IconName | null } {
    if (item.isCombo) return { text: m.pos_menu_combo(), icon: null };
    if (item.sizes.some((s) => s.priceMinor > 0n)) return { text: 'from', icon: null };
    if (needsChoices(item)) return { text: m.pos_menu_options(), icon: 'tune' };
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
        'grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-4 xl:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] xl:gap-5',
      compact: 'grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] gap-3',
      row: 'grid-cols-2 gap-3',
      list: '-mx-1 grid-cols-1 gap-2',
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
            label={m.pos_menu_more_for({ item: item.name })}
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
            {favSet.has(item.id) ? m.pos_menu_remove_favourite() : m.pos_menu_add_favourite()}
          </DropdownMenu.Item>
        {/if}
        {#if canToggleAvailability}
          <DropdownMenu.Item onSelect={() => onToggleAvailability(item)}>
            <Icon name={item.isAvailable ? 'x-circle' : 'check-circle'} />
            {item.isAvailable ? m.pos_menu_mark_sold_out() : m.pos_menu_mark_available()}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
{/snippet}

<div class="flex min-w-0 flex-col gap-5">
  {#if !searching}
    <section class="flex flex-col gap-3" aria-labelledby="pos-categories-title">
      <div class="flex items-center justify-between gap-3">
        <h2
          id="pos-categories-title"
          class="text-[1.0625rem] leading-6 font-semibold text-foreground"
        >
          {m.pos_menu_categories()}
        </h2>
        {#if viewMenu}{@render viewMenu()}{/if}
      </div>
      <div
        role="tablist"
        aria-label={m.pos_menu_sections()}
        tabindex="-1"
        class="pos-fade-edges -mx-6 flex min-w-0 [scrollbar-width:none] gap-3 overflow-x-auto px-6 py-1"
        onkeydown={tabKeys}
      >
        {#each tabs as t (t.key)}
          {@const selected = t.key === current.key}
          <CategoryChip
            id="pos-tab-{t.key}"
            role="tab"
            aria-selected={selected}
            aria-controls="pos-grid"
            tabindex={selected ? 0 : -1}
            label={t.label}
            count={t.itemIds.length}
            icon={chipIcon(t.key, t.label)}
            {selected}
            size={bigChips ? 'card' : 'pill'}
            onclick={() => onTab(t.key)}
          />
        {/each}
      </div>
    </section>
    <div class="flex items-baseline justify-between gap-3">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
        {current.key === 'all' ? m.pos_rail_menu() : current.label}
      </h2>
      <span class="text-sm text-muted-foreground tabular-nums">
        {m.pos_items_count({ count: items.length })}
      </span>
    </div>
  {:else}
    <div class="flex items-baseline justify-between gap-3">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
        {m.pos_menu_results()}
      </h2>
      <span class="text-sm text-muted-foreground" aria-live="polite">
        {results.length === 0
          ? m.pos_menu_no_match({ query: query.trim() })
          : m.pos_menu_matches({ count: results.length })}
      </span>
    </div>
  {/if}

  {#if items.length === 0 && !searching}
    <EmptyState
      align="start"
      icon="menu"
      level={3}
      title={current.key === 'favorites' ? m.pos_menu_no_favourites() : m.pos_menu_section_empty()}
      description={current.key === 'favorites'
        ? m.pos_menu_no_favourites_body()
        : m.pos_menu_section_empty_body()}
    />
  {:else}
    <div
      id="pos-grid"
      role={searching ? 'region' : 'tabpanel'}
      aria-label={searching ? m.pos_menu_search_results() : current.label}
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
          <div
            data-tile
            class="group/tile flex min-h-16 items-center gap-1 rounded-2xl bg-card pr-2 shadow-xs ring-1 ring-border/60"
          >
            <Button
              variant="ghost"
              class="h-auto min-h-16 min-w-0 flex-1 justify-start gap-3 rounded-2xl px-2 py-2 text-left hover:bg-transparent"
              tabindex={index === rovingIndex ? 0 : -1}
              data-tile-button
              aria-disabled={!item.isAvailable || undefined}
              onfocus={() => (focusIndex = index)}
              onclick={() => item.isAvailable && onPick(item)}
            >
              <span
                class={cn(
                  'flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl',
                )}
              >
                <Img
                  image={cloudImage(item.image, 'thumb')}
                  class={cn('size-full object-cover', !item.isAvailable && 'opacity-60 grayscale')}
                >
                  {#snippet fallback()}
                    <span
                      class={cn(
                        'flex size-full items-center justify-center',
                        TILE_TONES[toneOf[item.categoryId] ?? 1],
                      )}
                    >
                      <Icon name={itemGlyph(item)} variant="duotone" size={24} />
                    </span>
                  {/snippet}
                </Img>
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
                  {#if !item.isAvailable}{m.ui_item_sold_out()}{:else if stockOf(item.id)}<span
                      class={stockOf(item.id)?.tone === 'out'
                        ? 'font-medium text-warning-soft-foreground'
                        : 'text-foreground'}>{stockOf(item.id)?.text}</span
                    >{:else if q.text}{q.text === 'from' ? m.pos_menu_choose_size() : q.text}{/if}
                </span>
              </span>
              {#if item.isAvailable && !(plain && count > 0)}
                <span class="text-[0.9375rem] font-bold text-foreground tabular-nums">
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
                  label={plain
                    ? m.pos_menu_add_item({ item: item.name })
                    : m.pos_menu_choose_options_for({ item: item.name })}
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
              image={layout === 'photo'
                ? cloudImage(item.image, 'tile')
                : layout === 'row'
                  ? cloudImage(item.image, 'thumb')
                  : null}
              imagePriority={index < 8}
              fallbackIcon={itemGlyph(item)}
              tone={toneOf[item.categoryId] ?? 1}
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
              {#snippet badge()}{@render stockBadge(item)}{/snippet}
            </ItemTile>
          </div>
        {/if}
      {/each}
    </div>
  {/if}
</div>

{#snippet stockBadge(item: PosItem)}
  {@const st = item.isAvailable ? stockOf(item.id) : null}
  {#if st}
    <Badge tone={st.tone === 'out' ? 'warning' : 'neutral'} class="h-5 px-2">{st.text}</Badge>
  {/if}
{/snippet}

<style>
  .pos-fade-edges {
    mask-image: linear-gradient(
      to right,
      transparent,
      black 1.5rem,
      black calc(100% - 2.5rem),
      transparent
    );
  }
</style>
