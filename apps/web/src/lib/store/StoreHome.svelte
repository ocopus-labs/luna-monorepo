<script lang="ts">
  import type { MenuItem } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { hostConfig } from '$lib/host-config';
  import { guestLink } from '$lib/hosts';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { businessPaths, guestBusiness } from './business.svelte';
  import { onlineStore, storeStatus } from './context.svelte';
  import { customer, money } from './customer.svelte';
  import CartPill, { openCart } from './CartPill.svelte';
  import { pickFeatured } from './featured';
  import { businessJsonLd, businessShare } from './share';
  import StoreHead from './StoreHead.svelte';
  import StoreHomeView from './StoreHomeView.svelte';
  import LiveOrderPill from './LiveOrderPill.svelte';
  import PointsLine from './PointsLine.svelte';
  import BrandOutlets from './BrandOutlets.svelte';

  /**
   * The business home as a page (CX2): `/<slug>` when it lands on the home
   * (or ordering is off), `/<slug>/home` always. The business comes from the
   * layout; the dishes from the online menu when the store is here, else
   * from the page's server load (`featured`).
   */
  interface Props {
    dismissedAnnouncement: string | null;
    /** Is this page the business's canonical `/<slug>`? */
    canonical: boolean;
    /** The dish row the server picked (ordering off); null = pick from the store's menu. */
    featured?: { items: MenuItem[]; owners: boolean } | null;
  }

  let { dismissedAnnouncement, canonical, featured = null }: Props = $props();

  const business = guestBusiness();
  const store = onlineStore();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));
  const status = $derived(storeStatus(home.store, home.business.timezone));
  const share = $derived(businessShare(home));

  const dishes = $derived(featured ?? pickFeatured(store?.menu ?? null, home.storefront));
  const featuredTitle = $derived.by(() => {
    if (!dishes.owners) return m.store_recommended_title();
    const f = home.storefront.featured;
    const locale = i18n.locale;
    return (locale !== 'en' ? f?.titleTranslations?.[locale] : undefined) ?? f?.title ?? m.store_featured_title();
  });

  const orderTypes = $derived(
    [
      home.ordering.acceptsTakeaway ? m.store_type_takeaway() : null,
      home.ordering.acceptsDelivery ? m.store_type_delivery() : null,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  const absolute = (path: string) => guestLink(path, hostConfig(), page.url.origin);
  const jsonLd = $derived(
    canonical
      ? businessJsonLd(home, {
          url: absolute(`/order-online/${business.slug}`),
          menu: absolute(`/order-online/${business.slug}/menu`),
        })
      : null,
  );
</script>

<StoreHead
  title={home.business.name}
  description={share.description}
  canonical={`/order-online/${business.slug}`}
  indexable={canonical}
  image={share.image}
  largeImage={share.largeImage}
  {jsonLd}
/>

<StoreHomeView
  name={home.business.name}
  logo={home.business.logo}
  status={{ text: status.text, tone: home.store.hoursConfigured || !home.store.isOpen ? status.tone : 'none' }}
  storefront={home.storefront}
  hours={home.hours}
  timeZone={home.business.timezone}
  currency={home.business.currency}
  actions={store ? home.home.actions : home.home.actions.filter((a) => a !== 'order')}
  {orderTypes}
  orderHref={paths.order}
  menuHref={paths.menu}
  reviewsHref={paths.reviews}
  bookHref={paths.book}
  rating={home.reviews.summary}
  featured={dishes.items}
  {featuredTitle}
  itemHref={(item) => paths.item(item.id)}
  slug={business.slug}
  {dismissedAnnouncement}
  account={{
    name: customer.user ? customer.user.name || customer.user.email || '' : null,
    href: paths.account,
    onSignIn: () => (customer.signInOpen = true),
  }}
  cartCount={store?.cart.count ?? 0}
  onCart={() => openCart(paths)}
  coverPriority
  outlets={home.brand ? brandOutlets : undefined}
>
  {#snippet points()}
    <PointsLine slug={business.slug} name={home.business.name} class="mb-4" />
  {/snippet}
</StoreHomeView>

{#snippet brandOutlets()}
  <!-- MAP-4: the brand's other outlets, nearest the guest's delivery spot first. -->
  <BrandOutlets slug={business.slug} from={store?.delivery.spot?.pin ?? null} />
{/snippet}

{#if store && store.cart.count > 0}
  <!-- CX4: the cart pill on the business home too, the live order above it. -->
  <CartPill
    count={store.cart.count}
    amount={m.store_plus_taxes({ amount: money(store.cart.roughSubtotal, home.business.currency) })}
    href={paths.cart}
    onWide={() => goto(`${paths.order}?cart=1`)}
  >
    {#snippet dock()}<LiveOrderPill class="flex w-full justify-center" />{/snippet}
  </CartPill>
{:else}
  <LiveOrderPill floating />
{/if}
