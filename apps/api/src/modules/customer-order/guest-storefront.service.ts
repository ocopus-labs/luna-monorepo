import { publicReviewSummary } from 'src/lib/reviews';
import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  businessFeatureGranted,
  loadGuestFeatureState,
  storefrontPlanOf,
} from 'src/lib/billing';
import {
  resolveBusinessPalette,
  resolveHomeActions,
  resolveHomeLanding,
  resolveOnlineBookingSettings,
  resolveStorefrontSettings,
} from '@ocopus/domain';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import type { BusinessHours } from 'src/lib/common/utils/business-hours.util';
import { storeOpenState } from 'src/lib/common/utils/store-hours.util';
import { publicStorefront } from 'src/lib/storefront';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  GuestHomeResponseDto,
  GuestOutletsResponseDto,
} from './dto/guest-storefront.dto';
import { MAX_BRAND_OUTLETS, publicBrand, publicOutlets } from './guest-outlets';
import { onlineOrderingConfigOf } from './online-order-rules';
import {
  projectPublicMenu,
  type PublicMenuCategory,
  type PublicMenuItem,
} from './public-menu';

/** Longest id a dish page accepts (menu ids are uuids or short slugs). */
const MAX_ITEM_ID = 64;

/**
 * The guest host's business pages that don't need online ordering
 * (consumer-pages-plan v2 §4, CX1): the business home, the browse menu and
 * the dish page. Each works whether ordering is on or off; a suspended or
 * deleted business is closed to the public (M4) like every guest route.
 *
 * Tenant safety: the business is resolved from the slug once and every
 * other read is keyed on its id. Nothing here reads guest data: the
 * payloads carry the business's own name, hours, menu and only the contact
 * fields the owner chose to show (`projectStorefront`).
 */
@Injectable()
export class GuestStorefrontService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly stockGate?: StockAvailabilityService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /** `GET public/business/:slug/home`: one query (the business row). */
  async home(
    slug: string,
    now: Date = new Date(),
  ): Promise<GuestHomeResponseDto> {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        name: true,
        slug: true,
        type: true,
        logo: true,
        description: true,
        settings: true,
        currency: true,
        timezone: true,
        address: true,
        contact: true,
        enabledFeatures: true,
        franchise: { select: { name: true, status: true, incomplete: true } },
      },
    });
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = (restaurant.settings ?? {}) as Record<string, unknown>;
    // Pricing v3 §3.1/3.3/3.4: the guest channels need the plan (or a grant)
    // and their toggle. Without them the home is view-only: the menu, the
    // contact and the hours, never an order, booking or review action.
    const access = await loadGuestFeatureState(
      this.cache,
      this.prisma,
      restaurant.id,
    );
    const online = onlineOrderingConfigOf(settings);
    const ordering =
      online.enabled === true &&
      businessFeatureGranted(access, 'online-ordering');
    const reviewsOn = businessFeatureGranted(access, 'reviews');
    const store = storeOpenState(
      (settings.businessHours as BusinessHours | undefined) ?? null,
      restaurant.timezone,
      now,
    );
    const storefront = publicStorefront(
      restaurant,
      'online',
      storefrontPlanOf(access),
      now,
    );
    const section = resolveStorefrontSettings(settings.storefront);
    const publicReviews = reviewsOn && section.reviews.public;
    // The weekly hours follow the online config's rule: hidden (GC4) means
    // left out of the payload; open/closed comes from `store` either way.
    const businessHours =
      storefront.configured && !storefront.showHours
        ? null
        : (settings.businessHours as Record<string, unknown> | undefined) ||
          null;

    return {
      business: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        type: restaurant.type,
        logo: restaurant.logo,
        description: restaurant.description,
        currency: restaurant.currency || (settings.currency as string) || 'INR',
        timezone: store.timezone,
        palette: resolveBusinessPalette(settings.palette),
      },
      store: {
        isOpen: store.isOpen,
        nextOpenAt: store.nextOpenAt,
        closesAt: store.closesAt,
        hoursConfigured: store.hoursConfigured,
      },
      ordering: {
        enabled: ordering,
        acceptsDelivery: ordering && online.acceptsDelivery === true,
        acceptsTakeaway: ordering && online.acceptsTakeaway === true,
      },
      home: {
        landing: resolveHomeLanding(section.home.landing, ordering),
        actions: resolveHomeActions(section.home, {
          ordering,
          // CX12: the same rule the booking page answers by (CX11): the
          // `reservations` feature on and Settings › Online bookings on.
          onlineBookings:
            (restaurant.enabledFeatures ?? []).includes('reservations') &&
            businessFeatureGranted(access, 'online-bookings') &&
            resolveOnlineBookingSettings(settings.onlineBooking).enabled,
          publicReviews,
          phone: !!storefront.contact.phone,
          location: !!(storefront.contact.address || storefront.contact.map),
        }),
      },
      reviews: {
        public: publicReviews,
        dishRatings: publicReviews && section.reviews.dishReviews,
        // CX8: the rating line ("4.6 · 132 verified visits"), public reviews
        // only, memoised 60 s; null while the owner keeps reviews private.
        summary: publicReviews
          ? await publicReviewSummary(this.prisma, restaurant.id)
          : null,
      },
      businessHours,
      storefront: storefront as unknown as Record<string, unknown>,
      // MAP-4: a brand's outlet links to "Other outlets" (listed on demand).
      brand: publicBrand(restaurant.franchise),
    };
  }

  /**
   * `GET public/business/:slug/outlets` (MAP-4): the brand's other public
   * outlets for "Outlets near you". Two queries for a brand outlet (this
   * row, then the brand's active, set-up stores; no warehouses), one for
   * anything else. Each outlet carries only what its own guest page shows
   * (`publicOutlets`).
   */
  async outlets(slug: string): Promise<GuestOutletsResponseDto> {
    const here = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        franchiseId: true,
        name: true,
        address: true,
        settings: true,
        franchise: { select: { name: true, status: true, incomplete: true } },
      },
    });
    assertBusinessPubliclyUsable(here?.status);
    const brand = publicBrand(here.franchise);
    if (!brand || !here.franchiseId) return { brand: null, outlets: [] };
    // Stores only (a warehouse has no guest pages), live and set up; never
    // this outlet (added from the first read, so a big brand can't drop it).
    const rows = await this.prisma.business.findMany({
      where: {
        franchiseId: here.franchiseId,
        status: 'active',
        onboardingCompletedAt: { not: null },
        slug: { not: slug },
        NOT: { businessKind: 'warehouse' },
      },
      select: { slug: true, name: true, address: true, settings: true },
      orderBy: { name: 'asc' },
      take: MAX_BRAND_OUTLETS - 1,
    });
    const self = {
      slug,
      name: here.name,
      address: here.address,
      settings: here.settings,
    };
    return { brand, outlets: publicOutlets([self, ...rows], slug) };
  }

  /** `GET public/business/:slug/menu`: the menu to browse, ordering on or off. */
  async menu(slug: string): Promise<{ categories: PublicMenuCategory[] }> {
    const restaurant = await this.publicBusiness(slug);
    return projectPublicMenu(
      { prisma: this.prisma, stockGate: this.stockGate },
      restaurant,
    );
  }

  /**
   * `GET public/business/:slug/item/:itemId`: one dish for its own page, in
   * the menu's item shape, with its category. 404 `MENU_ITEM_NOT_FOUND` when
   * the dish isn't on this business's menu or its category is hidden.
   */
  async item(
    slug: string,
    itemId: string,
  ): Promise<{
    item: PublicMenuItem;
    category: Omit<PublicMenuCategory, 'items'>;
  }> {
    const restaurant = await this.publicBusiness(slug);
    if (!itemId || itemId.length > MAX_ITEM_ID) throw itemNotFound();
    const { categories } = await projectPublicMenu(
      { prisma: this.prisma, stockGate: this.stockGate },
      restaurant,
      itemId,
    );
    const found = categories[0];
    const item = found?.items.find((i) => i.id === itemId);
    if (!found || !item) throw itemNotFound();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the category without its items
    const { items: _items, ...category } = found;
    return { item, category };
  }

  private async publicBusiness(slug: string) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true, enabledFeatures: true },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    return restaurant;
  }
}

function itemNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'MENU_ITEM_NOT_FOUND',
    message: 'This dish is not on the menu.',
  });
}
