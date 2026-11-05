<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    Button,
    CategoryChip,
    EmptyState,
    Icon,
    IconButton,
    Img,
    Sheet,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import {
    itemCount,
    type GuestDayHours,
    type MenuItem,
    type PublicStorefront,
    type StoreMenu,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { matchesMenuSearch, normaliseMenuSearch } from '@ocopus/domain/browser';
  import { i18n } from '$lib/i18n/locale.svelte';
  import BillRows from './BillRows.svelte';
  import CartLines from './CartLines.svelte';
  import ItemSheet from './ItemSheet.svelte';
  import MenuItemRow from './MenuItemRow.svelte';
  import StoreAnnouncement from './StoreAnnouncement.svelte';
  import StoreCover from './StoreCover.svelte';
  import StoreHeader from './StoreHeader.svelte';
  import CartPill, { cartRailShown } from './CartPill.svelte';
  import type { CartState } from './cart-state.svelte';
  import { guestTrack } from './guest-analytics.svelte';
  import { menuMoney, money } from './customer.svelte';
  import { categoryDescription, categoryName, itemDescription, itemName } from './menu-text';

  /**
   * The menu surface (brief §3, U01) for the storefront and the QR table:
   * the dark header block with search and the cart pill, quick actions,
   * category chips, "Recommended for you" cards, then the full menu as rows.
   * The cart is a sheet behind a floating pill on phones and a sticky rail
   * from 1280 px. Checkout is the page's call.
   *
   * The owner's guest page settings (GC2, `storefront`) add a cover under
   * the header, the announcement, the "About" sheet, their featured picks in
   * place of the suggested dishes (`recommended` below), and can hide that
   * row. A business that never set Guest pages up renders exactly as before.
   */
  interface QuickAction {
    id: string;
    label: string;
    icon: IconName;
    onSelect: () => void;
  }

  interface Props {
    menu: StoreMenu;
    cart: CartState;
    currency: string;
    name: string;
    logo: string | null;
    status: string;
    tone: 'open' | 'closed' | 'none';
    /** What the checkout button says ("Check out", "Closed · opens 11 am"). */
    checkoutLabel: string;
    checkoutDisabled?: boolean;
    onCheckout: () => void;
    quickActions?: QuickAction[];
    /** Under the header, above quick actions (order type, table chip). */
    top?: Snippet;
    /** Shown when the store can't take orders right now (closed banner). */
    notice?: Snippet;
    showDelivery?: boolean;
    footer?: Snippet;
    /** In the header beside the cart (the table page's "Call staff"). */
    headerActions?: Snippet;
    /** The guest page slice for this surface (GC2). */
    storefront?: PublicStorefront;
    /** Opening hours for the About sheet. */
    hours?: readonly GuestDayHours[] | null;
    timeZone?: string;
    /** The business slug (the announcement's dismiss cookie). */
    slug?: string;
    /** MAP-4: a brand outlet's slug, to list the brand's other outlets in About (online store only). */
    brandSlug?: string | null;
    /** The guest's delivery spot (nearest outlet first in that list). */
    deliverySpot?: { lat: number; lng: number } | null;
    /** The announcement id this device dismissed (read by the server). */
    dismissedAnnouncement?: string | null;
    /** The cover is this page's main image (the online store): load it first. */
    coverPriority?: boolean;
    /** The guest's account in the header (CX2); see `StoreHeader`. */
    account?: { name: string | null; href: string; onSignIn: () => void };
    /** The dish page for a dish (CX2): rows link there, the sheet offers it. */
    itemHref?: (item: MenuItem) => string;
    /** Open the cart sheet on arrival (`?cart=1`, from the dish page's pill). */
    cartOpenOnArrival?: boolean;
    /** Show dish stars (the owner shows reviews publicly). */
    ratings?: boolean;
    /** Above the phone's cart pill, in the same bottom dock (the live-order pill, CX3). */
    dock?: Snippet;
    /**
     * The full-page cart (CX4, online store): below 1024 px the cart pill and
     * the header's cart button go there instead of opening the sheet. The
     * table page has none and keeps the sheet.
     */
    cartHref?: string;
  }

  let {
    menu,
    cart,
    currency,
    name,
    logo,
    status,
    tone,
    checkoutLabel,
    checkoutDisabled = false,
    onCheckout,
    quickActions = [],
    top,
    notice,
    showDelivery = false,
    footer,
    headerActions,
    storefront,
    hours = null,
    timeZone = 'Asia/Kolkata',
    slug = '',
    brandSlug = null,
    deliverySpot = null,
    dismissedAnnouncement = null,
    coverPriority = false,
    account,
    itemHref,
    cartOpenOnArrival = false,
    ratings = true,
    dock,
    cartHref,
  }: Props = $props();

  /** The header's cart button: the full page on phones and tablets (CX4), else the sheet. */
  function openCart() {
    if (cartHref && !cartRailShown()) void goto(cartHref);
    else cartOpen = true;
  }

  // Usage statistics (PR 5): a no-op outside the guest pages (the staff preview).
  onMount(() => guestTrack('guest_menu_viewed', { surface: cart.surface }));

  let query = $state('');
  let sheetItem = $state<MenuItem | null>(null);
  let sheetOpen = $state(false);
  // svelte-ignore state_referenced_locally
  let cartOpen = $state(cartOpenOnArrival && cart.count > 0);
  let activeCategory = $state<string | null>(null);

  const allItems = $derived(menu.categories.flatMap((c) => c.items));
  // Every name a dish is known by (English and each translation, NFC so an
  // Indic keyboard matches) and the description in the guest's language.
  const results = $derived.by(() => {
    const q = normaliseMenuSearch(query);
    if (!q) return null;
    return allItems.filter(
      (i) =>
        matchesMenuSearch(i, q) ||
        normaliseMenuSearch(itemDescription(i, i18n.locale)).includes(q),
    );
  });
  /** The owner's picks, in their order, that are on the menu and on sale now. */
  const featured = $derived.by(() => {
    const ids = storefront?.featured?.itemIds;
    if (!ids?.length) return [];
    const byId = new Map(allItems.map((i) => [i.id, i]));
    return ids.map((id) => byId.get(id)).filter((i): i is MenuItem => !!i && i.isAvailable);
  });
  /**
   * The row under the chips: the owner's picks, else suggestions (tagged
   * best/popular/chef, then top rated, then with a photo; up to six).
   */
  const recommended = $derived.by(() => {
    if (storefront?.recommended === false) return [];
    if (featured.length > 0) return featured;
    const available = allItems.filter((i) => i.isAvailable);
    const tagged = available.filter((i) =>
      i.tags.some((t) => /best|popular|chef|recommend/i.test(t)),
    );
    const rated = available
      .filter((i) => !tagged.includes(i) && i.avgRating !== null)
      .sort((a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0));
    const pictured = available.filter((i) => !tagged.includes(i) && !rated.includes(i) && i.image);
    return [...tagged, ...rated, ...pictured].slice(0, 6);
  });
  const recommendedTitle = $derived.by(() => {
    if (featured.length === 0) return m.store_recommended_title();
    const f = storefront?.featured;
    const locale = i18n.locale;
    // The owner's title in the guest's language (i18n PR 4), else theirs.
    return (
      (locale !== 'en' ? f?.titleTranslations?.[locale] : undefined) ??
      f?.title ??
      m.store_featured_title()
    );
  });

  // "About": only once the owner set Guest pages up, and only with something in it.
  const hasInfo = $derived.by(() => {
    const s = storefront;
    if (!s?.configured) return false;
    const c = s.contact;
    return !!(
      s.about ||
      (s.showHours && hours) ||
      c.address ||
      c.map ||
      c.phone ||
      c.email ||
      c.website ||
      s.links.length ||
      s.social.length
    );
  });
  let infoOpen = $state(false);
  // Its own chunk, fetched on first open (with Leaflet only if there's a map).
  let InfoSheet = $state<typeof import('./StoreInfoSheet.svelte').default | null>(null);
  async function openInfo() {
    InfoSheet ??= (await import('./StoreInfoSheet.svelte')).default;
    infoOpen = true;
  }

  function categoryIcon(label: string): IconName {
    const n = label.toLowerCase();
    if (/coffee|espresso|latte/.test(n)) return 'cup';
    if (/tea|chai/.test(n)) return 'tea';
    if (/dessert|sweet|cake|ice/.test(n)) return 'dessert';
    if (/drink|beverage|juice|shake|soda|bar|mocktail|cocktail/.test(n)) return 'bottle';
    if (/veg|salad|green/.test(n)) return 'leaf';
    return 'dish';
  }

  function open(item: MenuItem) {
    if (!item.isAvailable) return;
    if (item.groups.length === 0 && item.removals.length === 0) {
      // The stored name: the cart and order keep it; the page shows the
      // guest's language from the menu (`cartLineName`).
      cart.add({
        menuItemId: item.id,
        name: item.name,
        image: item.image,
        veg: item.veg,
        basePrice: item.price,
        addOns: [],
        removals: [],
        quantity: 1,
      });
      return;
    }
    sheetItem = item;
    sheetOpen = true;
  }

  /** A tap on a row's name or photo: the sheet, in place (plan §4.5). */
  function details(item: MenuItem) {
    sheetItem = item;
    sheetOpen = true;
  }

  function decrease(item: MenuItem) {
    const last = [...cart.cart.lines].reverse().find((l) => l.menuItemId === item.id);
    if (last) cart.setQuantity(last.key, last.quantity - 1);
  }

  function goTo(categoryId: string) {
    activeCategory = categoryId;
    query = '';
    document
      .getElementById(`cat-${categoryId}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function viewAll() {
    document.getElementById('full-menu')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const pillTotal = $derived(
    cart.quote
      ? money(cart.quote.pricing.total, currency)
      : m.store_plus_taxes({ amount: money(cart.roughSubtotal, currency) }),
  );
</script>

{#snippet cartBody(inRail: boolean)}
  {#if cart.count === 0}
    <EmptyState
      icon="cart"
      title={m.store_cart_empty()}
      description={m.store_cart_empty_menu()}
      align={inRail ? 'start' : 'center'}
      level={3}
    />
  {:else}
    <CartLines {cart} {currency} compact={inRail} />
    <div class="mt-4 border-t border-border pt-4">
      <BillRows
        quote={cart.quote}
        status={cart.quoteStatus}
        error={cart.quoteError}
        {currency}
        {showDelivery}
        onRetry={() => cart.requestQuote(0)}
      />
    </div>
  {/if}
{/snippet}

<div class="min-h-dvh bg-background">
  <StoreHeader
    {name}
    {logo}
    {status}
    {tone}
    search
    bind:query
    cartCount={cart.count}
    onCart={openCart}
    actions={headerActions}
    onInfo={hasInfo ? openInfo : undefined}
    infoLabel={m.store_about_open({ name })}
    infoText={m.store_info_about()}
    {account}
    class="lg:[&_[data-cart-pill]]:hidden"
  />

  {#if storefront?.cover}
    <div class="mx-auto w-full max-w-[75rem] px-5 pt-5">
      <StoreCover url={storefront.cover.url} alt={storefront.cover.alt} priority={coverPriority} />
    </div>
  {/if}

  <div
    class="mx-auto grid w-full max-w-[75rem] gap-10 px-5 pt-5 pb-36 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:pb-16"
  >
    <main class="min-w-0">
      {#if storefront?.announcement}
        <StoreAnnouncement
          announcement={storefront.announcement}
          {slug}
          dismissed={dismissedAnnouncement}
        />
      {/if}
      {@render top?.()}
      {@render notice?.()}

      {#if results}
        <section aria-labelledby="results-title" class="mt-2">
          <h2 id="results-title" class="font-heading text-lg font-semibold">
            {results.length === 0
              ? m.store_search_none({ query: query.trim() })
              : m.store_search_results({ query: query.trim() })}
          </h2>
          {#if results.length > 0}
            <div
              class="mt-1 divide-y divide-border md:grid md:grid-cols-2 md:gap-x-10 md:divide-y-0"
            >
              {#each results as item (item.id)}
                <div class="md:border-b md:border-border">
                  <MenuItemRow
                    {item}
                    {currency}
                    count={itemCount(cart.cart, item.id)}
                    onAdd={open}
                    onDecrease={decrease}
                    href={itemHref?.(item)}
                    onOpen={itemHref ? details : undefined}
                    {ratings}
                  />
                </div>
              {/each}
            </div>
          {:else}
            <p class="mt-2 text-sm text-muted-foreground">
              {m.store_search_hint()}
            </p>
          {/if}
        </section>
      {:else}
        {#if quickActions.length > 0}
          <ul class="mb-8 divide-y divide-border border-y border-border">
            {#each quickActions as a (a.id)}
              <li>
                <Button
                  variant="ghost"
                  class="h-[3.25rem] w-full justify-start gap-3 rounded-none px-1 text-[0.9375rem] font-medium hover:bg-transparent"
                  onclick={a.onSelect}
                >
                  <Icon name={a.icon} size={20} />
                  <span class="flex-1 text-left">{a.label}</span>
                  <Icon name="chevron-right" size={16} class="text-muted-foreground" />
                </Button>
              </li>
            {/each}
          </ul>
        {/if}

        {#if menu.categories.length > 1}
          <section aria-labelledby="cats-title" class="mb-8">
            <div class="flex items-center justify-between">
              <h2 id="cats-title" class="font-heading text-[1.0625rem] font-semibold">
                {m.store_top_categories()}
              </h2>
              <Button
                variant="link"
                size="sm"
                class="gap-1 px-0 text-muted-foreground"
                onclick={viewAll}
              >
                {m.store_view_all()} <Icon name="arrow-right" size={16} />
              </Button>
            </div>
            <div class="-mx-5 mt-3 flex [scrollbar-width:none] gap-2 overflow-x-auto px-5 pb-2">
              {#each menu.categories as c (c.id)}
                <CategoryChip
                  label={categoryName(c, i18n.locale)}
                  count={c.items.length}
                  icon={categoryIcon(c.name)}
                  size="pill"
                  selected={activeCategory === c.id}
                  aria-current={activeCategory === c.id ? 'true' : undefined}
                  onclick={() => goTo(c.id)}
                />
              {/each}
            </div>
          </section>
        {/if}

        {#if recommended.length >= (featured.length > 0 ? 1 : 2)}
          <section aria-labelledby="rec-title" class="mb-10">
            <div class="flex items-center justify-between">
              <h2 id="rec-title" class="font-heading text-[1.0625rem] font-semibold">
                {recommendedTitle}
              </h2>
            </div>
            <!-- Phones: one swipeable row, each card a fixed width with the next one
                 peeking, so 1, 3 or 5 picks never leave a card alone on a half-empty
                 line (GC4). From 768 px: the grid. -->
            <ul
              data-testid="featured-row"
              class="-mx-5 mt-3 flex snap-x snap-mandatory scroll-px-5 [scrollbar-width:none] gap-3 overflow-x-auto overscroll-x-contain px-5 pb-1 md:mx-0 md:grid md:snap-none md:grid-cols-3 md:overflow-visible md:px-0 md:pb-0 xl:grid-cols-4 [&::-webkit-scrollbar]:hidden"
            >
              {#each recommended as item (item.id)}
                <li
                  class="relative flex w-[10.5rem] shrink-0 snap-start flex-col rounded-[1.75rem] bg-muted/70 p-3 pb-4 md:w-auto dark:bg-muted/50"
                >
                  <div class="flex justify-center pt-1">
                    <Img
                      image={cloudImage(item.image, 'hero')}
                      class="size-[7.5rem] rounded-full bg-background object-cover shadow-sm"
                    >
                      {#snippet fallback()}
                        <span
                          class="flex size-[7.5rem] items-center justify-center rounded-full bg-background text-3xl font-semibold text-muted-foreground"
                          aria-hidden="true"
                        >
                          {itemName(item, i18n.locale).slice(0, 1)}
                        </span>
                      {/snippet}
                    </Img>
                  </div>
                  <p class="mt-3 line-clamp-2 min-h-10 text-sm leading-5 font-medium">
                    {#if itemHref}
                      <a
                        href={itemHref(item)}
                        class="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        onclick={(e) => {
                          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                          e.preventDefault();
                          details(item);
                        }}>{itemName(item, i18n.locale)}</a
                      >
                    {:else}
                      {itemName(item, i18n.locale)}
                    {/if}
                  </p>
                  <div class="mt-2 flex items-center justify-between gap-2">
                    <p class="text-[0.9375rem] font-semibold tabular-nums">
                      {menuMoney(item.price, currency)}
                    </p>
                    <IconButton
                      label={m.store_add_item({ name: itemName(item, i18n.locale) })}
                      icon="plus"
                      variant="primary"
                      class="rounded-full"
                      onclick={() => open(item)}
                    />
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <div id="full-menu" class="scroll-mt-4">
          {#if menu.categories.length === 0}
            <EmptyState
              icon="menu"
              title={m.store_menu_not_ready()}
              description={m.store_menu_not_ready_body()}
            />
          {/if}
          {#each menu.categories as c (c.id)}
            <section id={`cat-${c.id}`} aria-labelledby={`cat-h-${c.id}`} class="scroll-mt-4 pb-6">
              <h2
                id={`cat-h-${c.id}`}
                class="flex items-baseline gap-2 pt-2 font-heading text-lg font-semibold"
              >
                {categoryName(c, i18n.locale)}
                <span class="text-sm font-normal text-muted-foreground tabular-nums"
                  >{c.items.length}</span
                >
              </h2>
              {#if categoryDescription(c, i18n.locale)}<p class="mt-1 text-sm text-muted-foreground">
                  {categoryDescription(c, i18n.locale)}
                </p>{/if}
              <div
                class="mt-1 divide-y divide-border md:grid md:grid-cols-2 md:gap-x-10 md:divide-y-0"
              >
                {#each c.items as item (item.id)}
                  <div class="md:border-b md:border-border">
                    <MenuItemRow
                      {item}
                      {currency}
                      count={itemCount(cart.cart, item.id)}
                      onAdd={open}
                      onDecrease={decrease}
                      href={itemHref?.(item)}
                      onOpen={itemHref ? details : undefined}
                      {ratings}
                    />
                  </div>
                {/each}
              </div>
            </section>
          {/each}
        </div>
      {/if}
      {@render footer?.()}
    </main>

    <aside class="hidden lg:block" aria-labelledby="rail-title">
      <div
        class="sticky top-6 flex max-h-[calc(100dvh-3rem)] flex-col rounded-[1.75rem] border border-border bg-card p-5"
      >
        <h2 id="rail-title" class="text-lg font-semibold">{m.store_rail_your_order()}</h2>
        <div class="mt-2 min-h-0 flex-1 overflow-y-auto">{@render cartBody(true)}</div>
        {#if cart.count > 0}
          <Button
            size="touch"
            class="mt-4 w-full justify-between rounded-full bg-foreground text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
            disabled={checkoutDisabled || cart.hasProblems}
            onclick={onCheckout}
          >
            <span>{checkoutLabel}</span>
            <span class="tabular-nums">{pillTotal}</span>
          </Button>
        {/if}
      </div>
    </aside>
  </div>

  {#if dock}
    <!-- Alone at the bottom when the cart pill isn't there (empty cart; the rail's screens). -->
    <div
      class={cn(
        'pointer-events-none fixed inset-x-0 bottom-0 z-30 justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden',
        cart.count === 0 ? 'flex' : 'hidden lg:flex',
      )}
    >
      {@render dock()}
    </div>
  {/if}
  {#if cart.count > 0 && cartHref}
    <!-- CX4: a link to the full-page cart on phones (the rail takes over from 1024 px). -->
    <CartPill
      count={cart.count}
      amount={pillTotal}
      href={cartHref}
      onWide={() => (cartOpen = true)}
      label={checkoutDisabled ? checkoutLabel : undefined}
      phoneOnly
      {dock}
    />
  {:else if cart.count > 0}
    <div
      class="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:hidden"
    >
      {@render dock?.()}
      <Button
        size="touch"
        class="pointer-events-auto h-14 w-full max-w-md justify-between rounded-full bg-foreground px-6 text-background shadow-lg hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
        onclick={() => (cartOpen = true)}
      >
        <span class="font-semibold"
          >{checkoutDisabled ? checkoutLabel : m.store_view_cart({ count: cart.count })}</span
        >
        <span class="tabular-nums">{pillTotal}</span>
      </Button>
    </div>
  {/if}
</div>

<ItemSheet
  item={sheetItem}
  bind:open={sheetOpen}
  {currency}
  onAdd={(line) => cart.add(line)}
  fullHref={itemHref}
/>

{#if InfoSheet && storefront}
  <InfoSheet bind:open={infoOpen} {name} {storefront} {hours} {timeZone} {brandSlug} from={deliverySpot} />
{/if}

<Sheet.Root bind:open={cartOpen}>
  <Sheet.Content
    side="bottom"
    class="flex max-h-[92dvh] flex-col p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-t-[1.75rem]"
  >
    <div class="mx-auto mt-2 h-1.5 w-10 rounded-full bg-border" aria-hidden="true"></div>
    <Sheet.Header class="px-5 pt-3">
      <Sheet.Title class="text-xl font-semibold">{m.store_rail_your_order()}</Sheet.Title>
      <Sheet.Description class="text-sm text-muted-foreground">{name}</Sheet.Description>
    </Sheet.Header>
    <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{@render cartBody(false)}</div>
    {#if cart.count > 0}
      <div class="border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button
          size="touch"
          class={cn(
            'h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground',
          )}
          disabled={checkoutDisabled || cart.hasProblems}
          onclick={() => {
            cartOpen = false;
            onCheckout();
          }}
        >
          <span class="font-semibold">{checkoutLabel}</span>
          <span class="tabular-nums">{pillTotal}</span>
        </Button>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
