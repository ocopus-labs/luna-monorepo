import {
  TERMINAL_ORDER_STATUSES,
  orderTrackingExpired,
  stampDate,
  type TrackingRetentionOrder,
} from 'src/lib/common/utils/order-tracking-retention.util';
import {
  publicOutletPin,
  publicStorefront,
  trackerStorefront,
} from 'src/lib/storefront';
import { validateRegistrationNumber } from 'src/modules/tax/utils/tax-validators';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitOrderAwaitingApproval } from 'src/lib/events/push.events';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  businessFeatureGranted,
  businessInFeatureGrace,
  consumeOrderQuota,
  loadGuestFeatureState,
  storefrontPlanOf,
  type GuestFeatureState,
} from 'src/lib/billing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  GoneException,
  Optional,
} from '@nestjs/common';
// The file, not the barrel: the barrel loads controllers Jest can't parse.
import { OrderService } from 'src/modules/order/order.service';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { QrService } from 'src/modules/qr/qr.service';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { DodoService } from 'src/modules/subscription/dodo/dodo.service';
import { TaxService } from 'src/modules/tax/tax.service';
import {
  priceOrder,
  toPricingLines,
} from 'src/modules/tax/utils/order-pricing';
import type { Prisma } from '@prisma/client';
import { assertTableQrToken } from 'src/lib/tables';
import { v4 as uuidv4 } from 'uuid';
import type { OrderingSettings } from './interfaces';
import {
  DEFAULT_ORDERING_SETTINGS,
  withoutLegacyOrderingKeys,
} from './interfaces';
import type {
  CustomerPlaceOrderDto,
  CustomerQuoteDto,
  UpdateOrderingSettingsDto,
} from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderAuditEntry,
} from 'src/modules/order/interfaces';
import {
  assertBusinessPubliclyUsable,
  assertSameRequest,
  generateOrderNumber,
  generatePaymentNumber,
  idempotencyKeyReused,
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common';
import {
  findOrCreateCustomerByPhone,
  openContact,
  sealContact,
} from 'src/lib/crypto';
import {
  closedSelfReportIdempotencyKey,
  gatewayPaymentInFlight,
  markPaymentStarted,
  selfReportIdempotencyKey,
} from 'src/lib/payments';
import { resolveAttachedModifierGroups } from 'src/lib/common/utils/item-modifier-groups.util';
import { publicTranslations } from 'src/lib/menu/menu-name-translations';
import { isGuestFacingUrl } from 'src/lib/common/utils/frontend-url.util';
import { publicTimeZone } from 'src/lib/common/utils/public-time-zone.util';
import { storeTimeZone } from 'src/lib/common/utils/store-hours.util';
import { currentSessionScope } from 'src/lib/tables/table-release.util';
import {
  ACCEPTED_OPEN_ORDER_STATUSES,
  deliveryEta,
  isTerminalDeliveryStatus,
  menuNameTranslations,
  resolveStorefrontSettings,
  orderCallNumber,
  resolveBusinessPalette,
  resolveDisplaySettings,
  reviewEligibility,
  isPayAtDoorMethod,
  SELF_REPORT_PAYMENT_METHODS,
  settingsVersionOf,
} from '@ocopus/domain';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import {
  guestRiderPosition,
  trackingExpiresAt,
} from 'src/modules/delivery/delivery-tracking-rules';
import {
  applyCartTax,
  cartServiceCharge,
  assertCartStock,
  publicOrderItems,
  publicOrderPricing,
  loadCustomerMenu,
  publicStockOf,
  withPublicStock,
  quoteLines,
  resolveCartItems,
} from './customer-cart-pricing';
import {
  onlineOrderingConfigOf,
  selfOrderDisabled,
} from './online-order-rules';
import { buildOrderReceipt } from 'src/modules/order/order-receipt';
import { unpaidOrderExpiresAt } from './online-order-expiry.service';
import {
  PhoneBurstLimiter,
  getQrCounterStore,
  qrAbuseHash,
  qrPhoneHash,
  resolveQrDevice,
  type QrDevice,
} from 'src/lib/qr-abuse';
import {
  assertNotBlockedOrPaused,
  assertQrLimits,
  assertQrOrderPayable,
  assertTablePin,
  computeQrRiskFlags,
  countQrOrder,
  isTableSeated,
  pinStillRequired,
  tableHasAcceptedParty,
  tableNotSeated,
} from './qr-order-guard';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';

/** A device id for a request that brought none (tests, internal calls). */
const mintDevice = (): QrDevice => resolveQrDevice(undefined, undefined);

/**
 * The QR table check on `GET /public/order/:slug?table=&t=` (BE-OO-18, -25,
 * -26, -29). `seated`/`pinRequired`/`paused` are only ever true for a valid
 * QR (`status: 'ok'`), so an invalid one reveals nothing.
 */
export interface PublicTableState {
  tableNumber: string;
  status: 'ok' | 'invalid';
  /**
   * QR place is allowed without staff seating the table first (BE-OO-25):
   * the gate is off, or the table has an open session.
   */
  seated: boolean;
  /** This device must enter the table PIN before placing (BE-OO-26). */
  pinRequired: boolean;
  /** QR ordering is paused on this table until staff resume it (BE-OO-29). */
  paused: boolean;
}

/**
 * Methods a customer may self-report: UPI and bank transfer only (Q5). Cash is
 * paid at the counter and recorded by staff; cards and wallets always go
 * through a gateway. "bank_transfer" is stored as the order payment method
 * `net_banking`, which is what POS calls it.
 */
const SELF_REPORT_METHODS: readonly string[] = SELF_REPORT_PAYMENT_METHODS;
const SELF_REPORT_ALIASES: Readonly<Record<string, string>> = {
  bank_transfer: 'net_banking',
};

// Tracker retention lives in src/lib (CX4: the account list uses it too).
export {
  ORDER_TRACKING_TTL_DAYS,
  orderTrackingEndedAt,
  orderTrackingExpired,
  type TrackingRetentionOrder,
} from 'src/lib/common/utils/order-tracking-retention.util';

/**
 * Self-order needs the business toggle and the `qr-ordering` feature (CUS-34).
 * Pricing v3 §3.2: "has the feature" is the plan check too (`featureGranted`
 * over the cached access state, grants included; `qr-ordering` is STARTER),
 * so a downgrade takes effect without waiting for the expiry trim. During
 * the read-only grace window a business that still has it switched on keeps
 * its reads (`allowDuringGrace`: table info, menu, quote); placing an order
 * is a write and is refused.
 */
export function assertSelfOrderAvailable(
  ordering: OrderingSettings,
  access: GuestFeatureState,
  opts: { allowDuringGrace?: boolean; now?: Date } = {},
): void {
  if (!ordering.selfOrderEnabled) throw selfOrderDisabled();
  if (businessFeatureGranted(access, 'qr-ordering')) return;
  if (
    opts.allowDuringGrace &&
    (access.enabledFeatures ?? []).includes('qr-ordering') &&
    businessInFeatureGrace(access, opts.now)
  ) {
    return;
  }
  throw selfOrderDisabled();
}

@Injectable()
export class CustomerOrderService {
  private readonly logger = new Logger(CustomerOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly qrService: QrService,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly dodoService: DodoService,
    private readonly taxService: TaxService,
    @Optional() private readonly orderService?: OrderService,
    @Optional() private readonly stockGate?: StockAvailabilityService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /**
   * The business's cached access state (tier, grants, toggles, grace) for
   * the guest plan gates (pricing v3 §3.2, §3.5).
   */
  protected featureAccess(restaurantId: string): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, restaurantId);
  }

  async getOrderingSettings(
    businessId: string,
  ): Promise<OrderingSettings & { version: number }> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...DEFAULT_ORDERING_SETTINGS,
      // BE-QR-02: a stored prepay key is inert and never echoed back.
      ...withoutLegacyOrderingKeys(
        settings?.ordering as Partial<OrderingSettings>,
      ),
      version: settingsVersionOf(settings, 'qrOrdering'),
    };
  }

  async updateOrderingSettings(
    businessId: string,
    input: UpdateOrderingSettingsDto,
    userId: string,
  ): Promise<OrderingSettings & { version: number }> {
    // The whitelist pipe already strips the removed prepay keys (BE-QR-02);
    // dropping them here too covers a caller that skips the pipe.
    const { expectedVersion, ...sent } = input;
    const dto = withoutLegacyOrderingKeys(sent);
    // Read-modify-write under the business row lock (business-settings.util):
    // the online-ordering screen writes the same `ordering` key.
    return this.prisma
      .$transaction(async (tx) => {
        const existingSettings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(existingSettings, 'qrOrdering', expectedVersion);
        // Only what is stored plus what was sent is written: persisting the
        // defaults would pin them, so a later default change (BE-OO-25's
        // `qrRequireSeated`, now off) would never reach this business.
        // A save also drops any stored legacy prepay key (inert since BE-QR-02).
        const storedOrdering = {
          ...withoutLegacyOrderingKeys(
            existingSettings?.ordering as Partial<OrderingSettings>,
          ),
          ...dto,
        };
        const newOrdering: OrderingSettings = {
          ...DEFAULT_ORDERING_SETTINGS,
          ...storedOrdering,
        };

        const nextSettings = bumpSettingsVersions(
          { ...existingSettings, ordering: storedOrdering },
          ['qrOrdering'],
        );
        await tx.restaurant.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'ordering.settings_updated',
            resource: 'ordering',
            details: { changes: dto } as object,
          },
        });
        return {
          ...newOrdering,
          version: settingsVersionOf(nextSettings, 'qrOrdering'),
        };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.events,
          businessId,
          { versions: { qrOrdering: saved.version } },
          ['qrOrdering'],
        );
        return saved;
      });
  }

  /**
   * `table` / `tableToken` (the QR URL's path segment and `t`) are optional:
   * when given, the response says whether that table can take an order now
   * (BE-OO-18), so a stale or rotated QR is caught before the diner builds a
   * cart rather than at place.
   */
  async getPublicBusinessInfo(
    slug: string,
    tableNumber?: string,
    tableToken?: string,
    device?: QrDevice,
    now: Date = new Date(),
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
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
        enabledFeatures: true,
        // The guest page slice (GC1): announcement window on the outlet's
        // clock, and the business's own address/contact where shown.
        timezone: true,
        address: true,
        contact: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    const access = await this.featureAccess(restaurant.id);
    assertSelfOrderAvailable(ordering, access, { allowDuringGrace: true });

    // The column is the source of truth (orders are created in it).
    const currency =
      restaurant.currency || (settings?.currency as string) || 'INR';
    // UPI prepay needs a configured VPA; only the flag is public.
    const upi = await this.qrService
      .getUpiSettings(restaurant.id)
      .catch(() => null);

    let table: PublicTableState | undefined;
    if (tableNumber) {
      const row = await this.prisma.table.findUnique({
        where: {
          restaurantId_tableNumber: {
            restaurantId: restaurant.id,
            tableNumber,
          },
        },
        select: { id: true, qrToken: true, status: true, qrPausedAt: true },
      });
      // One "invalid" for a missing table and a stale token, so the check
      // doesn't tell an anonymous caller which table numbers exist.
      let status: 'ok' | 'invalid' = row ? 'ok' : 'invalid';
      if (row) {
        try {
          assertTableQrToken(row.qrToken, tableToken);
        } catch {
          status = 'invalid';
        }
      }
      table = {
        tableNumber,
        status,
        seated: false,
        pinRequired: false,
        paused: false,
      };
      // BE-OO-25/26/29, only for a valid QR: so the page can say "ask staff
      // to seat you" or ask for the PIN before the diner builds a cart.
      if (row && status === 'ok') {
        // `seated` answers "can this table order without staff seating it
        // first": always yes with the gate off (BE-OO-25 default), so older
        // pages that read it don't block a diner.
        const seated =
          !ordering.qrRequireSeated ||
          (await isTableSeated(this.prisma, restaurant.id, row));
        const deviceHash = qrAbuseHash('device', (device ?? mintDevice()).id);
        table = {
          tableNumber,
          status,
          seated,
          pinRequired:
            ordering.qrTablePin &&
            (await pinStillRequired(
              this.prisma,
              restaurant.id,
              row.id,
              deviceHash,
            )),
          paused: !!row.qrPausedAt,
        };
      }
    }

    // Guest page look and links (GC1), from the row above: no extra query.
    const storefront = publicStorefront(
      restaurant,
      'table',
      storefrontPlanOf(access),
      now,
    );
    // The info sheet's hours (GC2), only once the owner has set up Guest
    // pages with hours shown: an untouched business's payload is unchanged.
    const hours = settings?.businessHours;
    const businessHours =
      storefront.configured &&
      storefront.showHours &&
      hours &&
      typeof hours === 'object' &&
      Object.keys(hours).length > 0
        ? (hours as Record<string, unknown>)
        : undefined;

    return {
      ...(table && { table }),
      business: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        type: restaurant.type,
        logo: restaurant.logo,
        description: restaurant.description,
        currency,
        palette: resolveBusinessPalette(settings?.palette),
        paymentMethods: {
          dodo: this.dodoService.isOrderPaymentConfigured(),
          upi: !!(upi?.enabled && upi.vpa),
        },
      },
      storefront,
      // Same zone the online config sends, so "today" matches its open state.
      ...(businessHours && {
        businessHours,
        timezone: storeTimeZone(restaurant.timezone),
      }),
    };
  }

  async getPublicMenu(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true, enabledFeatures: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    assertSelfOrderAvailable(
      ordering,
      await this.featureAccess(restaurant.id),
      {
        allowDuringGrace: true,
      },
    );

    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'asc' },
      select: { categories: true },
    });

    if (!menuData) {
      return { categories: [] };
    }

    const stock = await publicStockOf(this.stockGate, restaurant, 'qr');

    // menuData.categories is { categories: MenuCategory[], items: MenuItem[] }
    // Items are flat with categoryId, NOT nested inside categories
    const data = menuData.categories as unknown as {
      categories: any[];
      items: any[];
      modifierGroups?: any[];
    };
    const cats = data?.categories || [];
    const items = (data?.items || [])
      // Sold-out items stay, flagged (BE-OO-17); place still refuses them.
      // Same public shape as the online menu: what a diner needs, not the
      // raw catalog row. Attached library groups, in the item's order (BE-43).
      .map((item: any) => ({
        id: item.id,
        categoryId: item.categoryId,
        name: item.name,
        description: item.description,
        // i18n PR 4: the dish in Hindi / Marathi (guest's language).
        ...publicTranslations(item.translations),
        price: item.price,
        image: item.image,
        // The catalog writes `isVegetarian`; older menus carry `isVeg`.
        isVeg: item.isVegetarian ?? item.isVeg ?? null,
        modifiers: item.modifiers || null,
        modifierGroups: resolveAttachedModifierGroups(
          item,
          data?.modifierGroups,
        ),
        tags: item.tags || [],
        isAvailable: item.isAvailable !== false,
      }))
      // Stock-based sold-out (auto-86), when inventory drives QR.
      .map((item: any) => withPublicStock(item, stock));

    const categories = cats
      .filter((cat: any) => cat.isActive !== false)
      .map((cat: any) => ({
        id: cat.id,
        name: cat.name,
        description: cat.description,
        ...publicTranslations(cat.translations),
        image: cat.image,
        items: items
          .filter((item: any) => item.categoryId === cat.id)
          .sort(
            (a: any, b: any) => Number(b.isAvailable) - Number(a.isAvailable),
          ),
      }))
      .filter((cat: any) => cat.items.length > 0);

    return { categories };
  }

  /**
   * Per-phone burst cap: 3 orders per phone per 10 minutes at this business,
   * on the canonical number; only placed orders count. A refusal is 429
   * `QR_PHONE_LIMIT` (QA P2-11), never a bare 400.
   */
  private readonly phoneBurst = new PhoneBurstLimiter('qr');

  /**
   * The QR cart priced exactly as `placeCustomerOrder` will price it (BE-02):
   * menu prices, resolved options, per-line tax. Writes nothing. A line
   * violation is a 400 `ORDER_ITEM_INVALID` with `details.lineIndex`.
   */
  async quoteCustomerOrder(slug: string, dto: CustomerQuoteDto) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        settings: true,
        currency: true,
        enabledFeatures: true,
      },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };
    assertSelfOrderAvailable(
      ordering,
      await this.featureAccess(restaurant.id),
      {
        allowDuringGrace: true,
      },
    );

    const menuJson = await loadCustomerMenu(this.prisma, restaurant.id);
    const { orderItems, menuItemMap } = resolveCartItems(
      menuJson,
      dto.items,
      this.logger,
    );
    // Out by stock: QR blocks it (409 ITEM_OUT_OF_STOCK, D5).
    await assertCartStock(
      this.stockGate,
      restaurant.id,
      'qr',
      orderItems,
      menuItemMap,
    );
    const taxContext = await applyCartTax(
      { taxService: this.taxService, logger: this.logger },
      restaurant,
      orderItems,
      menuItemMap,
    );
    // QA P0-4: a QR table order is dine-in, so it takes the business's
    // service charge exactly as a POS dine-in order does.
    const pricing: OrderPricing = priceOrder({
      lines: toPricingLines(orderItems),
      ...cartServiceCharge(restaurant.settings, 'dine_in'),
      tax: taxContext,
    });
    return {
      currency: restaurant.currency || 'INR',
      lines: quoteLines(orderItems),
      pricing,
    };
  }

  /**
   * `device` is the caller's QR device (`qr_did` cookie, else `x-device-id`;
   * minted when neither came). Only its HMAC is stored (BE-OO-27).
   */
  async placeCustomerOrder(
    slug: string,
    dto: CustomerPlaceOrderDto,
    device: QrDevice = mintDevice(),
  ) {
    // The phone's burst slot is held from the check; a place that fails gives
    // it back (QA P2-11).
    const phoneHold: { release?: () => void } = {};
    try {
      return await this.doPlaceCustomerOrder(slug, dto, device, phoneHold);
    } catch (err) {
      phoneHold.release?.();
      throw err;
    }
  }

  private async doPlaceCustomerOrder(
    slug: string,
    dto: CustomerPlaceOrderDto,
    device: QrDevice,
    phoneHold: { release?: () => void },
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        name: true,
        settings: true,
        currency: true,
        enabledFeatures: true,
        address: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    // The owner's toggle first; the plan check comes after the replay below.
    if (!ordering.selfOrderEnabled) throw selfOrderDisabled();

    // Idempotent retry (BE-01), before the per-phone cooldown that the first
    // attempt armed.
    const idempotencyKey = dto.idempotencyKey;
    // The cart, not the hints: a retry may re-read the location or carry the
    // PIN, and neither should reach the stored fingerprint (PII review).
    const fingerprinted: Record<string, unknown> = { ...dto };
    delete fingerprinted.location;
    delete fingerprinted.tablePin;
    // The UI language isn't the order: a retry after a switch replays.
    delete fingerprinted.locale;
    const fingerprint = idempotencyKey
      ? requestFingerprint(fingerprinted)
      : null;
    if (idempotencyKey) {
      const replay = await this.findQrOrderReplay(
        restaurant.id,
        idempotencyKey,
        fingerprint!,
      );
      if (replay) return replay;
    }

    // A new order is a write: refused once the plan no longer grants
    // `qr-ordering`, grace included (pricing v3 §3.2). After the replay, so
    // a retry of an order already placed still returns it (as checkout).
    assertSelfOrderAvailable(ordering, await this.featureAccess(restaurant.id));

    // Per-phone spam protection
    phoneHold.release = this.phoneBurst.reserve(
      restaurant.id,
      dto.customerPhone,
    );

    // Validate table exists
    const table = await this.prisma.table.findUnique({
      where: {
        restaurantId_tableNumber: {
          restaurantId: restaurant.id,
          tableNumber: dto.tableNumber,
        },
      },
    });

    if (!table) {
      throw new NotFoundException(`Table ${dto.tableNumber} not found`);
    }

    // A rotated (or stripped) QR code no longer opens the table (Q57).
    assertTableQrToken(table.qrToken, dto.tableToken);

    // ── QR anti-abuse (BE-OO-25..29): the QR itself is not a secret ──
    const qrStore = getQrCounterStore();
    const deviceHash = qrAbuseHash('device', device.id);
    const phoneHash = qrPhoneHash(dto.customerPhone);
    await assertNotBlockedOrPaused(this.prisma, {
      restaurantId: restaurant.id,
      table,
      deviceHash,
      phoneHash,
    });
    // BE-OO-25: with the gate on an unseated table is refused; with it off
    // (the default) the order goes through and staff see `tableNotSeated`.
    const seated = await isTableSeated(this.prisma, restaurant.id, table);
    if (ordering.qrRequireSeated && !seated) {
      throw tableNotSeated();
    }
    if (ordering.qrTablePin) {
      await assertTablePin(this.prisma, qrStore, {
        restaurantId: restaurant.id,
        tableId: table.id,
        deviceHash,
        tablePin: dto.tablePin,
      });
    }
    await assertQrLimits(this.prisma, qrStore, {
      restaurantId: restaurant.id,
      tableId: table.id,
      deviceHash,
      phoneHash,
    });
    // QA P2-10: staff already accepted this table's party, so a later
    // round goes straight to the kitchen (the caps above still applied).
    const acceptedParty =
      ordering.qrSkipApprovalAfterAccept &&
      (await tableHasAcceptedParty(this.prisma, restaurant.id, table));

    // ── Server-side price validation ──
    // The same resolution the QR quote runs: menu prices, never the client's.
    const menuJson = await loadCustomerMenu(this.prisma, restaurant.id);
    const { orderItems, menuItemMap } = resolveCartItems(
      menuJson,
      dto.items,
      this.logger,
    );
    // Out by stock: QR blocks it (409 ITEM_OUT_OF_STOCK, D5).
    await assertCartStock(
      this.stockGate,
      restaurant.id,
      'qr',
      orderItems,
      menuItemMap,
    );

    // Find or create the per-restaurant Customer by phone: E.164, the blind
    // index, and a P2002 re-read on a concurrent create (BE-CUS-12, -17).
    const customer = await findOrCreateCustomerByPhone(this.prisma, {
      restaurantId: restaurant.id,
      phone: dto.customerPhone,
      name: dto.customerName,
      createdBy: 'customer_self_order',
    });

    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();
    const trackingToken = uuidv4();

    // Per-line tax rate, then one pricing pass shared with the quote and POS.
    const taxContext = await applyCartTax(
      { taxService: this.taxService, logger: this.logger },
      restaurant,
      orderItems,
      menuItemMap,
    );
    // QA P0-4: a QR table order is dine-in, so it takes the business's
    // service charge exactly as a POS dine-in order does.
    const pricing: OrderPricing = priceOrder({
      lines: toPricingLines(orderItems),
      ...cartServiceCharge(restaurant.settings, 'dine_in'),
      tax: taxContext,
    });

    // BE-OO-28 hints for staff (never block). Table QR is pay-at-the-end:
    // nothing gates placing or accepting on payment (qr-ordering-simple-brief).
    const riskFlags = await computeQrRiskFlags(this.prisma, {
      restaurantId: restaurant.id,
      table,
      deviceHash,
      deviceMinted: device.minted,
      location: dto.location,
      businessAddress: restaurant.address,
      seated,
    });

    const timestamps: OrderTimestamps = { placedAt: now };
    const auditTrail: OrderAuditEntry[] = [
      {
        action: 'order.create',
        performedBy: 'customer',
        performedAt: now,
        details: {
          orderType: 'dine_in',
          orderSource: 'customer_qr',
          itemCount: orderItems.length,
          // The guest is the order's customer (customerId); their name is
          // not copied into the trail (compliance PR-1).
        },
      },
    ];

    let order: Prisma.OrderGetPayload<{ include: typeof ORDER_TABLE_INCLUDE }>;
    try {
      order = await this.prisma.$transaction(async (tx) => {
        const daily = await assignDailyNumber(tx, restaurant.id);
        const created = await tx.order.create({
          data: {
            orderNumber,
            dailyNumber: daily.dailyNumber,
            businessDay: daily.businessDay,
            restaurantId: restaurant.id,
            currency: restaurant.currency,
            idempotencyKey: idempotencyKey ?? null,
            idempotencyHash: fingerprint,
            customerId: customer.id,
            tableId: table.id,
            tableNumber: dto.tableNumber,
            staffId: null,
            staffName: null,
            orderSource: 'customer_qr',
            orderType: 'dine_in',
            // The indexed column the track routes look up; the JSON copy
            // stays for older readers.
            trackingToken,
            // Phone sealed at rest (compliance PR-2).
            customerInfo: sealContact(
              {
                name: dto.customerName,
                phone: dto.customerPhone,
                trackingToken,
                // i18n PR 4: the checkout language (not PII), for later
                // messages; absent from older clients.
                ...(dto.locale && { locale: dto.locale }),
              },
              { untrusted: true },
            ) as object,
            items: orderItems as unknown as object[],
            pricing: pricing as unknown as object,
            discountsApplied: [],
            paymentStatus: 'pending',
            balanceDue: pricing.total,
            status: 'pending_approval',
            priority: 'normal',
            timestamps: timestamps as unknown as object,
            auditTrail: auditTrail as unknown as object[],
            qrDeviceHash: deviceHash,
            riskFlags,
            // BE-QR-01: the column stays until a later drop; never true now.
            prepayRequired: false,
          },
          include: ORDER_TABLE_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            restaurantId: restaurant.id,
            userId: null,
            action: 'order.create',
            resource: 'order',
            resourceId: created.id,
            details: {
              orderNumber,
              orderSource: 'customer_qr',
              // An id, never the guest's name: audit rows outlive customer
              // erasure (compliance PR-1).
              customerId: customer.id,
              tableNumber: dto.tableNumber,
              total: pricing.total,
            } as object,
          },
        });

        // Count it against the plan, last in the transaction (BE-PA-08/20): the
        // limit is checked and the usage row incremented atomically, and a
        // rolled-back order un-counts itself.
        await consumeOrderQuota(tx, restaurant.id, { channel: 'online' });

        return created;
      });
    } catch (error) {
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.findQrOrderReplay(
          restaurant.id,
          idempotencyKey,
          fingerprint!,
        );
        if (replay) {
          // The winner holds this phone's slot; this request's goes back.
          phoneHold.release?.();
          phoneHold.release = undefined;
          return replay;
        }
      }
      throw error;
    }

    // The order is written: its burst slot stays counted whatever follows.
    phoneHold.release = undefined;
    // BE-OO-27: the order counts against its device and phone caps.
    await countQrOrder(qrStore, {
      restaurantId: restaurant.id,
      deviceHash,
      phoneHash,
    });

    // Emit WebSocket event — POS sees the order immediately
    this.orderGateway.emitOrderCreated(restaurant.id, order);
    // QA P2-10: a later round from an accepted table is accepted at once,
    // through the same accept as staff use (stock, events, KOT), unless
    // staff rejected this device lately. If that fails (staff decided it in
    // the meantime, or the table can't take it) it waits for staff instead.
    let autoAccepted = false;
    if (
      acceptedParty &&
      this.orderService &&
      !riskFlags.includes('repeatRejectedDevice')
    ) {
      try {
        const accepted = await this.orderService.autoAcceptQrRound(
          restaurant.id,
          order.id,
        );
        if (accepted?.order) {
          order = accepted.order as typeof order;
          autoAccepted = true;
        }
      } catch (err) {
        this.logger.warn(
          `Auto-accept of QR round ${order.id} failed: ${(err as Error).message}`,
        );
      }
    }
    // Push E1/E2 to whoever can accept it (after commit; never throws).
    if (!autoAccepted) {
      emitOrderAwaitingApproval(this.events, restaurant.id, order.id);
    }

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        dailyNumber: order.dailyNumber ?? null,
        status: order.status,
        paymentStatus: order.paymentStatus,
        items: publicOrderItems(order.items),
        pricing: publicOrderPricing(order.pricing),
        tableNumber: order.tableNumber,
        createdAt: order.createdAt,
      },
      trackingToken,
    };
  }

  /**
   * The response for a QR order an earlier request placed with this
   * idempotency key, or null. A key reused with a different body, or one that
   * belongs to an order from another channel, is a 409.
   */
  private async findQrOrderReplay(
    restaurantId: string,
    idempotencyKey: string,
    fingerprint: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { restaurantId_idempotencyKey: { restaurantId, idempotencyKey } },
    });
    if (!order) return null;
    if (order.orderSource !== 'customer_qr') throw idempotencyKeyReused();
    assertSameRequest(order.idempotencyHash, fingerprint);
    const info = (order.customerInfo ?? {}) as { trackingToken?: string };
    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        dailyNumber: order.dailyNumber ?? null,
        status: order.status,
        paymentStatus: order.paymentStatus,
        items: publicOrderItems(order.items),
        pricing: publicOrderPricing(order.pricing),
        tableNumber: order.tableNumber,
        createdAt: order.createdAt,
      },
      // The column the track routes resolve; the JSON copy only for an order
      // placed before the column existed and not yet backfilled.
      trackingToken: (order.trackingToken ?? info.trackingToken) as string,
      idempotentReplay: true as const,
    };
  }

  /**
   * The order behind a tracker token, for the token write routes (cancel,
   * self-report, checkout, feedback). 404 for an unknown or deleted order;
   * the business's blocked code when it is suspended or deleted, as the
   * tracker read answers (brief §7.9); 410 `TRACKING_EXPIRED` once the order
   * ended over {@link ORDER_TRACKING_TTL_DAYS} days ago (BE-PUB-08).
   */
  private async orderForToken(trackingToken: string, now: Date = new Date()) {
    const order = await this.findOrderForToken(trackingToken);
    const owner = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: { status: true },
    });
    assertBusinessPubliclyUsable(owner?.status);
    await this.assertTrackingLive(order, now);
    return order;
  }

  /**
   * The order a tracking token belongs to, or a 404 (unknown or deleted).
   *
   * A unique-index lookup on `orders.tracking_token`. The public track routes
   * have no business context, so this is deliberately not scoped by
   * `restaurantId`: the token is a globally unique uuid and is the capability.
   * It used to filter `customerInfo.trackingToken` (a JSON path), which no
   * index serves, so every guest call scanned every tenant's orders.
   */
  private async findOrderForToken(trackingToken: string) {
    const order = await this.prisma.order.findUnique({
      where: { trackingToken },
      // CX8: whether the guest reviewed it (one join on a unique index).
      include: {
        ...ORDER_TABLE_INCLUDE,
        businessReview: { select: { id: true } },
      },
    });
    if (!order || order.deletedAt) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }

  /**
   * BE-PUB-08: an expired link answers with the business's name and slug
   * (for "Order again") and nothing about the order or the guest.
   */
  private async assertTrackingLive(
    order: TrackingRetentionOrder & { restaurantId: string },
    now: Date,
  ): Promise<void> {
    if (!orderTrackingExpired(order, now)) return;
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: { name: true, slug: true, status: true },
    });
    // A suspended / deleted business answers with its blocked code first, so
    // an old link never confirms that a deleted business exists (M4).
    assertBusinessPubliclyUsable(business?.status);
    throw new GoneException({
      code: 'TRACKING_EXPIRED',
      message: 'This order is closed.',
      details: {
        business: business
          ? { name: business.name, slug: business.slug }
          : null,
      },
    });
  }

  /** The open (pending) self-report on an order, if any. */
  private openSelfReport(order: { id: string; restaurantId: string }) {
    return this.prisma.payment.findFirst({
      where: {
        restaurantId: order.restaurantId,
        orderId: order.id,
        idempotencyKey: selfReportIdempotencyKey(order.id),
        status: 'pending',
        deletedAt: null,
      },
      select: { id: true, method: true, createdAt: true },
    });
  }

  /**
   * Whether the customer may cancel this order themselves (Q3, CUS-13c):
   * still waiting for the restaurant, nothing paid or reported, no refund in
   * flight. The server re-checks all of it under the order lock.
   */
  private static customerCancellable(
    order: {
      status: string;
      paymentStatus: string;
      timestamps: unknown;
      pricing: unknown;
      balanceDue: unknown;
    },
    hasOpenSelfReport: boolean,
  ): boolean {
    const total = Number((order.pricing as { total?: unknown })?.total ?? 0);
    return (
      order.status === 'pending_approval' &&
      order.paymentStatus === 'pending' &&
      !hasOpenSelfReport &&
      !(order.timestamps as { rejectingAt?: unknown } | null)?.rejectingAt &&
      // A Stripe or Dodo payment the customer started may still capture.
      !gatewayPaymentInFlight(order.timestamps) &&
      Math.abs(Number(order.balanceDue ?? total) - total) < 0.005
    );
  }

  /**
   * Money due over the table's accepted open orders (QA P2-6), tenant-scoped
   * and limited to the party seated now (`currentSessionScope`): the guest's
   * own order must be in the table's current session, and only that
   * session's bills count. Another party's bill is never summed or counted;
   * null when the guest's order isn't this session's (the party left).
   */
  private async tableBillOf(
    restaurantId: string,
    tableId: string,
    own: { id: string; createdAt: Date },
  ): Promise<{ balanceDue: number; orders: number } | null> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId },
      select: { currentSession: true },
    });
    const session = table?.currentSession as {
      startedAt?: unknown;
      orderId?: unknown;
    } | null;
    const scope = currentSessionScope(session);
    if (!session || !scope) return null;
    const started = new Date(String(session.startedAt));
    if (own.id !== session.orderId && own.createdAt < started) return null;
    const rows = await this.prisma.order.findMany({
      where: {
        restaurantId,
        tableId,
        deletedAt: null,
        status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
        AND: [scope],
      },
      select: { balanceDue: true },
    });
    const due = rows.reduce((sum, r) => sum + (Number(r.balanceDue) || 0), 0);
    return { balanceDue: Math.round(due * 100) / 100, orders: rows.length };
  }

  async getOrderByToken(trackingToken: string, now: Date = new Date()) {
    const order = await this.findOrderForToken(trackingToken);
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: {
        name: true,
        slug: true,
        logo: true,
        settings: true,
        status: true,
        timezone: true,
        address: true,
        businessInfo: true,
      },
    });
    // Suspended / deleted businesses answer every public feed with their
    // blocked code (brief §7.9), before retention is considered.
    assertBusinessPubliclyUsable(business?.status);
    await this.assertTrackingLive(order, now);
    const pricing = order.pricing as Record<string, unknown>;

    // A customer self-report that staff haven't confirmed yet — lets the
    // tracking page say "awaiting confirmation" instead of "Unpaid".
    const pendingSelfReport =
      order.paymentStatus === 'paid' || order.status === 'cancelled'
        ? null
        : await this.openSelfReport(order);

    // Delivery orders link to the delivery tracker (BE-45).
    const delivery =
      order.orderType === 'delivery'
        ? await this.prisma.delivery.findFirst({
            where: { orderId: order.id, restaurantId: order.restaurantId },
            select: {
              trackingToken: true,
              status: true,
              latitude: true,
              longitude: true,
              estimatedMinutes: true,
              pickedUpAt: true,
              // CX5: link expiry (BE-DLV-08) and the rider's shared point.
              deliveredAt: true,
              endedAt: true,
              updatedAt: true,
              riderLat: true,
              riderLng: true,
              riderLocatedAt: true,
              // QA-5: staff's decision on a failed delivery (`pickup`).
              resolution: true,
              driver: { select: { name: true, phone: true } },
            },
          })
        : null;
    // CX8: what the guest may see of the rider's position.
    const riderPosition = delivery
      ? guestRiderPosition(delivery, now)
      : { location: null, arriving: false };
    // BE-DLV-08: an expired delivery link is no longer handed out.
    const deliveryLinkExpiry = delivery ? trackingExpiresAt(delivery) : null;
    const deliveryLinkLive =
      !!delivery && !(deliveryLinkExpiry && deliveryLinkExpiry <= now);

    // CX4: a refund staff recorded on a paid order ("Refund of ₹X started").
    const refund = await this.refundStarted(order);

    const timestamps = (order.timestamps ?? {}) as Record<string, unknown>;
    const info = (order.customerInfo ?? {}) as { paymentMethod?: string };
    const balanceDue = Number(order.balanceDue ?? pricing?.total ?? 0);
    // QA P2-6: a table-QR guest sees the table's bill, not only this round:
    // the money due over every accepted open order on the table (the rounds
    // of the party seated there now; a table frees when they all close).
    // Totals and a count only, never another order's lines.
    const tableBill =
      order.orderSource === 'customer_qr' &&
      order.orderType === 'dine_in' &&
      order.tableId &&
      (ACCEPTED_OPEN_ORDER_STATUSES as readonly string[]).includes(order.status)
        ? await this.tableBillOf(order.restaurantId, order.tableId, order)
        : null;
    const awaiting = !!pendingSelfReport;
    const terminal = TERMINAL_ORDER_STATUSES.includes(order.status);
    const unpaid = ['pending', 'partial'].includes(order.paymentStatus);
    const settings = (business.settings ?? {}) as Record<string, unknown>;
    // Pricing v3 §3.4–3.5: the review sheet and the guest theme follow the
    // business's plan (one cached read for both).
    const access = await this.featureAccess(order.restaurantId);
    const isReady = order.status === 'ready' || order.status === 'serving';
    const isQr = order.orderSource === 'customer_qr';
    // OFF-05a: a till's order (a provisional bill taken offline prints this
    // link) is paid at the counter: the page shows its status and, once
    // synced, its tax invoice; no online payment, report or cancel.
    const isTill = order.orderSource === 'pos';
    // QA-5 P2-4: an order paid at the door (cash / card on delivery or at
    // the counter) is paid in person, never "I've already paid" online: a
    // COD delivery says "Pay the rider ₹X" until the rider records it; a
    // failed delivery waits for the restaurant; an order not accepted yet
    // has nothing to pay.
    const payAtDoor = isPayAtDoorMethod(info.paymentMethod ?? null);
    // Only a method the guest picked counts for hiding "I've already paid"
    // (an order without one keeps the old behaviour).
    const choseAtDoor = !!info.paymentMethod && payAtDoor;
    const deliveryFailed = delivery?.status === 'failed';
    const upiSettings = settings.upi as {
      enabled?: unknown;
      vpa?: unknown;
    } | null;
    const upiReady =
      upiSettings?.enabled === true &&
      typeof upiSettings.vpa === 'string' &&
      !!upiSettings.vpa.trim();
    // While ready / serving: when it last became ready (order.service stamps
    // it on every move into ready), the same rule as the board; else null.
    const readyAt = isReady
      ? (stampDate(timestamps.readyAt)?.toISOString() ??
        order.updatedAt.toISOString())
      : null;
    // BE-PUB-07: "Ready by 8:40 pm" for counter orders still being made;
    // delivery keeps its own estimate (deferred with delivery).
    const estimatedReadyAt =
      order.orderType !== 'delivery' &&
      !terminal &&
      !isReady &&
      order.estimatedCompletionTime
        ? order.estimatedCompletionTime.toISOString()
        : null;

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        dailyNumber: order.dailyNumber ?? null,
        // The number on the receipt and the board (D7); the server owns it.
        callNumber: orderCallNumber(order.orderNumber, order.dailyNumber),
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentAwaitingVerification: awaiting,
        items: publicOrderItems(order.items),
        pricing: publicOrderPricing(order.pricing),
        currency: order.currency || 'INR',
        balanceDue: Math.round(balanceDue * 100) / 100,
        orderType: order.orderType,
        orderSource: order.orderSource,
        // What the customer chose at checkout (online), e.g. "cash".
        paymentMethod: info.paymentMethod ?? null,
        tableNumber: order.orderType === 'dine_in' ? order.tableNumber : null,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        estimatedCompletionTime: order.estimatedCompletionTime,
        readyAt,
        estimatedReadyAt,
        // "Collected at 8:52 pm" on a finished order.
        completedAt:
          order.status === 'completed' && order.actualCompletionTime
            ? order.actualCompletionTime.toISOString()
            : null,
        cancelledBy:
          order.status === 'cancelled'
            ? timestamps.cancelledBy === 'customer'
              ? 'customer'
              : timestamps.cancelledBy === 'system'
                ? 'system'
                : 'restaurant'
            : null,
        // CX8: a review in `business_reviews` (or the earlier JSON feedback).
        feedbackSubmitted: !!order.businessReview || !!order.feedback,
        // CX8: the post-order sheet may open (served, inside 30 days).
        canReview:
          !!order.createdAt &&
          businessFeatureGranted(access, 'reviews') &&
          reviewEligibility(
            { ...order, deliveryStatus: delivery?.status ?? null },
            now,
          ) === 'ok',
        canCancel: CustomerOrderService.customerCancellable(order, awaiting),
        // BE-QR-03: a table-QR order pays at the end, so only once the
        // restaurant accepted it (nothing to pay on an order it may reject).
        canPayOnline:
          !isTill &&
          // QA-5: cash on delivery (chosen, or switched by staff) is paid to
          // the rider; online too would collect the bill twice.
          !(order.orderType === 'delivery' && choseAtDoor) &&
          this.dodoService.isOrderPaymentConfigured() &&
          unpaid &&
          !terminal &&
          !awaiting &&
          !(isQr && order.status === 'pending_approval') &&
          balanceDue > 0,
        // BE-QR-03 / WEB-QR-02: "Pay by UPI" on a table-QR tracker, once
        // accepted, when the business has UPI with an id. The QR is drawn
        // for the server-side balance (payment-qr by tracking token).
        canPayUpi:
          isQr &&
          upiReady &&
          unpaid &&
          !terminal &&
          !awaiting &&
          order.status !== 'pending_approval' &&
          balanceDue > 0,
        // Online orders only: QR guests pay staff at the end (BE-QR-03).
        canSelfReport:
          !isQr &&
          !isTill &&
          !(
            choseAtDoor &&
            (order.orderType === 'delivery' ||
              order.status === 'pending_approval')
          ) &&
          !deliveryFailed &&
          unpaid &&
          !terminal &&
          !awaiting &&
          balanceDue > 0,
        // QA-5 P2-4: "Pay the rider ₹X" (the balance) on a cash-on-delivery
        // order until it is delivered and collected.
        payRider:
          order.orderType === 'delivery' &&
          payAtDoor &&
          unpaid &&
          !terminal &&
          balanceDue > 0 &&
          !['delivered', 'failed', 'cancelled'].includes(
            delivery?.status ?? '',
          ),
        // QA-5 P1-6: what happens after a failed delivery: `pickup` (collect
        // it from the restaurant), else null (the restaurant is deciding).
        deliveryResolution:
          delivery?.status === 'failed' ? (delivery.resolution ?? null) : null,
        // OFF-05a (offline-write-brief §7.4): the tax invoice once issued.
        // A sale taken offline is invoiced at sync; its capture day is the
        // date of supply. Only what a printed tax invoice carries anyway.
        invoice: CustomerOrderService.publicInvoice(order, business),
        // BE-OO-06: an unpaid gateway order the sweep cancelled, and when an
        // open one will be if nothing happens (never for QR, BE-QR-05).
        expired: order.status === 'cancelled' && !!timestamps.expiredAt,
        expiresAt: isQr
          ? null
          : (unpaidOrderExpiresAt(order)?.toISOString() ?? null),
        isTerminal: terminal,
        deliveryTrackingToken: deliveryLinkLive
          ? (delivery?.trackingToken ?? null)
          : null,
        // The tracker map (brief §3.1, U01): the drop area rounded to 3
        // decimals (~110 m), a neighbourhood, never the exact pin.
        deliveryArea:
          delivery?.latitude != null && delivery?.longitude != null
            ? {
                lat: Math.round(delivery.latitude * 1000) / 1000,
                lng: Math.round(delivery.longitude * 1000) / 1000,
              }
            : null,
        deliveryStatus: delivery?.status ?? null,
        // CX7 (plan §6.1): the outlet pin for the tracker map, only when the
        // owner shows their map publicly; delivery orders only.
        outlet: delivery ? publicOutletPin(business) : null,
        deliveryEstimatedMinutes: delivery?.estimatedMinutes ?? null,
        // CX5: when the delivery ended (delivered, failed or cancelled).
        deliveryEndedAt:
          delivery && isTerminalDeliveryStatus(delivery.status)
            ? ((
                delivery.endedAt ??
                delivery.deliveredAt ??
                delivery.updatedAt
              )?.toISOString() ?? null)
            : null,
        // CX5 (plan §4.10): the rider's shared point, only while on the way
        // and under 2 minutes old; cleared when the delivery ends. CX8:
        // rounded to ~100 m, and none within ~150 m of the drop pin, where
        // `riderArriving` says "Arriving" instead.
        riderLocation: riderPosition.location,
        riderArriving: riderPosition.arriving,
        // CX4 (plan §4.11): when it should arrive, as a window ("8:10–8:25
        // pm"): ready time (the accept ETA, else placed + usual prep) plus
        // the zone's minutes; from pick-up once the rider has it.
        deliveryEta:
          order.orderType === 'delivery' && delivery
            ? deliveryEta(
                {
                  status: order.status,
                  createdAt: order.createdAt,
                  readyBy: order.estimatedCompletionTime ?? null,
                  prepMinutes:
                    onlineOrderingConfigOf(settings).estimatedPrepTime,
                  travelMinutes: delivery.estimatedMinutes ?? null,
                  deliveryStatus: delivery.status ?? null,
                  pickedUpAt: delivery.pickedUpAt ?? null,
                },
                now,
              )
            : null,
        // CX4: money going back to the guest, once staff recorded a refund
        // (the guest never starts one, plan §4.14). Null otherwise.
        refund,
        // QA P2-6: { balanceDue, orders } over the table's open bills (QR dine-in).
        tableBill,
        // Once a rider is assigned: their name and number, as the delivery
        // tracker already shows the token holder (PRD 19 PUB-FR-24).
        // Not after the order or the delivery ended (CX4): the rider's
        // number stays off a link the account now keeps for 30 days.
        courier:
          delivery?.driver &&
          !terminal &&
          !['delivered', 'failed', 'cancelled', 'returned'].includes(
            delivery.status ?? '',
          )
            ? { name: delivery.driver.name, phone: delivery.driver.phone }
            : null,
      },
      business: {
        name: business.name,
        slug: business.slug,
        logo: business.logo,
        // The restaurant's accent for the tracker page.
        palette: resolveBusinessPalette(settings.palette),
        // IANA zone for the tracker's clock times (Asia/Kolkata when unset).
        timezone: publicTimeZone(business.timezone),
        // "It's on the screen by the counter too" (brief §5.1.2).
        hasPublicBoard: resolveDisplaySettings(settings).publicBoard,
      },
      // The guest page theme and social links (GC1), from the row above;
      // the theme only with `guest-page-themes` (pricing v3 §3.5).
      storefront: trackerStorefront(business, storefrontPlanOf(access)),
    };
  }

  /**
   * The tax invoice block of the public tracker (OFF-05a): number, invoice
   * date, the time of supply when earlier (money taken offline), and the
   * seller details a printed tax invoice shows (legal name, GSTIN, address).
   * Null until the order is invoiced, and for an app order under s.9(5) (the
   * operator invoices it). Shown for any invoiced order with a link.
   */
  static publicInvoice(
    order: {
      invoiceNumber: string | null;
      invoicedAt: Date | null;
      suppliedAt: Date | null;
      taxRegime?: string | null;
    },
    business: { address?: unknown; businessInfo?: unknown; settings?: unknown },
  ): {
    number: string;
    invoicedAt: string;
    suppliedAt: string | null;
    legalName: string | null;
    gstin: string | null;
    address: string | null;
  } | null {
    // An app order (s.9(5)) never takes a number from this series.
    if (
      !order.invoiceNumber ||
      !order.invoicedAt ||
      order.taxRegime === 'ecom_9_5'
    )
      return null;
    return {
      number: order.invoiceNumber,
      invoicedAt: order.invoicedAt.toISOString(),
      suppliedAt: order.suppliedAt?.toISOString() ?? null,
      ...CustomerOrderService.publicSeller(business),
    };
  }

  /**
   * The seller details a printed bill shows (legal name, GSTIN, address),
   * safe for a public page: the GSTIN only when it is one (a sole
   * proprietor's `taxId` may be a personal PAN).
   */
  static publicSeller(business: {
    address?: unknown;
    businessInfo?: unknown;
    settings?: unknown;
  }): {
    legalName: string | null;
    gstin: string | null;
    address: string | null;
  } {
    const str = (v: unknown) =>
      typeof v === 'string' && v.trim() ? v.trim() : null;
    // The registration the invoice was issued under (Settings › Tax), else
    // the older business-info field the receipt also falls back to.
    const tax = ((business.settings ?? {}) as { tax?: Record<string, unknown> })
      .tax;
    const info = (business.businessInfo ?? null) as {
      gstin?: unknown;
      taxId?: unknown;
    } | null;
    // Only a value that is a GSTIN: a sole proprietor's `taxId` may be a
    // personal PAN, which must not reach a public page.
    const asGstin = (v: unknown) => {
      const s = str(v)?.toUpperCase() ?? null;
      return s && validateRegistrationNumber('gst_india', s).valid ? s : null;
    };
    const gstin =
      asGstin(tax?.registrationNumber) ??
      asGstin(info?.gstin) ??
      asGstin(info?.taxId);
    const a = (business.address ?? null) as Record<string, unknown> | null;
    const address = a
      ? [a.street, a.city, a.state, a.zip ?? a.postalCode]
          .filter((v): v is string => typeof v === 'string' && !!v.trim())
          .join(', ') || null
      : null;
    return { legalName: str(tax?.legalName), gstin, address };
  }

  /**
   * A refund staff recorded against the order's payments (CX4, plan
   * §4.14): the amount going back (pending gateway refunds included, failed
   * ones not) and when it started; null when there is none. Read only for
   * an order that can carry one (ended, or marked refunded), so a live
   * order's poll costs no extra query.
   */
  private async refundStarted(order: {
    id: string;
    restaurantId: string;
    status: string;
    paymentStatus: string;
  }): Promise<{
    amount: number;
    startedAt: string;
    completed: boolean;
  } | null> {
    const mayHave =
      ['completed', 'cancelled', 'refunded'].includes(order.status) ||
      ['refunded', 'partially_refunded'].includes(order.paymentStatus);
    if (!mayHave) return null;
    const rows = await this.prisma.refund.findMany({
      where: {
        restaurantId: order.restaurantId,
        status: { in: ['pending', 'completed'] },
        // Only payments the bill counts: not deleted, not a UPI payment
        // marked not received (OFF-06), as buildOrderReceipt.
        payment: {
          orderId: order.id,
          restaurantId: order.restaurantId,
          deletedAt: null,
          OR: [{ verification: null }, { verification: { not: 'disputed' } }],
        },
      },
      select: { amount: true, status: true, refundedAt: true },
      orderBy: { refundedAt: 'asc' },
    });
    if (rows.length === 0) return null;
    const amount =
      Math.round(rows.reduce((t, r) => t + Number(r.amount), 0) * 100) / 100;
    if (!(amount > 0)) return null;
    return {
      amount,
      startedAt: rows[0].refundedAt.toISOString(),
      completed: rows.every((r) => r.status === 'completed'),
    };
  }

  /**
   * The printable receipt / tax invoice behind a tracking token (CX4,
   * `GET public/order/track/:token/receipt`, plan §4.15): the order's
   * stored server figures through the staff receipt builder
   * (`buildOrderReceipt`), cut down to what a printed bill carries. No
   * guest name, phone, email, address or note; no staff name, payment ids,
   * gateway references or discount reasons. The token is the only
   * credential, as for the tracker (same retention and business checks).
   */
  async getReceiptByToken(trackingToken: string, now: Date = new Date()) {
    const order = await this.findOrderForToken(trackingToken);
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: {
        name: true,
        slug: true,
        logo: true,
        settings: true,
        status: true,
        timezone: true,
        address: true,
        contact: true,
        businessInfo: true,
      },
    });
    assertBusinessPubliclyUsable(business?.status);
    await this.assertTrackingLive(order, now);

    const payments = await this.prisma.payment.findMany({
      where: {
        orderId: order.id,
        restaurantId: order.restaurantId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    const receipt = buildOrderReceipt(order, payments, {
      name: business.name,
      logo: business.logo,
      address: business.address,
      contact: business.contact,
      // The seller's GSTIN comes from publicSeller (validated) instead.
      businessInfo: null,
    });
    const seller = CustomerOrderService.publicSeller(business);
    const settings = (business.settings ?? {}) as Record<string, unknown>;
    const contact = (business.contact ?? null) as { phone?: unknown } | null;
    const invoice = CustomerOrderService.publicInvoice(order, business);
    // What the owner shows on guest pages (Settings › Guest pages): the phone
    // only when they chose to (it is often a personal mobile); the address
    // too, except on a tax invoice, which must carry it (CGST Rule 46).
    const visible = resolveStorefrontSettings(
      settings.storefront,
    ).contactVisibility;
    const phone =
      visible.phone &&
      typeof contact?.phone === 'string' &&
      contact.phone.trim()
        ? contact.phone.trim()
        : null;

    return {
      business: {
        name: business.name,
        slug: business.slug,
        logo: business.logo,
        legalName: seller.legalName,
        gstin: seller.gstin,
        address: invoice || visible.address ? seller.address : null,
        phone,
        palette: resolveBusinessPalette(settings.palette),
        timezone: publicTimeZone(business.timezone),
      },
      order: {
        orderNumber: order.orderNumber,
        callNumber: orderCallNumber(order.orderNumber, order.dailyNumber),
        orderType: order.orderType,
        status: order.status,
        paymentStatus: order.paymentStatus,
        tableNumber:
          order.orderType === 'dine_in' ? receipt.order.tableNumber : null,
        currency: receipt.order.currency || 'INR',
        createdAt: order.createdAt.toISOString(),
        // A tax invoice once one is issued (OFF-05a); a bill until then.
        invoice: invoice
          ? {
              number: invoice.number,
              invoicedAt: invoice.invoicedAt,
              suppliedAt: invoice.suppliedAt,
            }
          : null,
        taxRegime: receipt.order.taxRegime,
      },
      lines: receipt.lines.map((l) => ({
        name: l.name,
        // i18n PR 4: the Hindi / Marathi names (the bill's local line).
        ...(menuNameTranslations(l.translations) && {
          translations: menuNameTranslations(l.translations),
        }),
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        totalPrice: l.totalPrice,
        modifiers: l.modifiers,
        removals: l.removals,
      })),
      pricing: receipt.pricing,
      payments: receipt.payments.map((p) => ({
        method: p.method,
        amount: p.amount,
        refundedAmount: p.refundedAmount,
        ...(p.tipAmount !== undefined && { tipAmount: p.tipAmount }),
        paidAt: new Date(p.createdAt).toISOString(),
      })),
      totals: receipt.totals,
      refund: await this.refundStarted(order),
      // The guest page theme and languages (GC1, i18n PR 4), as the tracker.
      storefront: trackerStorefront(
        business,
        storefrontPlanOf(await this.featureAccess(order.restaurantId)),
      ),
    };
  }

  /**
   * The customer cancels their own order from the tracker (Q3, CUS-13c):
   * only while the restaurant hasn't accepted it and nothing is paid or
   * reported. Runs the same cancel as staff (OrderService) so the coupon,
   * delivery and table side effects match; a race with the restaurant
   * accepting is decided under the order lock.
   */
  async cancelByCustomer(trackingToken: string) {
    if (!this.orderService) {
      throw new ConflictException('Cancelling is not available');
    }
    // Suspended / deleted businesses are refused in orderForToken.
    const order = await this.orderForToken(trackingToken);
    const report = await this.openSelfReport(order);
    if (!CustomerOrderService.customerCancellable(order, !!report)) {
      throw new ConflictException({
        code: 'ORDER_NOT_CANCELLABLE',
        message:
          order.status === 'cancelled'
            ? 'This order is already cancelled.'
            : 'This order can no longer be cancelled. Contact the restaurant to change it.',
        details: { status: order.status, paymentStatus: order.paymentStatus },
      });
    }
    await this.orderService.cancelByCustomer(order.restaurantId, order.id);
    return this.getOrderByToken(trackingToken);
  }

  /**
   * Customer self-reported payment (e.g. "I paid by UPI, here's the ref").
   *
   * Nothing here is verified — a transactionReference is just a string the
   * customer typed — so a self-report must NEVER settle the order. It records
   * a single `pending` Payment row (awaiting staff verification) for the
   * order's current balance due and leaves the order untouched. Staff settle
   * or reject it via PaymentService.confirmSelfReportedPayment /
   * rejectSelfReportedPayment.
   *
   * One open self-report per order: the row carries a deterministic
   * idempotencyKey (unique per restaurant), so repeat submissions update the
   * open row instead of piling up new ones. Rejected/superseded reports move to
   * a closed key, which frees the live key for a fresh report.
   */
  async createCustomerPayment(
    trackingToken: string,
    dto: { amount: number; method: string; transactionReference?: string },
  ) {
    const order = await this.orderForToken(trackingToken);

    // BE-QR-03: a table-QR order is paid at the end; staff record that
    // payment, so the guest's "I've paid" claim isn't offered there. Reports
    // already open on QR orders stay confirmable by staff.
    // OFF-05a: a till order's link (printed on a provisional bill) is for
    // the invoice; it's paid at the counter.
    if (order.orderSource === 'customer_qr' || order.orderSource === 'pos') {
      throw new ConflictException({
        code: 'SELF_REPORT_NOT_AVAILABLE',
        message:
          'Pay by UPI or at the counter. The restaurant marks your bill paid.',
      });
    }

    const raw = String(dto.method || '').toLowerCase();
    const method = SELF_REPORT_ALIASES[raw] ?? raw;
    if (!SELF_REPORT_METHODS.includes(method)) {
      throw new BadRequestException(
        'Payment method must be UPI or bank transfer',
      );
    }

    if (order.paymentStatus === 'paid') {
      throw new BadRequestException('Order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('Order has been cancelled');
    }

    // What the customer owes now (a partly paid order owes less than total).
    const balanceDue = Number(order.balanceDue);
    if (!(balanceDue > 0)) {
      throw new BadRequestException('Nothing is due on this order');
    }
    // Tolerance for rounding in what the customer typed.
    if (Math.abs(dto.amount - balanceDue) > 1) {
      this.logger.warn(
        `Payment amount mismatch for order ${order.orderNumber}: submitted=${dto.amount}, expected=${balanceDue}`,
      );
      throw new BadRequestException(
        'Payment amount does not match the amount due',
      );
    }

    const idempotencyKey = selfReportIdempotencyKey(order.id);
    const reportFields = {
      method,
      gatewayTransactionId: dto.transactionReference?.trim() || null,
      // Server-side balance, not the client amount.
      amount: balanceDue,
    };

    // Includes soft-deleted rows: a deleted report still holds the unique key.
    const findHolder = () =>
      this.prisma.payment.findFirst({
        where: {
          restaurantId: order.restaurantId,
          orderId: order.id,
          idempotencyKey,
        },
      });

    const reuseOrFree = async (holder: {
      id: string;
      status: string;
      deletedAt: Date | null;
    }) => {
      if (holder.deletedAt === null && holder.status === 'pending') {
        const updated = await this.prisma.payment.updateMany({
          where: {
            id: holder.id,
            restaurantId: order.restaurantId,
            status: 'pending',
            deletedAt: null,
          },
          data: reportFields,
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'Your payment report was just processed. Refresh to see the latest status.',
          );
        }
        return this.prisma.payment.findFirst({
          where: { id: holder.id, restaurantId: order.restaurantId },
        });
      }
      if (holder.deletedAt === null) {
        // Confirmed (or otherwise settled) — not something a customer edits.
        throw new BadRequestException(
          'A payment for this order has already been recorded',
        );
      }
      // Soft-deleted by staff: move it off the live key, then report afresh.
      await this.prisma.payment.updateMany({
        where: { id: holder.id, restaurantId: order.restaurantId },
        data: { idempotencyKey: closedSelfReportIdempotencyKey(order.id) },
      });
      return null;
    };

    const create = () =>
      this.prisma.payment.create({
        data: {
          restaurantId: order.restaurantId,
          orderId: order.id,
          orderNumber: order.orderNumber,
          paymentNumber: generatePaymentNumber(),
          currency: order.currency,
          ...reportFields,
          status: 'pending',
          idempotencyKey,
          customerInfo: {
            // Online orders only now (BE-QR-03); was always 'customer_qr'.
            source: order.orderSource ?? 'online',
            selfReported: true,
            trackingToken,
          },
          taxDetails: {},
          processedBy: null,
          processedAt: null,
        },
      });

    let payment: Awaited<ReturnType<typeof create>> | null = null;
    const holder = await findHolder();
    if (holder) payment = await reuseOrFree(holder);
    if (!payment) {
      try {
        payment = await create();
      } catch (error) {
        // Concurrent duplicate submission lost the unique race.
        if ((error as { code?: string })?.code !== 'P2002') throw error;
        const raced = await findHolder();
        if (!raced) throw error;
        payment = await reuseOrFree(raced);
        if (!payment) {
          throw new ConflictException(
            'Please try submitting your payment again.',
          );
        }
      }
    }

    // BE-ORD-03: the report is committed; staff screens showing this order
    // refetch it (the order row itself is unchanged by a self-report).
    try {
      this.orderGateway.emitOrderUpdated(order.restaurantId, order);
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for self-report: ${err}`);
    }

    return {
      payment,
      status: 'pending_verification' as const,
      message: 'Payment submitted. It will be confirmed by staff shortly.',
    };
  }

  /**
   * A UPI QR for the restaurant. With a tracking token the amount is the
   * placed order's balance due, never the client's figure (CUS-29), and the
   * order must belong to this business.
   */
  async generatePublicPaymentQr(
    slug: string,
    amount: number | undefined,
    note?: string,
    trackingToken?: string,
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { status: true, id: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    let qrAmount = amount;
    let qrNote = note;
    if (trackingToken) {
      // Ownership before retention: another business's token is a 404 here,
      // never that business's expired-link body.
      const order = await this.findOrderForToken(trackingToken);
      if (order.restaurantId !== restaurant.id) {
        throw new NotFoundException('Order not found');
      }
      await this.assertTrackingLive(order, new Date());
      if (order.status === 'cancelled') {
        throw new BadRequestException('This order was cancelled');
      }
      // OFF-05a: a till order's link is for its invoice; it's paid at the
      // counter (a till may hold offline cash for it not synced yet).
      if (order.orderSource === 'pos') {
        throw new ConflictException({
          code: 'SELF_REPORT_NOT_AVAILABLE',
          message: 'Pay at the counter. The restaurant marks your bill paid.',
        });
      }
      assertQrOrderPayable(order);
      qrAmount = Math.round(Number(order.balanceDue) * 100) / 100;
      if (!(qrAmount > 0)) {
        throw new BadRequestException('Nothing is due on this order');
      }
      qrNote = note ?? `Order ${order.dailyNumber ?? order.orderNumber}`;
    }
    if (!(Number(qrAmount) > 0)) {
      throw new BadRequestException(
        'An amount or a tracking token is required',
      );
    }
    return this.qrService.generatePaymentQr(
      restaurant.id,
      Number(qrAmount),
      qrNote,
    );
  }

  /**
   * Create a Dodo Payments checkout session for an order.
   * Returns { checkoutUrl, sessionId } or null if Dodo not configured.
   */
  async createDodoPaymentSession(trackingToken: string, returnUrl: string) {
    // The gateway sends the customer back here: it must be our own frontend
    // or guest origin (PR D1), never an arbitrary site (CUS-29, open redirect).
    if (!isGuestFacingUrl(returnUrl)) {
      throw new BadRequestException({
        code: 'INVALID_RETURN_URL',
        message: 'The return address must be on this site.',
      });
    }
    if (!this.dodoService.isOrderPaymentConfigured()) {
      return null;
    }

    const order = await this.orderForToken(trackingToken);

    if (
      ['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus)
    ) {
      throw new BadRequestException('Order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('This order was cancelled');
    }
    // OFF-05a: a till order's link is for its invoice; it's paid at the
    // counter (a till may hold offline cash for it not synced yet).
    if (order.orderSource === 'pos') return null;
    assertQrOrderPayable(order);

    const customerInfo = openContact(order.customerInfo) as Record<
      string,
      string
    >;
    // Charge what is still due — not the order total, which would overcharge
    // an order that is already partly paid.
    const amountDue = Math.round(Number(order.balanceDue) * 100) / 100;
    if (!(amountDue > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }

    // Dodo expects amount in smallest currency unit (paise for INR)
    const amountInSmallestUnit = Math.round(amountDue * 100);
    // A payment is starting (see markPaymentStarted).
    await markPaymentStarted(this.prisma, order.restaurantId, order.id, 'dodo');

    try {
      const result = await this.dodoService.createOrderPaymentCheckout({
        orderId: order.id,
        orderNumber: order.orderNumber,
        trackingToken,
        businessId: order.restaurantId,
        amountInSmallestUnit,
        currency: order.currency || 'INR',
        customerName: customerInfo.name || 'Customer',
        customerPhone: customerInfo.phone || '',
        returnUrl,
      });

      return result;
    } catch (error) {
      this.logger.error(
        `Dodo checkout creation failed: ${error.message}`,
        error.stack,
      );
      throw new BadRequestException(
        'Payment checkout unavailable. Please try again.',
      );
    }
  }

  /**
   * Check if Dodo payment is configured for order payments.
   */
  isDodoPaymentAvailable(): boolean {
    return this.dodoService.isOrderPaymentConfigured();
  }
}
