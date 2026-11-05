<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { Button, Icon, Img, cn } from '@ocopus/ui';
  import type {
    GuestDayHours,
    MenuItem,
    PublicStorefront,
    StoreHomeAction,
  } from '@ocopus/client-core';
  import { formatPhone } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cloudImage } from '$lib/media/image';
  import { ownerText } from './announcement';
  import { menuMoney } from './customer.svelte';
  import { itemName } from './menu-text';
  import { EXTERNAL_REL } from './social';
  import StoreAnnouncement from './StoreAnnouncement.svelte';
  import StoreCover from './StoreCover.svelte';
  import StoreLocationMap from './StoreLocationMap.svelte';
  import { directionsHref, mapsAppFor, opensInNewTab, type MapsApp } from './directions';
  import StoreFooter from './StoreFooter.svelte';
  import StoreHeader from './StoreHeader.svelte';
  import StoreHours from './StoreHours.svelte';
  import StoreSocialLinks from './StoreSocialLinks.svelte';

  /**
   * The business home (consumer-pages-plan v2 §4, CX2): who the business
   * is, whether it's open, and the few things a guest came to do (order,
   * see the menu, call, find it), then hours, address, contact and the
   * owner's links. It works with online ordering off, so `/<slug>` never
   * dead-ends. Rows and hairlines, one accent; only what the owner shows
   * (nothing about, contact or address until Guest pages is set up, as on
   * the menu). Data in, no fetching: the live page and the settings preview
   * both render it.
   */
  interface Props {
    name: string;
    logo: string | null;
    status: { text: string; tone: 'open' | 'closed' | 'none' };
    storefront: PublicStorefront;
    hours: readonly GuestDayHours[] | null;
    timeZone: string;
    currency: string;
    /** The home's actions in page order (API: available and not hidden). */
    actions: readonly StoreHomeAction[];
    /** "Takeaway · Delivery" under Order online. */
    orderTypes?: string;
    orderHref: string;
    menuHref: string;
    /** `/<slug>/reviews` (CX9); the action and the rating line link there. */
    reviewsHref?: string;
    /** `/<slug>/book` (CX12): "Book a table" when online bookings are on. */
    bookHref?: string;
    /** The rating line ("4.6 · 132 verified visits"), public reviews only. */
    rating?: { readonly average: number | null; readonly count: number } | null;
    /** The owner's featured dishes (or suggestions) on sale now; empty hides the row. */
    featured?: readonly MenuItem[];
    featuredTitle?: string;
    itemHref: (item: MenuItem) => string;
    slug?: string;
    dismissedAnnouncement?: string | null;
    account?: { name: string | null; href: string; onSignIn: () => void };
    cartCount?: number;
    onCart?: () => void;
    coverPriority?: boolean;
    /** CX13: the signed-in guest's points line (the live page only). */
    points?: Snippet;
    /** MAP-4: the brand's other outlets (live page, brand outlets only). */
    outlets?: Snippet;
  }

  let {
    name,
    logo,
    status,
    storefront,
    hours,
    timeZone,
    currency,
    actions,
    orderTypes,
    orderHref,
    menuHref,
    reviewsHref = '#',
    bookHref = '#',
    rating = null,
    featured = [],
    featuredTitle,
    itemHref,
    slug = '',
    dismissedAnnouncement = null,
    account,
    cartCount = 0,
    onCart,
    coverPriority = false,
    points,
    outlets,
  }: Props = $props();

  /** Identity data shows once the owner set Guest pages up (GC2 rule). */
  const sf = $derived(storefront.configured ? storefront : null);
  const contact = $derived(sf?.contact ?? {});
  const about = $derived(sf?.about ? ownerText(sf.about, sf.aboutTranslations, i18n.locale) : null);
  const shownHours = $derived(
    hours && (!storefront.configured || storefront.showHours) ? hours : null,
  );
  const can = $derived(new Set(actions));
  // MAP-3: the device's own maps app (Apple Maps, `geo:` on Android, else
  // Google Maps), picked after hydration so the server render matches.
  let mapsApp = $state<MapsApp>('google');
  onMount(() => (mapsApp = mapsAppFor(navigator.userAgent)));
  const directions = $derived(
    directionsHref(mapsApp, {
      point: contact.map ?? null,
      name,
      address: contact.address ?? null,
    }),
  );
  const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;
  const host = (url: string) => {
    try {
      return new URL(url).host.replace(/^www\./, '');
    } catch {
      return url;
    }
  };
  const linkIcon = { menu: 'menu', booking: 'date', other: 'link' } as const;
  const showCall = $derived(can.has('call') && !!contact.phone);
  const showDirections = $derived(can.has('directions') && !!directions);
  const showReviews = $derived(can.has('reviews'));
  const ratingLine = $derived(
    showReviews && rating && rating.count > 0 && rating.average !== null
      ? m.store_home_rating_line({ average: rating.average.toFixed(1), count: rating.count })
      : null,
  );
  const hasDetails = $derived(
    !!shownHours ||
      !!contact.map ||
      (!!contact.address && !showDirections) ||
      !!contact.phone ||
      !!contact.email ||
      !!contact.website,
  );

  /** The first action's ink: the dark hero button (the accent in dark mode). */
  const heroInk =
    'bg-foreground text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90';
  const row =
    'flex min-h-14 w-full items-center gap-3.5 py-2 text-left text-[0.9375rem] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm';
</script>

<div class="min-h-dvh bg-background" data-testid="store-home">
  <StoreHeader
    {name}
    {logo}
    status={status.text}
    tone={status.tone}
    {account}
    {cartCount}
    onCart={cartCount > 0 ? onCart : undefined}
  />

  <div class="mx-auto w-full max-w-[75rem] px-5 pt-5 pb-16">
    {#if storefront.cover}
      <StoreCover
        url={storefront.cover.url}
        alt={storefront.cover.alt}
        priority={coverPriority}
        class="mb-6"
      />
    {/if}

    <div class="grid gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_22.5rem]">
      <main class="min-w-0">
        {#if storefront.announcement}
          <StoreAnnouncement
            announcement={storefront.announcement}
            {slug}
            dismissed={dismissedAnnouncement}
          />
        {/if}

        {@render points?.()}

        {#if ratingLine}
          <!-- CX9: the rating line, from public reviews only; a link to them. -->
          <a
            href={reviewsHref}
            class="mb-5 inline-flex min-h-11 items-center gap-2 rounded-full text-[0.9375rem] font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            data-testid="home-rating"
          >
            <Icon name="favourite" variant="duotone" size={20} class="text-warning" />
            <span class="tabular-nums">{ratingLine}</span>
            <Icon name="chevron-right" size={16} class="text-muted-foreground" />
          </a>
        {/if}

        {#if about}
          <p
            class="max-w-[38rem] text-[1.0625rem] leading-7 text-pretty whitespace-pre-line text-foreground"
            data-testid="home-about"
          >
            {about}
          </p>
        {/if}

        <!-- What the guest came for: order, or the menu. -->
        <div class={cn('flex max-w-[38rem] flex-col gap-3', about && 'mt-7')}>
          {#if can.has('order')}
            <Button
              href={orderHref}
              size="touch"
              class="h-auto min-h-14 w-full justify-between gap-4 rounded-full bg-foreground px-6 py-3 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
              data-testid="home-order"
            >
              <span class="text-base font-semibold">{m.store_home_order()}</span>
              <span class="flex items-center gap-2 text-sm font-normal">
                {#if orderTypes}<span class="text-right">{orderTypes}</span>{/if}
                <Icon name="arrow-right" size={20} />
              </span>
            </Button>
          {/if}
          {#if can.has('menu')}
            <Button
              href={menuHref}
              size="touch"
              variant={can.has('order') ? 'outline' : 'primary'}
              class={cn(
                'h-auto min-h-14 w-full justify-between gap-4 rounded-full px-6 py-3',
                !can.has('order') && heroInk,
              )}
              data-testid="home-menu"
            >
              <span class="text-base font-semibold">{m.store_home_menu()}</span>
              <Icon name="arrow-right" size={20} />
            </Button>
          {/if}
          {#if can.has('book')}
            <!-- CX12: online table bookings (request or instant, per the owner). -->
            <Button
              href={bookHref}
              size="touch"
              variant={can.has('order') || can.has('menu') ? 'outline' : 'primary'}
              class={cn(
                'h-auto min-h-14 w-full justify-between gap-4 rounded-full px-6 py-3',
                !can.has('order') && !can.has('menu') && heroInk,
              )}
              data-testid="home-book"
            >
              <span class="text-base font-semibold">{m.store_home_book()}</span>
              <Icon name="arrow-right" size={20} />
            </Button>
          {/if}
          {#if status.tone === 'closed' && can.has('order')}
            <p class="px-1 text-sm text-muted-foreground">{m.store_home_closed_note()}</p>
          {/if}
        </div>

        {#if showCall || showDirections || showReviews}
          <ul
            class="mt-8 max-w-[38rem] divide-y divide-border border-y border-border"
            aria-label={showReviews ? m.store_home_quick_links() : m.store_home_reach()}
          >
            {#if showCall && contact.phone}
              <li>
                <a class={row} href={telHref(contact.phone)} data-testid="home-call">
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"
                  >
                    <Icon name="phone" size={20} />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium">{m.store_home_call()}</span>
                    <span class="block text-sm text-muted-foreground tabular-nums"
                      >{formatPhone(contact.phone)}</span
                    >
                  </span>
                  <Icon name="chevron-right" size={16} class="text-muted-foreground" />
                </a>
              </li>
            {/if}
            {#if showReviews}
              <li>
                <a class={row} href={reviewsHref} data-testid="home-reviews">
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"
                  >
                    <Icon name="reviews" size={20} />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium">{m.store_home_reviews()}</span>
                    <span class="block text-sm text-muted-foreground tabular-nums"
                      >{ratingLine ?? m.store_home_reviews_hint()}</span
                    >
                  </span>
                  <Icon name="chevron-right" size={16} class="text-muted-foreground" />
                </a>
              </li>
            {/if}
            {#if showDirections && directions}
              <li>
                <a
                  class={row}
                  href={directions}
                  target={opensInNewTab(directions) ? '_blank' : undefined}
                  rel={opensInNewTab(directions) ? EXTERNAL_REL : undefined}
                  data-testid="home-directions"
                >
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"
                  >
                    <Icon name="map-point" size={20} />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium">{m.store_info_directions()}</span>
                    {#if contact.address}
                      <span class="block truncate text-sm text-muted-foreground"
                        >{contact.address}</span
                      >
                    {/if}
                  </span>
                  <Icon name="arrow-up-right" size={16} class="text-muted-foreground" />
                  {#if opensInNewTab(directions)}<span class="sr-only"
                      >{m.store_link_new_tab()}</span
                    >{/if}
                </a>
              </li>
            {/if}
          </ul>
        {/if}

        {#if featured.length > 0}
          <section aria-labelledby="home-featured" class="mt-10">
            <div class="flex items-baseline justify-between gap-4">
              <h2 id="home-featured" class="font-heading text-lg font-semibold">
                {featuredTitle ?? m.store_featured_title()}
              </h2>
              <Button
                variant="link"
                size="sm"
                href={menuHref}
                class="h-11 gap-1 px-0 text-muted-foreground"
              >
                {m.store_view_all()}
                <Icon name="arrow-right" size={16} />
              </Button>
            </div>
            <ul
              class="-mx-5 mt-3 flex snap-x snap-mandatory scroll-px-5 [scrollbar-width:none] gap-4 overflow-x-auto overscroll-x-contain px-5 pb-1 md:mx-0 md:grid md:snap-none md:grid-cols-3 md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden"
              data-testid="home-featured-row"
            >
              {#each featured as item (item.id)}
                <li class="w-[9.5rem] shrink-0 snap-start md:w-auto">
                  <a
                    href={itemHref(item)}
                    class="group block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Img
                      image={cloudImage(item.image, 'hero')}
                      class="aspect-square w-full rounded-2xl bg-muted object-cover"
                    >
                      {#snippet fallback()}
                        <span
                          class="flex aspect-square w-full items-center justify-center rounded-2xl bg-muted font-heading text-3xl font-semibold text-muted-foreground"
                          aria-hidden="true"
                        >
                          {itemName(item, i18n.locale).slice(0, 1)}
                        </span>
                      {/snippet}
                    </Img>
                    <span class="mt-2.5 flex items-start gap-1.5">
                      <VegMark veg={item.veg} class="mt-1" />
                      <span
                        class="line-clamp-2 text-sm leading-5 font-medium group-hover:underline"
                      >
                        {itemName(item, i18n.locale)}
                      </span>
                    </span>
                    <span class="mt-1 block text-sm text-muted-foreground tabular-nums">
                      {menuMoney(item.price, currency)}
                    </span>
                  </a>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if sf && sf.links.length > 0}
          <section aria-labelledby="home-links" class="mt-10 max-w-[38rem]">
            <h2 id="home-links" class="font-heading text-lg font-semibold">
              {m.store_info_links({ name })}
            </h2>
            <ul class="mt-2 divide-y divide-border border-y border-border">
              {#each sf.links as l (l.url)}
                <li>
                  <a class={row} href={l.url} target="_blank" rel={EXTERNAL_REL}>
                    <Icon name={linkIcon[l.kind]} size={20} class="text-muted-foreground" />
                    <span class="min-w-0 flex-1 truncate font-medium">{l.label}</span>
                    <span class="hidden truncate text-sm text-muted-foreground sm:inline"
                      >{host(l.url)}</span
                    >
                    <Icon name="arrow-up-right" size={16} class="text-muted-foreground" />
                    <span class="sr-only">{m.store_link_new_tab()}</span>
                  </a>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      </main>

      {#if hasDetails || (sf && sf.social.length > 0)}
        <aside class="flex min-w-0 flex-col gap-8" aria-label={m.store_info_about()}>
          {#if shownHours}
            <section aria-labelledby="home-hours">
              <h2 id="home-hours" class="font-heading text-lg font-semibold">
                {m.store_info_hours()}
              </h2>
              <StoreHours hours={shownHours} {timeZone} class="mt-2" />
            </section>
          {/if}

          {#if contact.map || (contact.address && !showDirections)}
            <section aria-labelledby="home-address">
              <h2 id="home-address" class="font-heading text-lg font-semibold">
                {m.store_info_address()}
              </h2>
              {#if contact.address}
                <p class="mt-2 text-[0.9375rem] leading-6 text-pretty">{contact.address}</p>
              {/if}
              {#if contact.map}
                <StoreLocationMap
                  point={contact.map}
                  {name}
                  address={contact.address ?? null}
                  class="mt-3 h-44"
                />
                {#if directions && !showDirections}
                  <Button
                    href={directions}
                    target={opensInNewTab(directions) ? '_blank' : undefined}
                    rel={opensInNewTab(directions) ? EXTERNAL_REL : undefined}
                    variant="outline"
                    class="mt-3 rounded-full"
                    data-testid="home-map-directions"
                  >
                    <Icon name="map-point" />
                    {m.store_info_directions()}
                    {#if opensInNewTab(directions)}<span class="sr-only"
                        >{m.store_link_new_tab()}</span
                      >{/if}
                  </Button>
                {/if}
              {/if}
            </section>
          {/if}

          {@render outlets?.()}

          {#if contact.phone || contact.email || contact.website}
            <section aria-labelledby="home-contact">
              <h2 id="home-contact" class="font-heading text-lg font-semibold">
                {m.store_info_contact()}
              </h2>
              <ul class="mt-1">
                {#if contact.phone}
                  <li>
                    <a class={row} href={telHref(contact.phone)}>
                      <Icon name="phone" size={20} class="text-muted-foreground" />
                      <span class="tabular-nums">{formatPhone(contact.phone)}</span>
                    </a>
                  </li>
                {/if}
                {#if contact.email}
                  <li>
                    <a class={row} href={`mailto:${contact.email}`}>
                      <Icon name="mail" size={20} class="text-muted-foreground" />
                      <span class="min-w-0 truncate">{contact.email}</span>
                    </a>
                  </li>
                {/if}
                {#if contact.website}
                  <li>
                    <a class={row} href={contact.website} target="_blank" rel={EXTERNAL_REL}>
                      <Icon name="link" size={20} class="text-muted-foreground" />
                      <span class="min-w-0 truncate">{host(contact.website)}</span>
                      <span class="sr-only">{m.store_link_new_tab()}</span>
                    </a>
                  </li>
                {/if}
              </ul>
            </section>
          {/if}

          {#if sf && sf.social.length > 0}
            <StoreSocialLinks links={sf.social} label={m.store_social_title({ name })} />
          {/if}
        </aside>
      {/if}
    </div>

    <StoreFooter
      {name}
      accountHref={account?.href}
      signedIn={!!account && account.name !== null}
      {storefront}
      details={false}
    />
  </div>
</div>
