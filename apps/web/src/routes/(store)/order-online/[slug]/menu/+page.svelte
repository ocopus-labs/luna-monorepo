<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Button, EmptyState, Icon, cn } from '@ocopus/ui';
  import type { MenuItem, StoreMenu } from '@ocopus/client-core';
  import { matchesMenuSearch, normaliseMenuSearch } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { hostConfig } from '$lib/host-config';
  import { guestLink } from '$lib/hosts';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { businessPaths, guestBusiness } from '$lib/store/business.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { customer, money } from '$lib/store/customer.svelte';
  import { categoryDescription, categoryName, itemDescription } from '$lib/store/menu-text';
  import { businessShare } from '$lib/store/share';
  import MenuItemRow from '$lib/store/MenuItemRow.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import StoreHead from '$lib/store/StoreHead.svelte';
  import LiveOrderPill from '$lib/store/LiveOrderPill.svelte';
  import { cartRailShown, plainClick } from '$lib/store/CartPill.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import type { PageData } from './$types';

  /**
   * `/<slug>/menu` (consumer-pages-plan v2 §5.1, CX2): the whole menu to
   * read, share and print, whether or not the business takes orders online.
   * No ADD here: each dish links to its page, and when ordering is on one
   * pill at the bottom goes to ordering (or the cart). Categories stay in
   * reach in a sticky bar that follows the scroll. Prints as a clean list.
   */
  let { data }: { data: PageData } = $props();

  const business = guestBusiness();
  const store = onlineStore();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));
  const menu = $derived<StoreMenu | null>(store?.menu ?? data.browse);
  const status = $derived(storeStatus(home.store, home.business.timezone));
  const share = $derived(businessShare(home));
  const currency = $derived(home.business.currency);

  let query = $state('');
  let active = $state<string | null>(null);
  let chipBar = $state<HTMLElement | null>(null);

  const allItems = $derived(menu ? menu.categories.flatMap((c) => c.items) : []);
  const results = $derived.by(() => {
    const q = normaliseMenuSearch(query);
    if (!q) return null;
    return allItems.filter(
      (i) => matchesMenuSearch(i, q) || normaliseMenuSearch(itemDescription(i, i18n.locale)).includes(q),
    );
  });

  const canOrder = $derived(!!store && home.home.actions.includes('order'));
  const cartCount = $derived(store?.cart.count ?? 0);
  // CX4: the full-page cart on phones; a wide screen opens the ordering page's cart.
  const cartHref = $derived(paths.cart);
  function wideCart(e: MouseEvent) {
    if (cartCount === 0 || !plainClick(e) || !cartRailShown()) return;
    e.preventDefault();
    void goto(`${paths.order}?cart=1`);
  }

  async function goTo(id: string) {
    query = '';
    await tick();
    active = id;
    document.getElementById(`cat-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Scroll spy: the category under the sticky bar is the selected chip,
  // and that chip scrolls into view in the bar.
  onMount(() => {
    if (!menu || menu.categories.length < 2) return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set((e.target as HTMLElement).dataset.cat ?? '', e.isIntersecting);
        const first = menu.categories.find((c) => seen.get(c.id));
        if (first && first.id !== active) {
          active = first.id;
          chipBar
            ?.querySelector(`[data-chip="${CSS.escape(first.id)}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' as ScrollBehavior });
        }
      },
      { rootMargin: '-72px 0px -55% 0px' },
    );
    for (const el of document.querySelectorAll<HTMLElement>('[data-cat]')) io.observe(el);
    return () => io.disconnect();
  });

  const itemHref = (item: MenuItem) => paths.item(item.id);
</script>

<StoreHead
  title={m.store_menu_title({ name: home.business.name })}
  description={m.store_menu_description({ name: home.business.name })}
  canonical={`/order-online/${business.slug}/menu`}
  indexable
  image={share.image}
  largeImage={share.largeImage}
  jsonLd={menu
    ? {
        '@context': 'https://schema.org',
        '@type': 'Menu',
        name: m.store_menu_title({ name: home.business.name }),
        url: guestLink(`/order-online/${business.slug}/menu`, hostConfig(), page.url.origin),
        hasMenuSection: menu.categories.map((c) => ({
          '@type': 'MenuSection',
          name: c.name,
          hasMenuItem: c.items.map((i) => ({
            '@type': 'MenuItem',
            name: i.name,
            url: guestLink(`/order-online/${business.slug}/i/${encodeURIComponent(i.id)}`, hostConfig(), page.url.origin),
            offers: { '@type': 'Offer', price: i.price, priceCurrency: currency },
          })),
        })),
      }
    : null}
/>

{#if !menu}
  <StoreUnavailable
    reason={data.browseState === 'ok' ? 'unreachable' : data.browseState}
    mode="online"
    home={{ href: paths.landing, label: m.store_back_to({ name: home.business.name }) }}
  />
{:else}
  <div class="min-h-dvh bg-background" data-testid="browse-menu">
    <StoreHeader
      name={home.business.name}
      logo={home.business.logo}
      nameIsHeading={false}
      status={status.text}
      tone={home.store.hoursConfigured || !home.store.isOpen ? status.tone : 'none'}
      back={{ href: paths.landing, label: m.store_back_to({ name: home.business.name }) }}
      search
      bind:query
      cartCount={cartCount}
      onCart={cartCount > 0 ? () => goto(cartHref) : undefined}
      account={{
        name: customer.user ? customer.user.name || customer.user.email || '' : null,
        href: paths.account,
        onSignIn: () => (customer.signInOpen = true),
      }}
      class="print:rounded-none print:bg-background print:pb-2 print:text-foreground"
    />

    {#if !results && menu.categories.length > 1}
      <nav
        bind:this={chipBar}
        aria-label={m.store_menu_categories()}
        class="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur-sm print:hidden"
      >
        <ul
          class="mx-auto flex w-full max-w-[60rem] [scrollbar-width:none] gap-1.5 overflow-x-auto px-5 py-2 [&::-webkit-scrollbar]:hidden"
        >
          {#each menu.categories as c (c.id)}
            <li>
              <Button
                variant="ghost"
                size="sm"
                data-chip={c.id}
                aria-current={active === c.id ? 'true' : undefined}
                class={cn(
                  'h-11 shrink-0 rounded-full px-4 text-sm font-medium whitespace-nowrap',
                  active === c.id
                    ? 'bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90 dark:hover:text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
                onclick={() => goTo(c.id)}
              >
                {categoryName(c, i18n.locale)}
              </Button>
            </li>
          {/each}
        </ul>
      </nav>
    {/if}

    <main class={cn('mx-auto w-full max-w-[60rem] px-5 pt-4', canOrder ? 'pb-36' : 'pb-16')}>
      <h1 class="sr-only">{m.store_menu_title({ name: home.business.name })}</h1>
      {#if results}
        <section aria-labelledby="results-title" class="pt-2">
          <h2 id="results-title" class="font-heading text-lg font-semibold">
            {results.length === 0
              ? m.store_search_none({ query: query.trim() })
              : m.store_search_results({ query: query.trim() })}
          </h2>
          {#if results.length > 0}
            <div class="mt-1 divide-y divide-border md:grid md:grid-cols-2 md:gap-x-10 md:divide-y-0">
              {#each results as item (item.id)}
                <div class="md:border-b md:border-border">
                  <MenuItemRow {item} {currency} count={0} href={itemHref(item)} ratings={home.reviews.dishRatings} />
                </div>
              {/each}
            </div>
          {:else}
            <p class="mt-2 text-sm text-muted-foreground">{m.store_search_hint()}</p>
          {/if}
        </section>
      {:else if menu.categories.length === 0}
        <div class="py-16">
          <EmptyState icon="menu" title={m.store_menu_not_ready()} description={m.store_menu_not_ready_body()}>
            {#snippet actions()}
              <Button variant="outline" href={paths.landing}>{m.store_back_to({ name: home.business.name })}</Button>
            {/snippet}
          </EmptyState>
        </div>
      {:else}
        {#each menu.categories as c (c.id)}
          <section
            id={`cat-${c.id}`}
            data-cat={c.id}
            aria-labelledby={`cat-h-${c.id}`}
            class="scroll-mt-16 pt-4 pb-4 print:break-inside-auto print:pt-2"
          >
            <h2 id={`cat-h-${c.id}`} class="flex items-baseline gap-2 font-heading text-xl font-semibold print:break-after-avoid">
              {categoryName(c, i18n.locale)}
              <span class="text-sm font-normal text-muted-foreground tabular-nums">{c.items.length}</span>
            </h2>
            {#if categoryDescription(c, i18n.locale)}
              <p class="mt-1 max-w-[38rem] text-sm text-muted-foreground">{categoryDescription(c, i18n.locale)}</p>
            {/if}
            <div class="mt-1 divide-y divide-border md:grid md:grid-cols-2 md:gap-x-10 md:divide-y-0">
              {#each c.items as item (item.id)}
                <div class="md:border-b md:border-border print:break-inside-avoid">
                  <MenuItemRow {item} {currency} count={0} href={itemHref(item)} ratings={home.reviews.dishRatings} />
                </div>
              {/each}
            </div>
          </section>
        {/each}
        <div class="mt-6 flex justify-start print:hidden">
          <Button variant="ghost" size="sm" class="h-11 gap-2 text-muted-foreground" onclick={() => window.print()}>
            <Icon name="printer" size={16} />
            {m.store_menu_print()}
          </Button>
        </div>
      {/if}
      <div class="print:hidden">
        <StoreFooter name={home.business.name} storefront={home.storefront} details={false} />
      </div>
    </main>

    {#if canOrder}
      <div
        class="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden"
      >
        <!-- An order still on its way sits above the order pill (CX3). -->
        <LiveOrderPill class="flex w-full justify-center" />
        <Button
          href={cartCount > 0 ? cartHref : paths.order}
          onclick={wideCart}
          size="touch"
          class="pointer-events-auto h-14 w-full max-w-md justify-between rounded-full bg-foreground px-6 text-background shadow-lg hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
          data-testid="menu-order-pill"
        >
          {#if cartCount > 0 && store}
            <span class="font-semibold">{m.store_view_cart({ count: cartCount })}</span>
            <span class="tabular-nums">{m.store_plus_taxes({ amount: money(store.cart.roughSubtotal, currency) })}</span>
          {:else}
            <span class="font-semibold">{m.store_home_order()}</span>
            <Icon name="arrow-right" size={20} />
          {/if}
        </Button>
      </div>
    {:else}
      <LiveOrderPill floating />
    {/if}
  </div>
{/if}
