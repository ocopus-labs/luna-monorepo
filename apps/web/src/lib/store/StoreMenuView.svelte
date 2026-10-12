<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    Button,
    CategoryChip,
    EmptyState,
    Icon,
    IconButton,
    Sheet,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import { itemCount, type MenuItem, type StoreMenu } from '@ocopus/client-core';
  import BillRows from './BillRows.svelte';
  import CartLines from './CartLines.svelte';
  import ItemSheet from './ItemSheet.svelte';
  import MenuItemRow from './MenuItemRow.svelte';
  import StoreHeader from './StoreHeader.svelte';
  import type { CartState } from './cart-state.svelte';
  import { menuMoney, money } from './customer.svelte';

  /**
   * The menu surface (brief §3, U01) for the storefront and the QR table:
   * the dark header block with search and the cart pill, quick actions,
   * category chips, "Recommended for you" cards, then the full menu as rows.
   * The cart is a sheet behind a floating pill on phones and a sticky rail
   * from 1280 px. Checkout is the page's call.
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
  }: Props = $props();

  let query = $state('');
  let sheetItem = $state<MenuItem | null>(null);
  let sheetOpen = $state(false);
  let cartOpen = $state(false);
  let activeCategory = $state<string | null>(null);

  const allItems = $derived(menu.categories.flatMap((c) => c.items));
  const results = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return allItems.filter(
      (i) => i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q),
    );
  });
  const recommended = $derived.by(() => {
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
      : `${money(cart.roughSubtotal, currency)} + taxes`,
  );
</script>

{#snippet cartBody(inRail: boolean)}
  {#if cart.count === 0}
    <EmptyState
      icon="cart"
      title="Your cart is empty"
      description="Add something from the menu to get started."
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
    onCart={() => (cartOpen = true)}
    actions={headerActions}
    class="lg:[&_[aria-label^='Cart']]:hidden"
  />

  <div
    class="mx-auto grid w-full max-w-[75rem] gap-10 px-5 pt-5 pb-36 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:pb-16"
  >
    <main class="min-w-0">
      {@render top?.()}
      {@render notice?.()}

      {#if results}
        <section aria-labelledby="results-title" class="mt-2">
          <h2 id="results-title" class="text-lg font-semibold">
            {results.length === 0
              ? `Nothing matches “${query.trim()}”`
              : `Results for “${query.trim()}”`}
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
                  />
                </div>
              {/each}
            </div>
          {:else}
            <p class="mt-2 text-sm text-muted-foreground">
              Try a dish name, or browse the menu below.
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
              <h2 id="cats-title" class="text-[1.0625rem] font-semibold">Top categories</h2>
              <Button
                variant="link"
                size="sm"
                class="gap-1 px-0 text-muted-foreground"
                onclick={viewAll}
              >
                View all <Icon name="arrow-right" size={16} />
              </Button>
            </div>
            <div class="-mx-5 mt-3 flex [scrollbar-width:none] gap-2 overflow-x-auto px-5 pb-2">
              {#each menu.categories as c (c.id)}
                <CategoryChip
                  label={c.name}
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

        {#if recommended.length >= 2}
          <section aria-labelledby="rec-title" class="mb-10">
            <div class="flex items-center justify-between">
              <h2 id="rec-title" class="text-[1.0625rem] font-semibold">Recommended for you</h2>
            </div>
            <ul class="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
              {#each recommended as item (item.id)}
                <li
                  class="relative flex flex-col rounded-[1.75rem] bg-muted/70 p-3 pb-4 dark:bg-muted/50"
                >
                  <div class="flex justify-center pt-1">
                    {#if item.image}
                      <img
                        src={item.image}
                        alt=""
                        loading="lazy"
                        width="128"
                        height="128"
                        class="size-[7.5rem] rounded-full bg-background object-cover shadow-sm"
                      />
                    {:else}
                      <span
                        class="flex size-[7.5rem] items-center justify-center rounded-full bg-background text-3xl font-semibold text-muted-foreground"
                        aria-hidden="true"
                      >
                        {item.name.slice(0, 1)}
                      </span>
                    {/if}
                  </div>
                  <p class="mt-3 line-clamp-2 min-h-10 text-sm leading-5 font-medium">
                    {item.name}
                  </p>
                  <div class="mt-2 flex items-center justify-between gap-2">
                    <p class="text-[0.9375rem] font-semibold tabular-nums">
                      {menuMoney(item.price, currency)}
                    </p>
                    <IconButton
                      label={`Add ${item.name}`}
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
              title="The menu isn’t ready yet"
              description="Check back soon."
            />
          {/if}
          {#each menu.categories as c (c.id)}
            <section id={`cat-${c.id}`} aria-labelledby={`cat-h-${c.id}`} class="scroll-mt-4 pb-6">
              <h2 id={`cat-h-${c.id}`} class="flex items-baseline gap-2 pt-2 text-lg font-semibold">
                {c.name}
                <span class="text-sm font-normal text-muted-foreground tabular-nums"
                  >{c.items.length}</span
                >
              </h2>
              {#if c.description}<p class="mt-1 text-sm text-muted-foreground">
                  {c.description}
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
        <h2 id="rail-title" class="text-lg font-semibold">Your order</h2>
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

  {#if cart.count > 0}
    <div
      class="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:hidden"
    >
      <Button
        size="touch"
        class="pointer-events-auto h-14 w-full max-w-md justify-between rounded-full bg-foreground px-6 text-background shadow-lg hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
        onclick={() => (cartOpen = true)}
      >
        <span class="font-semibold"
          >{checkoutDisabled
            ? checkoutLabel
            : `View cart · ${cart.count} ${cart.count === 1 ? 'item' : 'items'}`}</span
        >
        <span class="tabular-nums">{pillTotal}</span>
      </Button>
    </div>
  {/if}
</div>

<ItemSheet item={sheetItem} bind:open={sheetOpen} {currency} onAdd={(line) => cart.add(line)} />

<Sheet.Root bind:open={cartOpen}>
  <Sheet.Content
    side="bottom"
    class="flex max-h-[92dvh] flex-col p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-t-[1.75rem]"
  >
    <div class="mx-auto mt-2 h-1.5 w-10 rounded-full bg-border" aria-hidden="true"></div>
    <Sheet.Header class="px-5 pt-3">
      <Sheet.Title class="text-xl font-semibold">Your order</Sheet.Title>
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
