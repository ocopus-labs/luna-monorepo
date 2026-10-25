import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  END_CUSTOMER_NOTICE_VERSION,
  wireItemHasVariants,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LoyaltyService } from '../loyalty';
import { writePlatformAudit } from 'src/lib/billing/platform-audit';
import {
  resolveLineModifiers,
  type ModifierMenuGroup,
} from '../order/order-modifier-validation';
import { roundMoney } from 'src/lib/payments';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { readPricingMenu } from 'src/modules/catalog';
import {
  orderTrackingExpired,
  type TrackingRetentionOrder,
} from 'src/lib/common/utils/order-tracking-retention.util';

/** Orders that have ended (the tracker stops; the list's "Earlier"). */
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

/**
 * The account's order filters (CX4, `status=`): still moving, completed, or
 * cancelled (a refunded order is a cancelled one to the guest).
 */
export const ACCOUNT_ORDER_STATUS_FILTERS = [
  'active',
  'completed',
  'cancelled',
] as const;
export type AccountOrderStatusFilter =
  (typeof ACCOUNT_ORDER_STATUS_FILTERS)[number];

function statusWhere(
  filter: AccountOrderStatusFilter | undefined,
): Prisma.OrderWhereInput {
  switch (filter) {
    case 'active':
      return { status: { notIn: CLOSED_ORDER_STATUSES } };
    case 'completed':
      return { status: 'completed' };
    case 'cancelled':
      return { status: { in: ['cancelled', 'refunded'] } };
    default:
      return {};
  }
}

/**
 * The tracker link the account may follow for an order: only an order this
 * account placed itself (the per-restaurant Customer row can be shared
 * through an unverified phone, and the token is a bearer credential), and
 * only while the link works. The tracker is the order's detail page in every
 * state (CX4, plan §4.15), so an ended order keeps its link (and its
 * receipt) until tracker retention ends it (BE-PUB-08, 30 days).
 */
function trackingTokenFor(
  order: TrackingRetentionOrder & {
    customerInfo: unknown;
    trackingToken: string | null;
    endCustomerId?: string | null;
  },
  endCustomerId: string,
  now: Date,
): string | null {
  const info = order.customerInfo as { endCustomerId?: unknown } | null;
  const placedBy = order.endCustomerId ?? info?.endCustomerId;
  if (placedBy !== endCustomerId) return null;
  if (orderTrackingExpired(order, now)) return null;
  // The column, which is what the track routes resolve: an order split off
  // another still carries the source's token in its JSON, but not the column.
  return order.trackingToken ?? null;
}

/**
 * Accepted = declared 18+ against the current storefront notice. A later
 * notice version asks again (the age declaration is re-confirmed with it).
 */
export function isNoticeAccepted(ec: {
  ageConfirmedAt: Date | null;
  noticeVersion: string | null;
}): boolean {
  return (
    ec.ageConfirmedAt != null &&
    ec.noticeVersion === END_CUSTOMER_NOTICE_VERSION
  );
}

const MAX_ORDER_LIMIT = 50;
const DEFAULT_ORDER_LIMIT = 20;
/** The hub lists at most this many places (the most recent). */
const MAX_PLACES = 50;
/** `live` orders: placed in the last 24 hours and not closed. */
const LIVE_ORDER_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Loyalty accounts read for one guest (one per business they used). */
const MAX_LOYALTY_ACCOUNTS = 50;
/** A business a guest can no longer open (`assertBusinessPubliclyUsable`). */
const HIDDEN_BUSINESS_STATUSES = ['deleted', 'suspended'];

@Injectable()
export class CustomerMeService {
  private readonly logger = new Logger(CustomerMeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyService,
  ) {}

  async getProfile(endCustomerId: string) {
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        phoneNumber: true,
        phoneNumberVerified: true,
        createdAt: true,
        // The pending-deletion banner reads this (BE-12, ONL-FR-62).
        deletionRequestedAt: true,
        // Compliance PR-5: null until the notice + 18+ declaration.
        ageConfirmedAt: true,
        noticeVersion: true,
      },
    });
    if (!ec) throw new NotFoundException('End-customer not found');
    return {
      ...ec,
      noticeRequired: !isNoticeAccepted(ec),
    };
  }

  /**
   * Refuse account features (signed-in checkout, loyalty) until the customer
   * accepted the current notice and declared they are 18 or older.
   */
  async assertNoticeAccepted(endCustomerId: string): Promise<void> {
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { ageConfirmedAt: true, noticeVersion: true },
    });
    if (!ec) throw new NotFoundException('End-customer not found');
    if (!isNoticeAccepted(ec)) {
      throw new ForbiddenException({
        code: 'AGE_CONFIRMATION_REQUIRED',
        message:
          'Read the privacy notice and confirm you are 18 or older to use your account.',
      });
    }
  }

  /**
   * Record the notice acceptance and the age declaration. A stale version is
   * refused (accepting old text isn't accepting this one); `adult: false` is
   * handled by the controller, which erases the account.
   */
  async acceptNotice(
    endCustomerId: string,
    noticeVersion: string,
  ): Promise<{ ageConfirmedAt: string; noticeVersion: string }> {
    if (noticeVersion !== END_CUSTOMER_NOTICE_VERSION) {
      throw new ConflictException({
        code: 'NOTICE_VERSION_STALE',
        message:
          'The privacy notice changed since it was shown. Read it again before accepting.',
      });
    }
    const ageConfirmedAt = new Date();
    await this.prisma.endCustomer.update({
      where: { id: endCustomerId },
      data: { ageConfirmedAt, noticeVersion },
      select: { id: true },
    });
    this.logger.log(
      { event: 'customer.notice_accepted', endCustomerId, noticeVersion },
      'End customer accepted the notice',
    );
    return { ageConfirmedAt: ageConfirmedAt.toISOString(), noticeVersion };
  }

  /** Whether the holder declared 18+ at some point (any notice version). */
  async hasDeclaredAdult(endCustomerId: string): Promise<boolean> {
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { ageConfirmedAt: true },
    });
    return ec?.ageConfirmedAt != null;
  }

  /**
   * Record an under-18 refusal (DPDP s.9) in the platform audit log: the
   * end-customer id and what happened, nothing else.
   */
  async recordUnderAgeRefusal(
    endCustomerId: string,
    outcome: 'erased' | 'scheduled',
  ): Promise<void> {
    await writePlatformAudit(this.prisma, {
      actorUserId: null,
      action: 'end_customer.under_age_refused',
      targetType: 'end_customer',
      targetId: endCustomerId,
      after: { outcome },
    });
  }

  /**
   * The guest's own loyalty accounts (CX13, consumer-pages-plan v2 §9), one
   * per business, largest balance first: points and their value, tier and
   * progress, the last ten moves and how to earn and use points. Scoped by
   * the guest's own per-business `Customer` rows (`end_customer_id`), so
   * another guest's accounts can never appear; each business is then read
   * with that row's `(business_id, customer_id)` pair. A business with the
   * `loyalty` feature off, or one a guest can no longer open, drops out.
   *
   * `slug` keeps one business (the points line on its guest pages).
   */
  async getLoyalty(endCustomerId: string, opts: { slug?: string } = {}) {
    const customers = await this.prisma.customer.findMany({
      where: {
        endCustomerId,
        loyaltyAccount: { isNot: null },
        business: {
          status: { notIn: HIDDEN_BUSINESS_STATUSES },
          ...(opts.slug ? { slug: opts.slug } : {}),
        },
      },
      select: {
        id: true,
        businessId: true,
        business: {
          select: { name: true, slug: true, logo: true, currency: true },
        },
        loyaltyAccount: { select: { points: true } },
      },
      take: MAX_LOYALTY_ACCOUNTS,
    });

    // A guest can hold two rows at one business (a verified phone and an
    // older typed one), each with its own account; points don't pool, so
    // the one with more points is shown.
    const pick = new Map<string, (typeof customers)[number]>();
    for (const c of customers) {
      const seen = pick.get(c.businessId);
      if (
        !seen ||
        (c.loyaltyAccount?.points ?? 0) > (seen.loyaltyAccount?.points ?? 0)
      ) {
        pick.set(c.businessId, c);
      }
    }

    // A few reads per business: bounded, so one guest can't take the pool.
    const run = limitConcurrency(dbFanoutLimit());
    const views = await Promise.all(
      [...pick.values()].map(async (c) => {
        const view = await run(() =>
          this.loyalty.getGuestView(c.businessId, c.id),
        );
        if (!view) return null;
        return {
          businessId: c.businessId,
          name: c.business.name,
          slug: c.business.slug,
          logo: c.business.logo ?? null,
          currency: c.business.currency,
          ...view,
          // Kept for older clients (CX3 rows).
          restaurantName: c.business.name,
          restaurantSlug: c.business.slug,
          tierName: view.tier?.name ?? null,
        };
      }),
    );
    return views
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  }

  /**
   * QA-6 P1-3: businesses where this account placed orders but collects no
   * points: the programme is live there, and the account has no guest record
   * of its own with a points account (it ordered with sign-in at checkout
   * off and no verified phone, so the typed number never claimed a record).
   * The rewards view lists them with "verify your phone to collect points".
   * Nothing here reads or moves points.
   */
  async getLoyaltyNotCollecting(
    endCustomerId: string,
    opts: { slug?: string } = {},
  ): Promise<
    Array<{
      businessId: string;
      name: string;
      slug: string;
      logo: string | null;
    }>
  > {
    const placed = await this.prisma.order.groupBy({
      by: ['businessId'],
      where: {
        endCustomerId,
        deletedAt: null,
        business: {
          status: { notIn: HIDDEN_BUSINESS_STATUSES },
          ...(opts.slug ? { slug: opts.slug } : {}),
        },
      },
      _max: { createdAt: true },
      orderBy: { _max: { createdAt: 'desc' } },
      take: MAX_LOYALTY_ACCOUNTS,
    });
    if (placed.length === 0) return [];
    const ids = placed.map((p) => p.businessId);
    const collecting = new Set(
      (
        await this.prisma.customer.findMany({
          where: {
            endCustomerId,
            businessId: { in: ids },
            loyaltyAccount: { isNot: null },
          },
          select: { businessId: true },
        })
      ).map((c) => c.businessId),
    );
    const candidates = ids.filter((id) => !collecting.has(id));
    if (candidates.length === 0) return [];
    const businesses = await this.prisma.business.findMany({
      where: { id: { in: candidates } },
      select: { id: true, name: true, slug: true, logo: true },
    });
    const byId = new Map(businesses.map((b) => [b.id, b]));
    const run = limitConcurrency(dbFanoutLimit());
    const live = await Promise.all(
      candidates.map((id) =>
        run(async () => {
          const program = await this.loyalty.getProgram(id);
          return program.featureOn && program.active ? id : null;
        }),
      ),
    );
    return live.flatMap((id) => {
      const b = id ? byId.get(id) : undefined;
      return b
        ? [
            {
              businessId: b.id,
              name: b.name,
              slug: b.slug,
              logo: b.logo ?? null,
            },
          ]
        : [];
    });
  }

  /**
   * The businesses this account has ordered from (consumer-pages-plan v2
   * §12.2, CX3), newest first, for the customer hub. Scoped by the guest's
   * own per-business `Customer` rows (`end_customer_id`) and the orders the
   * account placed itself (QA-6 P1-3, `orders.end_customer_id`), so another
   * guest's businesses can never appear; a closed or suspended business
   * drops out. Three queries: the guest's rows, one grouped read over their
   * orders, the businesses.
   */
  async getPlaces(endCustomerId: string) {
    const customers = await this.prisma.customer.findMany({
      where: { endCustomerId },
      select: { id: true },
    });
    const mine: Prisma.OrderWhereInput[] = [{ endCustomerId }];
    if (customers.length) {
      mine.unshift({ customerId: { in: customers.map((c) => c.id) } });
    }

    // One place per business: a guest can hold two rows at one business (a
    // verified phone and an older typed one) plus account-placed orders, all
    // grouped by the business.
    const stats = await this.prisma.order.groupBy({
      by: ['businessId'],
      where: {
        OR: mine,
        deletedAt: null,
        business: { status: { notIn: HIDDEN_BUSINESS_STATUSES } },
      },
      _max: { createdAt: true },
      _count: { _all: true },
    });
    const withOrders = stats.filter(
      (s) => s._max.createdAt && s._count._all > 0,
    );
    if (withOrders.length === 0) return { places: [] };

    const businesses = await this.prisma.business.findMany({
      where: {
        id: { in: withOrders.map((s) => s.businessId) },
        status: { notIn: HIDDEN_BUSINESS_STATUSES },
      },
      select: { id: true, name: true, slug: true, logo: true },
    });
    const byId = new Map(businesses.map((r) => [r.id, r]));
    const places = withOrders.flatMap((s) => {
      const r = byId.get(s.businessId);
      if (!r) return [];
      return [
        {
          id: r.id,
          name: r.name,
          slug: r.slug,
          logo: r.logo ?? null,
          lastOrderAt: s._max.createdAt,
          orderCount: s._count._all,
        },
      ];
    });
    return {
      places: places
        .sort((a, b) => b.lastOrderAt.getTime() - a.lastOrderAt.getTime())
        .slice(0, MAX_PLACES),
    };
  }

  /**
   * The account's orders, newest first, across every business or one
   * (`slug`). `live` (CX3): only orders still moving that this account
   * placed itself and can follow (a tracking token, the last 24 hours), for
   * the hub and the live-order pill. Every read is scoped by the guest's own
   * `Customer` rows; a cursor from outside that scope ends the list.
   */
  async getOrders(
    endCustomerId: string,
    opts: {
      slug?: string;
      cursor?: string;
      limit?: number;
      live?: boolean;
      status?: AccountOrderStatusFilter;
    },
    now: Date = new Date(),
  ) {
    const asked = opts.limit;
    const limit = Math.min(
      asked !== undefined && Number.isFinite(asked) && asked >= 1
        ? Math.floor(asked)
        : DEFAULT_ORDER_LIMIT,
      MAX_ORDER_LIMIT,
    );

    // The guest's own per-business rows (orders made under their verified
    // phone, POS orders on a linked profile) plus every order this account
    // placed itself (QA-6 P1-3: `orders.end_customer_id`, set for any signed-in
    // checkout, e.g. a Google sign-in whose typed phone links no profile).
    const rows = await this.prisma.customer.findMany({
      where: {
        endCustomerId,
        ...(opts.slug ? { business: { slug: opts.slug } } : {}),
      },
      select: { id: true },
    });
    const customerIds = rows.map((c) => c.id);
    const mine: Prisma.OrderWhereInput[] = [{ endCustomerId }];
    if (customerIds.length) mine.unshift({ customerId: { in: customerIds } });

    const where: Prisma.OrderWhereInput = {
      OR: mine,
      ...(opts.slug ? { business: { slug: opts.slug } } : {}),
      // Staff removed it: the tracker treats it as not found, and so do we.
      deletedAt: null,
      ...(opts.live
        ? {
            status: { notIn: CLOSED_ORDER_STATUSES },
            createdAt: { gte: new Date(Date.now() - LIVE_ORDER_WINDOW_MS) },
            trackingToken: { not: null },
            // Only orders this account placed: the per-business row can be
            // shared through a typed phone, and the token is a credential.
            // A suspended or closing business can't be followed.
            endCustomerId,
            business: {
              status: { notIn: HIDDEN_BUSINESS_STATUSES },
              ...(opts.slug ? { slug: opts.slug } : {}),
            },
          }
        : statusWhere(opts.status)),
    };

    if (opts.cursor) {
      // The cursor must be one of this guest's own orders; anything else
      // (another guest's id, a stale one) is the end of the list.
      const anchor = await this.prisma.order.findFirst({
        where: { ...where, id: opts.cursor },
        select: { id: true },
      });
      if (!anchor) return { orders: [], nextCursor: null };
    }

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        orderNumber: true,
        dailyNumber: true,
        status: true,
        paymentStatus: true,
        orderChannel: true,
        orderType: true,
        currency: true,
        balanceDue: true,
        items: true,
        pricing: true,
        createdAt: true,
        estimatedCompletionTime: true,
        businessId: true,
        endCustomerId: true,
        customerInfo: true,
        trackingToken: true,
        business: {
          select: {
            id: true,
            slug: true,
            name: true,
            logo: true,
            status: true,
          },
        },
        // Tracker retention (whether an ended order's link still works).
        actualCompletionTime: true,
        timestamps: true,
        updatedAt: true,
      },
    });

    const hasMore = orders.length > limit;
    const page = hasMore ? orders.slice(0, limit) : orders;

    return {
      orders: page.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        dailyNumber: o.dailyNumber ?? null,
        status: o.status,
        paymentStatus: o.paymentStatus,
        orderChannel: o.orderChannel,
        orderType: o.orderType,
        currency: o.currency,
        balanceDue: Number(o.balanceDue ?? 0),
        items: o.items,
        pricing: o.pricing,
        // The order's tracker (its detail page and receipt, BE-DR-06, CX4):
        // only orders this account placed, while the link works, and never
        // at a business a guest can no longer open.
        trackingToken: HIDDEN_BUSINESS_STATUSES.includes(o.business.status)
          ? null
          : trackingTokenFor(o, endCustomerId, now),
        createdAt: o.createdAt,
        estimatedReadyAt: o.estimatedCompletionTime ?? null,
        businessId: o.businessId,
        business: {
          id: o.business.id,
          slug: o.business.slug,
          name: o.business.name,
          logo: o.business.logo,
        },
        // deprecated wire names until FND-3: installed guest apps read
        // `restaurant` (the key FND-1 left out)
        restaurantId: o.businessId,
        restaurant: {
          id: o.business.id,
          slug: o.business.slug,
          name: o.business.name,
          logo: o.business.logo,
        },
      })),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  async listSessions(endCustomerId: string, currentSessionId?: string) {
    const sessions = await this.prisma.endCustomerSession.findMany({
      where: { endCustomerId, expiresAt: { gt: new Date() } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        expiresAt: true,
        ipAddress: true,
        userAgent: true,
      },
    });
    return sessions.map((s) => ({ ...s, current: s.id === currentSessionId }));
  }

  async revokeSession(endCustomerId: string, sessionId: string) {
    const result = await this.prisma.endCustomerSession.deleteMany({
      where: { id: sessionId, endCustomerId },
    });
    if (result.count === 0) throw new NotFoundException('Session not found');
    return { revoked: true };
  }

  // ==================== Saved addresses ====================

  async listAddresses(endCustomerId: string) {
    const addresses = await this.prisma.endCustomerAddress.findMany({
      where: { endCustomerId },
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      select: ADDRESS_SELECT,
    });
    return { addresses };
  }

  async createAddress(endCustomerId: string, dto: AddressInput) {
    // First address is default automatically; explicit isDefault clears others.
    const count = await this.prisma.endCustomerAddress.count({
      where: { endCustomerId },
    });
    const makeDefault = dto.isDefault === true || count === 0;

    const address = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.endCustomerAddress.updateMany({
          where: { endCustomerId, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.endCustomerAddress.create({
        data: { ...dto, isDefault: makeDefault, endCustomerId },
        select: ADDRESS_SELECT,
      });
    });
    return { address };
  }

  async updateAddress(
    endCustomerId: string,
    addressId: string,
    dto: Partial<AddressInput>,
  ) {
    await this.assertOwnedAddress(endCustomerId, addressId);

    const address = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.endCustomerAddress.updateMany({
          where: { endCustomerId, isDefault: true, id: { not: addressId } },
          data: { isDefault: false },
        });
      }
      return tx.endCustomerAddress.update({
        where: { id: addressId },
        data: dto,
        select: ADDRESS_SELECT,
      });
    });
    return { address };
  }

  async setDefaultAddress(endCustomerId: string, addressId: string) {
    await this.assertOwnedAddress(endCustomerId, addressId);
    await this.prisma.$transaction([
      this.prisma.endCustomerAddress.updateMany({
        where: { endCustomerId, isDefault: true, id: { not: addressId } },
        data: { isDefault: false },
      }),
      this.prisma.endCustomerAddress.update({
        where: { id: addressId },
        data: { isDefault: true },
      }),
    ]);
    return { updated: true };
  }

  async deleteAddress(endCustomerId: string, addressId: string) {
    const existing = await this.assertOwnedAddress(endCustomerId, addressId);
    await this.prisma.endCustomerAddress.delete({ where: { id: addressId } });

    // If the removed address was the default, promote the newest remaining one.
    if (existing.isDefault) {
      const next = await this.prisma.endCustomerAddress.findFirst({
        where: { endCustomerId },
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });
      if (next) {
        await this.prisma.endCustomerAddress.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }
    return { deleted: true };
  }

  private async assertOwnedAddress(endCustomerId: string, addressId: string) {
    const address = await this.prisma.endCustomerAddress.findFirst({
      where: { id: addressId, endCustomerId },
      select: { id: true, isDefault: true },
    });
    if (!address) throw new NotFoundException('Address not found');
    return address;
  }

  // ==================== Reorder ====================

  /**
   * Reconcile a past order's items against the restaurant's current menu so the
   * client can rehydrate its cart (ONL-FR-55). Uses live prices and
   * availability. Each line keeps its options (size, spice, add-ons and group
   * options by id, plus removals, preparation and the note), re-resolved at
   * today's prices; a line whose options no longer resolve comes back without
   * them and `optionsChanged: true`, so the customer re-customises it. Items
   * that no longer exist or are unavailable are listed in `unavailable`.
   */
  async reorder(endCustomerId: string, orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        items: true,
        customerId: true,
        businessId: true,
        endCustomerId: true,
        business: { select: { slug: true, name: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    // Authz: this account placed it (QA-6 P1-3), or the order's customer
    // profile belongs to this end customer.
    const own =
      order.endCustomerId === endCustomerId ||
      (!!order.customerId &&
        !!(await this.prisma.customer.findFirst({
          where: {
            id: order.customerId,
            businessId: order.businessId,
            endCustomerId,
          },
          select: { id: true },
        })));
    if (!own) throw new NotFoundException('Order not found');
    const customer = { business: order.business };

    const orderItems = (
      Array.isArray(order.items) ? order.items : []
    ) as OrderItemJson[];

    // CAT-5: the order's items (and the groups they use) from the catalog
    // rows, one statement.
    const menuJson = (await readPricingMenu(
      this.prisma,
      order.businessId,
      orderItems.flatMap((it) =>
        typeof it.menuItemId === 'string' ? [it.menuItemId] : [],
      ),
      0,
    )) as unknown as {
      items?: MenuJsonItem[];
      modifierGroups?: ModifierMenuGroup[];
    } | null;
    const menuMap = new Map<string, MenuJsonItem>();
    for (const mi of menuJson?.items ?? []) menuMap.set(mi.id, mi);

    const items: ReorderCartItem[] = [];
    const unavailable: ReorderUnavailable[] = [];

    for (const it of orderItems) {
      if (it.status === 'cancelled') continue;
      const mi = it.menuItemId ? menuMap.get(it.menuItemId) : undefined;
      // CAT-9: guest pages can't pick a variant yet; an item sold by variant
      // is not offered again (checkout would refuse it: variant_required).
      if (!mi || mi.isAvailable === false || wireItemHasVariants(mi)) {
        unavailable.push({
          name: it.name || mi?.name || 'Item',
          // Gone from the menu, or on it but not on sale now (86'd).
          reason: mi ? 'unavailable' : 'removed',
        });
        continue;
      }
      const quantity = Math.max(1, Math.min(50, Math.floor(it.quantity || 1)));
      const line = reorderLine(mi, menuJson?.modifierGroups, it.modifiers);
      // CX4 reorder diff: what one unit cost on the past order (its stored
      // line total over its quantity, options included), beside today's.
      // Server figures only; the cart is still priced by the quote.
      const pastQty = Number(it.quantity);
      const pastTotal = Number(it.totalPrice);
      const previousUnitPrice =
        pastQty > 0 && Number.isFinite(pastTotal) && it.totalPrice != null
          ? roundMoney(pastTotal / pastQty)
          : undefined;
      // Only comparable when the same options came back.
      const priceChanged =
        previousUnitPrice !== undefined &&
        !line.optionsChanged &&
        Math.abs(previousUnitPrice - line.unitPrice) >= 0.005;
      items.push({
        menuItemId: mi.id,
        name: mi.name,
        image: mi.image ?? undefined,
        quantity,
        basePrice: mi.price,
        unitPrice: line.unitPrice,
        ...(previousUnitPrice !== undefined && { previousUnitPrice }),
        ...(priceChanged && { priceChanged: true }),
        ...(line.modifiers && { modifiers: line.modifiers }),
        ...(line.optionsChanged && { optionsChanged: true }),
      });
    }

    return {
      slug: customer.business.slug,
      restaurantName: customer.business.name,
      items,
      unavailable,
    };
  }
}

/**
 * A past line's options re-resolved against today's menu, by id only (so a
 * price change is picked up, not refused). A line whose options no longer
 * resolve (an option deleted or 86'd, a group rule changed) loses them.
 */
function reorderLine(
  menuItem: MenuJsonItem,
  groups: ModifierMenuGroup[] | undefined,
  stored: StoredModifiers | undefined,
): {
  unitPrice: number;
  modifiers?: ReorderModifiers;
  optionsChanged?: boolean;
} {
  const base = Number(menuItem.price);
  if (!stored) return { unitPrice: base };
  const idOnly = (o?: { id?: string; name?: string }) =>
    o?.id ? { id: o.id, name: o.name } : undefined;
  const submitted = {
    ...(stored.size?.id && { size: idOnly(stored.size) }),
    ...(stored.spiceLevel?.id && { spiceLevel: idOnly(stored.spiceLevel) }),
    ...(stored.addOns?.length && {
      addOns: stored.addOns.filter((a) => a?.id).map((a) => idOnly(a)!),
    }),
  };
  const extras = {
    ...(stored.removals?.length && { removals: stored.removals }),
    ...(stored.preparation?.length && { preparation: stored.preparation }),
    ...(stored.specialInstructions && {
      specialInstructions: stored.specialInstructions,
    }),
  };
  try {
    const resolved = resolveLineModifiers(
      menuItem as Parameters<typeof resolveLineModifiers>[0],
      groups,
      submitted as Parameters<typeof resolveLineModifiers>[2],
    );
    const modifiers = { ...(resolved.modifiers ?? {}), ...extras };
    return {
      unitPrice: roundMoney(base + resolved.unitPrice),
      ...(Object.keys(modifiers).length > 0 && {
        modifiers: modifiers as ReorderModifiers,
      }),
    };
  } catch {
    return {
      unitPrice: base,
      ...(Object.keys(extras).length > 0 && {
        modifiers: extras as ReorderModifiers,
      }),
      optionsChanged: true,
    };
  }
}

type ReorderOption = { id: string; name: string; price: number };
type ReorderModifiers = {
  size?: ReorderOption;
  spiceLevel?: ReorderOption;
  addOns?: ReorderOption[];
  removals?: string[];
  preparation?: string[];
  specialInstructions?: string;
};
type StoredModifiers = {
  size?: { id?: string; name?: string };
  spiceLevel?: { id?: string; name?: string };
  addOns?: Array<{ id?: string; name?: string }>;
  removals?: string[];
  preparation?: string[];
  specialInstructions?: string;
};

const ADDRESS_SELECT = {
  id: true,
  label: true,
  contactName: true,
  contactPhone: true,
  line1: true,
  line2: true,
  landmark: true,
  city: true,
  state: true,
  pincode: true,
  latitude: true,
  longitude: true,
  isDefault: true,
  createdAt: true,
  updatedAt: true,
} as const;

type AddressInput = {
  label?: string;
  contactName?: string;
  contactPhone?: string;
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state?: string;
  pincode: string;
  latitude?: number;
  longitude?: number;
  isDefault?: boolean;
};

type MenuJsonItem = {
  id: string;
  name: string;
  price: number;
  image?: string | null;
  isAvailable?: boolean;
  modifiers?: unknown;
  modifierGroupIds?: string[];
};

type OrderItemJson = {
  menuItemId?: string;
  name?: string;
  quantity?: number;
  totalPrice?: number | string;
  status?: string;
  modifiers?: StoredModifiers;
};

type ReorderCartItem = {
  menuItemId: string;
  name: string;
  image?: string;
  quantity: number;
  basePrice: number;
  /** Display only: base plus today's option prices. */
  unitPrice: number;
  /** Display only (CX4 diff): one unit on the past order, options included. */
  previousUnitPrice?: number;
  /** Today's unit price differs from the past one (same options). */
  priceChanged?: boolean;
  modifiers?: ReorderModifiers;
  /** The past options no longer resolve; the customer re-customises. */
  optionsChanged?: boolean;
};

type ReorderUnavailable = {
  name: string;
  /** `removed`: no longer on the menu; `unavailable`: on it, not on sale now. */
  reason: 'removed' | 'unavailable';
};
