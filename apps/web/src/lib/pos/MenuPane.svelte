<script lang="ts">
  import {
    needsChoices,
    posTabs,
    searchPosItems,
    type PosItem,
    type PosMenu,
  } from '@ocopus/client-core';
  import {
    Badge,
    Button,
    DropdownMenu,
    EmptyState,
    Icon,
    IconButton,
    Input,
    ItemTile,
    Kbd,
    cn,
  } from '@ocopus/ui';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { money } from './money';

  /**
   * The item side of the till (PRD 03 §5.2; design-refs R03): search across
   * the whole menu, the tabs (All, Favourites, the saved POS layout), and
   * the grid. Sold-out items stay as disabled tiles (POS-FR-75). The grid is
   * one tab stop with arrow keys between tiles; Enter or a tap adds.
   */
  interface Props {
    menu: PosMenu;
    favorites: readonly string[];
    /** How many of each item are on the bill (by item id). */
    inCart: Readonly<Record<string, number>>;
    tab: string;
    query: string;
    canFavorite: boolean;
    canToggleAvailability: boolean;
    editLayoutHref: string | null;
    searchRef?: HTMLInputElement | null;
    onTab: (key: string) => void;
    onQuery: (q: string) => void;
    onPick: (item: PosItem) => void;
    onFavorite: (item: PosItem, on: boolean) => void;
    onToggleAvailability: (item: PosItem) => void;
  }

  let {
    menu,
    favorites,
    inCart,
    tab,
    query,
    canFavorite,
    canToggleAvailability,
    editLayoutHref,
    searchRef = $bindable(null),
    onTab,
    onQuery,
    onPick,
    onFavorite,
    onToggleAvailability,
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
  const showImages = $derived(items.some((i) => i.image));
  const favSet = $derived(new Set(favorites));

  let grid = $state<HTMLElement | null>(null);
  let focusIndex = $state(0);
  // Keep the roving tab stop inside the list when it shrinks.
  const rovingIndex = $derived(Math.min(focusIndex, Math.max(0, items.length - 1)));

  function detail(item: PosItem): string | null {
    if (item.isCombo && item.comboComponents.length) {
      return `Combo · ${item.comboComponents.map((c) => c.name).join(', ')}`;
    }
    if (item.groups.some((g) => g.min > 0) || item.sizes.length > 1) return 'Choose options';
    return needsChoices(item) ? 'Options available' : null;
  }

  function tiles(): HTMLButtonElement[] {
    return grid ? [...grid.querySelectorAll<HTMLButtonElement>('[data-tile-button]')] : [];
  }

  function columns(): number {
    if (!grid) return 1;
    return Math.max(
      1,
      getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length,
    );
  }

  function gridKeys(event: KeyboardEvent) {
    const all = tiles();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const cols = columns();
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: cols,
      ArrowUp: -cols,
    };
    // The tile's own menu (favourite, sold out): the context-menu key or Shift+F10.
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      all[i]?.closest('[data-tile]')?.querySelector<HTMLButtonElement>('[data-tile-menu]')?.click();
      return;
    }
    let next: number | null = null;
    if (event.key in moves) next = i + moves[event.key]!;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = all.length - 1;
    if (next === null) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && next < 0) {
      searchRef?.focus();
      return;
    }
    next = Math.max(0, Math.min(all.length - 1, next));
    focusIndex = next;
    all[next]?.focus();
  }

  function searchKeys(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = items.find((i) => i.isAvailable);
      if (first) onPick(first);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusIndex = 0;
      tiles()[0]?.focus();
    } else if (event.key === 'Escape' && query) {
      event.preventDefault();
      onQuery('');
    }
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
</script>

<section class="flex min-w-0 flex-col" aria-label="Menu">
  <div class="sticky top-0 z-10 flex flex-col gap-3 bg-background px-4 pt-4 pb-3 sm:px-5">
    <div class="flex items-center gap-2">
      <div class="relative min-w-0 flex-1">
        <Icon
          name="search"
          class="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          bind:ref={searchRef}
          type="search"
          value={query}
          oninput={(e) => onQuery(e.currentTarget.value)}
          onkeydown={searchKeys}
          aria-label="Search the menu"
          aria-keyshortcuts="F2"
          placeholder="Search or scan a barcode"
          autocomplete="off"
          enterkeyhint="go"
          class="h-12 pr-12 pl-10 text-base"
        />
        <Kbd
          class="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 sm:inline-flex"
          >F2</Kbd
        >
      </div>
      {#if editLayoutHref}
        <Button
          variant="ghost"
          size="touch"
          href={editLayoutHref}
          aria-label="Edit POS tabs"
          class="px-3"
        >
          <Icon name="columns" class="size-5" />
        </Button>
      {/if}
    </div>

    {#if !searching}
      <div
        role="tablist"
        aria-label="Menu sections"
        tabindex="-1"
        class="-mx-1 flex [scrollbar-width:none] gap-1.5 overflow-x-auto px-1 pb-0.5"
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
            variant={selected ? 'primary' : 'secondary'}
            size="touch"
            class={cn(
              'h-11 shrink-0 rounded-full px-4 text-sm',
              !selected && 'bg-muted text-foreground hover:bg-muted/70',
            )}
            onclick={() => onTab(t.key)}
          >
            {#if t.key === 'favorites'}<Icon name="favourite" class="size-4" />{/if}
            {t.label}
            <span
              class={cn(
                'text-xs tabular-nums',
                selected ? 'text-primary-foreground/75' : 'text-muted-foreground',
              )}
            >
              {t.itemIds.length}
            </span>
          </Button>
        {/each}
      </div>
    {:else}
      <p class="text-sm text-muted-foreground" aria-live="polite">
        {results.length === 0
          ? `Nothing on the menu matches “${query.trim()}”.`
          : `${results.length} ${results.length === 1 ? 'match' : 'matches'} across the menu · Enter adds the first`}
      </p>
    {/if}
  </div>

  <div class="px-4 pb-6 sm:px-5">
    {#if items.length === 0 && !searching}
      <EmptyState
        align="start"
        icon="menu"
        title={current.key === 'favorites' ? 'No favourites yet' : 'Nothing in this tab'}
        level={3}
        description={current.key === 'favorites'
          ? 'Open an item’s menu and choose Add to favourites to pin it here.'
          : 'Items you add to this category show up here.'}
      />
    {:else}
      <div
        id="pos-grid"
        role={searching ? 'region' : 'tabpanel'}
        aria-label={searching ? 'Search results' : current.label}
        aria-labelledby={searching ? undefined : `pos-tab-${current.key}`}
        bind:this={grid}
        tabindex="-1"
        onkeydown={gridKeys}
        class="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2.5 sm:gap-3 lg:grid-cols-[repeat(auto-fill,minmax(8.75rem,1fr))]"
      >
        {#each items as item, index (item.id)}
          <div data-tile class="min-w-0">
            <ItemTile
              name={item.name}
              price={money(item.priceMinor, menu.currency)}
              detail={detail(item)}
              image={showImages ? item.image : null}
              media={showImages}
              soldOut={!item.isAvailable}
              inCart={inCart[item.id] ?? 0}
              tabindex={index === rovingIndex ? 0 : -1}
              data-tile-button
              onfocus={() => (focusIndex = index)}
              onclick={() => item.isAvailable && onPick(item)}
              class="h-full"
            >
              {#snippet leading()}<VegMark veg={item.isVegetarian} />{/snippet}
              {#snippet badges()}
                {#if item.isCombo}<Badge tone="info">Combo</Badge>{/if}
                {#if !item.requiresKitchen && item.isAvailable}<Badge>Instant</Badge>{/if}
              {/snippet}
              {#snippet actions()}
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
                          class="text-muted-foreground opacity-0 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-60"
                        />
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end" class="min-w-52">
                      {#if canFavorite}
                        <DropdownMenu.Item onSelect={() => onFavorite(item, !favSet.has(item.id))}>
                          <Icon
                            name="favourite"
                            variant={favSet.has(item.id) ? 'duotone' : 'linear'}
                          />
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
            </ItemTile>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</section>
