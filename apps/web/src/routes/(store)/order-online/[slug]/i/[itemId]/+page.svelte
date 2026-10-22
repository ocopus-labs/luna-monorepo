<script lang="ts">
  import { cartRailShown, openCart, plainClick } from '$lib/store/CartPill.svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Button, EmptyState, Icon, Img, QuantityStepper, cn, toast } from '@ocopus/ui';
  import {
    defaultSelection,
    displayUnitPrice,
    lineFromSelection,
    selectionProblems,
    type Selection,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { showLikedPercent } from '@ocopus/domain/browser';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { hostConfig } from '$lib/host-config';
  import { guestLink } from '$lib/hosts';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cloudImage, cloudImageSrc } from '$lib/media/image';
  import { businessPaths, guestBusiness, itemRoutePath } from '$lib/store/business.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { customer, menuMoney } from '$lib/store/customer.svelte';
  import ItemChoices from '$lib/store/ItemChoices.svelte';
  import { categoryName, groupName, itemDescription, itemName, optionName } from '$lib/store/menu-text';
  import { shareText } from '$lib/store/share';
  import StoreHead from '$lib/store/StoreHead.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import type { PageData } from './$types';

  /**
   * The dish page (consumer-pages-plan v2 §4.5, U01, CX2): `/<slug>/i/<id>`,
   * a link a guest can share. The photo big, the name, price, food type and
   * tags, the description, and (when the business takes orders online) the
   * choices with a sticky quantity and "Add to cart ₹" in thumb reach. With
   * ordering off it reads the same and points to the menu. The sheet on the
   * menu stays the fast way to add; it links here.
   */
  let { data }: { data: PageData } = $props();

  const business = guestBusiness();
  const store = onlineStore();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));
  const currency = $derived(home.business.currency);
  const status = $derived(storeStatus(home.store, home.business.timezone));

  // The store's copy of the dish when there is one (same projection, kept
  // fresh with the cart); else the page's own read.
  const item = $derived(
    (data.dish && store?.menu.categories.flatMap((c) => c.items).find((i) => i.id === data.dish!.item.id)) ??
      data.dish?.item ??
      null,
  );
  // CX9: "92% liked", when the owner shows dish ratings and enough guests rated it.
  const liked = $derived(!!item && home.reviews.dishRatings && showLikedPercent(item.likedPercent, item.reviewCount));
  const category = $derived(data.dish?.category ?? null);
  const name = $derived(item ? itemName(item, i18n.locale) : '');
  const description = $derived(item ? itemDescription(item, i18n.locale) : '');
  const canAdd = $derived(!!store && !!item?.isAvailable && home.home.actions.includes('order'));
  const back = $derived(store ? paths.order : paths.menu);

  let selection = $state<Selection>({});
  let removals = $state<string[]>([]);
  let note = $state('');
  let quantity = $state(1);
  let showProblems = $state(false);
  let added = $state(false);

  function reset() {
    if (!item) return;
    selection = defaultSelection(item);
    removals = [];
    note = '';
    quantity = 1;
    showProblems = false;
  }
  // A new dish (client navigation between dish pages) starts fresh.
  let shownId = '';
  $effect(() => {
    if (item && item.id !== shownId) {
      shownId = item.id;
      added = false;
      reset();
    }
  });

  const problems = $derived(item ? selectionProblems(item, selection) : {});
  const line = $derived(item ? lineFromSelection(item, selection, { quantity, removals, note }) : null);
  const unit = $derived(line ? displayUnitPrice(line) : 0);

  function add() {
    if (!store || !item || !line) return;
    const first = Object.keys(problems)[0];
    if (first) {
      showProblems = true;
      document.querySelector(`[data-group="${CSS.escape(first)}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      return;
    }
    store.cart.add(line);
    added = true;
    reset();
  }

  const shareUrl = $derived(item ? guestLink(itemRoutePath(business.slug, item.id), hostConfig(), page.url.origin) : '');
  async function shareDish() {
    if (!item) return;
    const title = `${name} · ${home.business.name}`;
    try {
      if (navigator.share) {
        await navigator.share({ title, url: shareUrl });
        return;
      }
      await navigator.clipboard.writeText(shareUrl);
      toast.success(m.store_dish_link_copied());
    } catch (err) {
      // The guest closed the share sheet: nothing to say.
      if ((err as DOMException)?.name !== 'AbortError') toast.error(m.store_dish_share_failed());
    }
  }

  const tags = $derived(item ? item.tags.slice(0, 3) : []);
  const og = $derived(
    item?.image ? cloudImageSrc(item.image, 'og') : home.storefront.cover ? cloudImageSrc(home.storefront.cover.url, 'og') : null,
  );
  const priceDelta = (p: number) => (p > 0 ? `+${menuMoney(p, currency)}` : '');
  const cartCount = $derived(store?.cart.count ?? 0);
</script>

{#if item}
  <StoreHead
    title={`${item.name} · ${home.business.name}`}
    description={shareText(item.description) || m.store_dish_description({ name: item.name, business: home.business.name, price: menuMoney(item.price, currency) })}
    canonical={itemRoutePath(business.slug, item.id)}
    indexable
    image={og}
    largeImage={!!og}
    jsonLd={{
      '@context': 'https://schema.org',
      '@type': 'MenuItem',
      name: item.name,
      ...(item.description && { description: shareText(item.description, 300) }),
      ...(item.image && { image: cloudImageSrc(item.image, 'hero') }),
      ...(item.veg === true && { suitableForDiet: 'https://schema.org/VegetarianDiet' }),
      offers: { '@type': 'Offer', price: item.price, priceCurrency: currency },
    }}
  />
{/if}

{#if !item}
  {#if data.dishState === 'not-found'}
    <div class="min-h-dvh bg-background">
      <StoreHeader
        name={home.business.name}
        logo={home.business.logo}
        back={{ href: paths.menu, label: m.store_dish_back_menu() }}
      />
      <main class="mx-auto max-w-sm px-6 py-20" data-testid="dish-not-found">
        <EmptyState icon="not-found" title={m.store_dish_not_found()} description={m.store_dish_not_found_body()} level={2}>
          {#snippet actions()}
            <Button href={paths.menu}>{m.store_dish_back_menu()}</Button>
          {/snippet}
        </EmptyState>
      </main>
    </div>
  {:else}
    <StoreUnavailable
      reason={data.dishState === 'ok' ? 'unreachable' : data.dishState}
      mode="online"
      home={{ href: paths.menu, label: m.store_dish_back_menu() }}
    />
  {/if}
{:else}
  <div class="min-h-dvh bg-background" data-testid="dish-page">
    <StoreHeader
      name={home.business.name}
      logo={home.business.logo}
      nameIsHeading={false}
      status={store ? status.text : undefined}
      tone={home.store.hoursConfigured || !home.store.isOpen ? status.tone : 'none'}
      back={{ href: back, label: store ? m.store_back_to({ name: home.business.name }) : m.store_dish_back_menu() }}
      cartCount={cartCount}
      onCart={store && cartCount > 0 ? () => openCart(paths) : undefined}
      account={{
        name: customer.user ? customer.user.name || customer.user.email || '' : null,
        href: paths.account,
        onSignIn: () => (customer.signInOpen = true),
      }}
    />

    <div
      class={cn(
        'mx-auto grid w-full max-w-[64rem] gap-x-12 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:px-5 md:pt-8',
        canAdd ? 'pb-32' : 'pb-16',
      )}
    >
      {#if item.image}
        <div class="md:sticky md:top-8 md:self-start">
          <div class="flex justify-center bg-muted px-6 pt-8 pb-8 md:rounded-[1.75rem] md:py-12">
            <Img
              image={cloudImage(item.image, 'hero')}
              loading="eager"
              fetchpriority="high"
              alt={name}
              class={cn(
                'aspect-square w-[min(19rem,72vw)] rounded-full bg-background object-cover shadow-md md:w-full md:max-w-[22rem]',
                !item.isAvailable && 'opacity-60 grayscale',
              )}
            />
          </div>
        </div>
      {/if}

      <main class={cn('min-w-0 px-5 md:px-0', item.image ? 'pt-6 md:pt-2' : 'pt-8 md:col-span-2 md:max-w-[38rem]')}>
        {#if category}
          <a
            href={`${paths.menu}#cat-${category.id}`}
            class="-ml-1 inline-flex min-h-11 items-center gap-1 rounded-sm px-1 text-sm font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {categoryName({ ...category, items: [] }, i18n.locale)}
          </a>
        {/if}
        <h1 class="mt-1 font-heading text-[1.75rem] leading-9 font-semibold tracking-[-0.015em] text-pretty">
          {name}
        </h1>
        <div class="mt-1 flex items-center justify-between gap-4">
          <p class="text-lg font-semibold tabular-nums">{menuMoney(item.price, currency)}</p>
          <Button
            variant="ghost"
            size="sm"
            aria-label={m.store_dish_share({ name })}
            data-testid="dish-share"
            class="-mr-2 h-11 gap-1.5 rounded-full px-3 text-muted-foreground hover:text-foreground"
            onclick={shareDish}
          >
            <Icon name="share" size={16} />
            {m.store_dish_share_short()}
          </Button>
        </div>

        {#if item.veg !== null || tags.length > 0 || liked}
          <p class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
            {#if item.veg !== null}
              <span class="inline-flex items-center gap-1.5">
                <VegMark veg={item.veg} />{item.veg ? m.store_item_veg() : m.store_item_non_veg()}
              </span>
            {/if}
            {#each tags as tag (tag)}
              <span class="capitalize before:mr-3 before:text-border before:content-['·'] first:before:hidden">{tag}</span>
            {/each}
            {#if liked}
              <!-- CX9: "92% liked" (guests' dish ratings; only when the owner shows them). -->
              <span class="inline-flex items-center gap-1 before:mr-2 before:text-border before:content-['·'] first:before:hidden" data-testid="item-liked-percent">
                <Icon name="thumb-up" size={16} />
                <span class="tabular-nums">{m.store_liked_percent({ percent: item.likedPercent ?? 0 })}</span>
                <span class="tabular-nums">· {m.store_ratings_count({ count: item.reviewCount })}</span>
              </span>
            {/if}
          </p>
        {/if}

        {#if description}
          <p class="mt-4 max-w-[38rem] text-[0.9375rem] leading-7 text-pretty text-foreground/85">{description}</p>
        {/if}

        {#if !item.isAvailable}
          <p class="mt-5 rounded-2xl bg-muted px-4 py-3 text-sm font-medium" role="status">
            {m.store_dish_sold_out()}
          </p>
        {/if}

        {#if canAdd}
          {#if !home.store.isOpen}
            <p class="mt-5 text-sm text-muted-foreground">{m.store_closed_browse()}</p>
          {/if}
          <div class="mt-6">
            <ItemChoices
              {item}
              {currency}
              {problems}
              {showProblems}
              bind:selection
              bind:removals
              bind:note
              class="px-0"
              headingLevel={2}
            />
          </div>
        {:else if item.groups.length > 0}
          <!-- Ordering off: the choices to read, with their prices. -->
          {#each item.groups as group (group.id)}
            <section class="mt-6 border-t border-border pt-4" aria-labelledby={`rg-${group.id}`}>
              <h2 id={`rg-${group.id}`} class="text-base font-semibold">{groupName(group, i18n.locale)}</h2>
              <ul class="mt-1">
                {#each group.options as o (o.id)}
                  <li class="flex min-h-10 items-center justify-between gap-4 text-[0.9375rem]">
                    <span class={cn(!o.isAvailable && 'text-muted-foreground line-through')}>{optionName(o, i18n.locale)}</span>
                    <span class="text-muted-foreground tabular-nums">{priceDelta(o.price)}</span>
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        {/if}

        {#if !canAdd}
          <div class="mt-8 flex flex-col gap-3 sm:flex-row">
            <Button href={paths.menu} variant="outline" size="touch" class="rounded-full px-6">
              {m.store_dish_back_menu()}
            </Button>
            {#if store && home.home.actions.includes('order')}
              <Button href={paths.order} size="touch" class="rounded-full px-6">{m.store_home_order()}</Button>
            {/if}
          </div>
        {/if}
      </main>
    </div>

    {#if canAdd}
      <div
        class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 backdrop-blur-sm pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        {#if added && cartCount > 0}
          <div
            class={cn(
              'mx-auto flex w-full max-w-[64rem] items-center justify-between gap-3 px-5 pt-3 text-sm',
              item.image && 'md:pl-[calc(50%+1.5rem)]',
            )}
            role="status"
          >
            <span class="flex items-center gap-2 font-medium">
              <Icon name="check-circle" size={20} class="text-success" />
              {m.store_dish_added()}
            </span>
            <Button
              href={paths.cart}
              onclick={(e: MouseEvent) => {
                if (!plainClick(e) || !cartRailShown()) return;
                e.preventDefault();
                void goto(`${paths.order}?cart=1`);
              }}
              variant="link"
              size="sm"
              class="h-11 gap-1 px-0"
              data-testid="dish-view-cart"
            >
              {m.store_view_cart({ count: cartCount })}
              <Icon name="arrow-right" size={16} />
            </Button>
          </div>
        {/if}
        <!-- From 768 px the bar sits under the details column, beside the photo. -->
        <div
          class={cn(
            'mx-auto flex w-full max-w-[64rem] items-center gap-3 px-5 pt-3',
            item.image && 'md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-x-12',
          )}
        >
          <div class={cn('flex w-full items-center gap-3', item.image && 'md:col-start-2')}>
          <QuantityStepper
            value={quantity}
            label={m.store_line_quantity({ name })}
            min={1}
            max={50}
            size="touch"
            class="rounded-full bg-muted"
            onValueChange={(v) => (quantity = v)}
          />
          <Button
            size="touch"
            class="h-14 flex-1 justify-between rounded-full bg-foreground px-6 font-semibold text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
            onclick={add}
            data-testid="dish-add"
          >
            <span>{m.store_item_add_to_cart()}</span>
            <span class="tabular-nums">{menuMoney(unit * quantity, currency)}</span>
          </Button>
          </div>
        </div>
      </div>
    {/if}
  </div>
{/if}
