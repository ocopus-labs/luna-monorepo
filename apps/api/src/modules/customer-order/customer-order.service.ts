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
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma';
import {
  OrderGateway,
  OrderService,
  buildOrderReceipt,
  type OrderPricing,
} from 'src/modules/order';
import { UpiService } from 'src/modules/payment';
import { DodoService, UsageTrackingService } from 'src/modules/subscription';
import { TaxService, priceOrder, toPricingLines } from 'src/modules/tax';
import type { Prisma } from '@prisma/client';
import { assertTableQrToken } from 'src/lib/tables';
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
import {
  assertBusinessPubliclyUsable,
  assertSameRequest,
  idempotencyKeyReused,
  isUniqueViolation,
} from 'src/lib/common';
import { findOrCreateCustomerByPhone } from 'src/lib/crypto';
import {
  clearPaymentStarted,
  gatewayPaymentInFlight,
  markPaymentStarted,
  type PaymentStart,
  selfReportIdempotencyKey,
  sumMoney,
} from 'src/lib/payments';
import { loadGuestMenu, qrMenuCategories } from './public-menu';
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
  settingsVersionOf,
  billFssaiNumber,
} from '@ocopus/domain';
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { StockAvailabilityService } from 'src/modules/inventory';
import {
  guestRiderPosition,
  trackingExpiresAt,
} from 'src/lib/orders/delivery-tracking-rules';
import {
  applyCartTax,
  cartServiceCharge,
  assertCartStock,
  publicOrderItems,
  publicOrderPricing,
  loadCustomerMenu,
  cartItemIds,
  publicStockOf,
  quoteLines,
  resolveCartItems,
} from './customer-cart-pricing';
import {
  onlineOrderingConfigOf,
  selfOrderDisabled,
} from './online-order-rules';
import { unpaidOrderExpiresAt } from './online-order-expiry.service';
import {
  PhoneBurstLimiter,
  getQrCounterStore,
  qrAbuseHash,
  qrPhoneHash,
  resolveQrDevice,
  type QrDevice,
  type QrRiskFlag,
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
import {
  mintQrPlaceStamp,
  publicPlacedOrder,
  qrCreateAuditLog,
  qrOrderCreateData,
  qrOrderingOf,
  qrPlaceFingerprint,
  qrRoundMayAutoAccept,
  type QrOrderWrite,
  type QrPlaceResponse,
  type QrTableGuard,
} from './qr-place-order';
import {
  assertSelfReportOffered,
  recordSelfReport,
  selfReportAmountDue,
  selfReportMethodOf,
} from './guest-self-report';
import {
  assertDodoOrderOpen,
  assertGuestReturnUrl,
  assertOrderOfBusiness,
  assertQrAmount,
  dodoCheckoutRequest,
  upiQrForOrder,
} from './guest-payment-start';
import {
  publicInvoiceOf,
  publicSellerOf,
  type PublicInvoice,
  type PublicInvoiceSource,
  type PublicSeller,
  type PublicSellerSource,
} from './public-seller';

/** A business's order, as the guest routes act on it. */
interface GuestOrderRef {
  businessId: BusinessId;
  orderId: OrderId;
}

/** Where a retried QR place looks for the order it already placed (BE-01). */
interface QrReplayKey {
  businessId: BusinessId;
  idempotencyKey: string | undefined;
  fingerprint: string | null;
}

/** One QR place after the replay check (see `placeNewQrOrder`). */
interface QrPlaceContext {
  restaurant: {
    id: string;
    settings: unknown;
    currency: string;
    address: unknown;
  };
  ordering: OrderingSettings;
  dto: CustomerPlaceOrderDto;
  device: QrDevice;
  /** The phone's burst slot; a place that fails gives it back (QA P2-11). */
  phoneHold: { release?: () => void };
  fingerprint: string | null;
}

/** A QR order row as the place writes and returns it (table included). */
type PlacedQrOrder = Prisma.OrderGetPayload<{
  include: typeof ORDER_TABLE_INCLUDE;
}>;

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
  if (opts.allowDuringGrace && qrOrderingInGrace(access, opts.now)) return;
  throw selfOrderDisabled();
}

/** Still switched on, inside the plan's read-only grace window. */
function qrOrderingInGrace(access: GuestFeatureState, now?: Date): boolean {
  if (!(access.enabledFeatures ?? []).includes('qr-ordering')) return false;
  return businessInFeatureGrace(access, now);
}

/** Whether a table's QR token opens it (a rotated or stripped one doesn't). */
function qrTokenMatches(qrToken: string | null, tableToken?: string): boolean {
  try {
    assertTableQrToken(qrToken, tableToken);
    return true;
  } catch {
    return false;
  }
}

/**
 * The info sheet's hours (GC2), only once the owner has set up Guest pages
 * with hours shown: an untouched business's payload is unchanged.
 */
function guestBusinessHours(
  storefront: { configured: boolean; showHours: boolean },
  settings: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  if (!storefront.configured || !storefront.showHours) return undefined;
  const hours = settings?.businessHours;
  if (!hours || typeof hours !== 'object') return undefined;
  return Object.keys(hours).length > 0
    ? (hours as Record<string, unknown>)
    : undefined;
}

@Injectable()
export class CustomerOrderService {
  private readonly logger = new Logger(CustomerOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    // BND-3b: UPI settings and the payment QR are commerce's (payment).
    private readonly upi: UpiService,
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
  protected featureAccess(businessId: BusinessId): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, businessId);
  }

  async getOrderingSettings(
    businessId: BusinessId,
  ): Promise<OrderingSettings & { version: number }> {
    const restaurant = await this.prisma.business.findUnique({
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
    businessId: BusinessId,
    input: UpdateOrderingSettingsDto,
    userId: UserId,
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
        await tx.business.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            businessId,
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
    const ordering = qrOrderingOf(settings);

    const access = await this.featureAccess(restaurant.id);
    assertSelfOrderAvailable(ordering, access, { allowDuringGrace: true });

    // The column is the source of truth (orders are created in it).
    const currency =
      restaurant.currency || (settings?.currency as string) || 'INR';
    // UPI prepay needs a configured VPA; only the flag is public.
    const upi = await this.upi.getUpiSettings(restaurant.id).catch(() => null);

    const table = tableNumber
      ? await this.publicTableState(restaurant.id, ordering, {
          tableNumber,
          tableToken,
          device,
        })
      : undefined;

    // Guest page look and links (GC1), from the row above: no extra query.
    const storefront = publicStorefront(
      restaurant,
      'table',
      storefrontPlanOf(access),
      now,
    );
    // The info sheet's hours (GC2), only once the owner has set up Guest
    // pages with hours shown: an untouched business's payload is unchanged.
    const businessHours = guestBusinessHours(storefront, settings);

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

  /**
   * Whether the QR's table can take an order now (BE-OO-18). One "invalid"
   * for a missing table and a stale token, so the check doesn't tell an
   * anonymous caller which table numbers exist. BE-OO-25/26/29, only for a
   * valid QR: so the page can say "ask staff to seat you" or ask for the PIN
   * before the diner builds a cart.
   */
  private async publicTableState(
    businessId: BusinessId,
    ordering: OrderingSettings,
    qr: { tableNumber: string; tableToken?: string; device?: QrDevice },
  ): Promise<PublicTableState> {
    const { tableNumber } = qr;
    const row = await this.prisma.table.findUnique({
      where: { businessId_tableNumber: { businessId, tableNumber } },
      select: { id: true, qrToken: true, status: true, qrPausedAt: true },
    });
    if (!row || !qrTokenMatches(row.qrToken, qr.tableToken)) {
      return {
        tableNumber,
        status: 'invalid',
        seated: false,
        pinRequired: false,
        paused: false,
      };
    }
    // `seated` answers "can this table order without staff seating it
    // first": always yes with the gate off (BE-OO-25 default), so older
    // pages that read it don't block a diner.
    const seated =
      !ordering.qrRequireSeated ||
      (await isTableSeated(this.prisma, businessId, row));
    const deviceHash = qrAbuseHash('device', (qr.device ?? mintDevice()).id);
    return {
      tableNumber,
      status: 'ok',
      seated,
      pinRequired:
        ordering.qrTablePin &&
        (await pinStillRequired(this.prisma, businessId, row.id, deviceHash)),
      paused: !!row.qrPausedAt,
    };
  }

  async getPublicMenu(slug: string) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true, enabledFeatures: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const ordering = qrOrderingOf(restaurant.settings);

    assertSelfOrderAvailable(
      ordering,
      await this.featureAccess(restaurant.id),
      {
        allowDuringGrace: true,
      },
    );

    // CAT-5: the catalog rows (one statement, cached by the head's stamp),
    // through the guest projection (never a cost, code or staff field).
    const menu = await loadGuestMenu(this.prisma, restaurant.id);
    if (menu.items.length === 0) return { categories: [] };
    const stock = await publicStockOf(this.stockGate, restaurant, 'qr');
    return { categories: qrMenuCategories(menu, stock) };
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
    const restaurant = await this.prisma.business.findUnique({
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
    const ordering = qrOrderingOf(restaurant.settings);
    assertSelfOrderAvailable(
      ordering,
      await this.featureAccess(restaurant.id),
      {
        allowDuringGrace: true,
      },
    );

    // The same resolution and pricing the place runs (BE-02).
    const cart = await this.resolveQrCart(restaurant.id, dto.items);
    const pricing = await this.priceQrCart(restaurant, cart);
    return {
      currency: restaurant.currency || 'INR',
      lines: quoteLines(cart.orderItems),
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
  ): Promise<QrPlaceResponse> {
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

  /**
   * A QR place as named steps (CH-2): business + toggle → idempotent replay
   * → plan check → phone slot → table and anti-abuse guard → cart (menu
   * prices, stock) → customer → price → insert (or the race winner's
   * replay) → after commit (caps, socket, auto-accept, push). Every read and
   * write runs in the same order as before the split.
   */
  private async doPlaceCustomerOrder(
    slug: string,
    dto: CustomerPlaceOrderDto,
    device: QrDevice,
    phoneHold: { release?: () => void },
  ) {
    const restaurant = await this.prisma.business.findUnique({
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
    const ordering = qrOrderingOf(restaurant.settings);
    // The owner's toggle first; the plan check comes after the replay below.
    if (!ordering.selfOrderEnabled) throw selfOrderDisabled();

    // Idempotent retry (BE-01), before the per-phone cooldown that the first
    // attempt armed.
    const fingerprint = qrPlaceFingerprint(dto);
    const replay = await this.findQrOrderReplay({
      businessId: restaurant.id,
      idempotencyKey: dto.idempotencyKey,
      fingerprint,
    });
    if (replay) return replay;

    // A new order is a write: refused once the plan no longer grants
    // `qr-ordering`, grace included (pricing v3 §3.2). After the replay, so
    // a retry of an order already placed still returns it (as checkout).
    assertSelfOrderAvailable(ordering, await this.featureAccess(restaurant.id));

    // Per-phone spam protection
    phoneHold.release = this.phoneBurst.reserve(
      restaurant.id,
      dto.customerPhone,
    );

    return this.placeNewQrOrder({
      restaurant,
      ordering,
      dto,
      device,
      phoneHold,
      fingerprint,
    });
  }

  /**
   * A new QR order once the replay and plan checks passed: table and
   * anti-abuse guard → cart (menu prices, stock) → customer → price → risk
   * hints → insert (or the race winner's replay) → after commit.
   */
  private async placeNewQrOrder(ctx: QrPlaceContext) {
    const { restaurant, dto, device } = ctx;
    const guard = await this.guardQrTable(
      restaurant.id,
      ctx.ordering,
      dto,
      device,
    );
    // ── Server-side price validation ──
    // The same resolution the QR quote runs: menu prices, never the client's.
    const cart = await this.resolveQrCart(restaurant.id, dto.items);

    // Find or create the per-restaurant Customer by phone: E.164, the blind
    // index, and a P2002 re-read on a concurrent create (BE-CUS-12, -17).
    const customer = await findOrCreateCustomerByPhone(this.prisma, {
      businessId: restaurant.id,
      phone: dto.customerPhone,
      name: dto.customerName,
      createdBy: 'customer_self_order',
    });
    const stamp = mintQrPlaceStamp();
    const pricing = await this.priceQrCart(restaurant, cart);

    // BE-OO-28 hints for staff (never block). Table QR is pay-at-the-end:
    // nothing gates placing or accepting on payment (qr-ordering-simple-brief).
    const riskFlags = await computeQrRiskFlags(this.prisma, {
      businessId: restaurant.id,
      table: guard.table,
      deviceHash: guard.deviceHash,
      deviceMinted: device.minted,
      location: dto.location,
      businessAddress: restaurant.address,
      seated: guard.seated,
    });

    const placed = await this.insertQrOrderOrReplay(
      {
        businessId: restaurant.id,
        currency: restaurant.currency,
        dto,
        fingerprint: ctx.fingerprint,
        customerId: customer.id,
        tableId: guard.table.id,
        stamp,
        orderItems: cart.orderItems,
        pricing,
        deviceHash: guard.deviceHash,
        riskFlags,
      },
      ctx.phoneHold,
    );
    if ('replay' in placed) return placed.replay;

    const order = await this.afterQrOrderPlaced(placed.order, {
      guard,
      riskFlags,
      phoneHold: ctx.phoneHold,
    });
    return {
      order: publicPlacedOrder(order),
      trackingToken: stamp.trackingToken,
    };
  }

  /**
   * The table behind the QR and the anti-abuse checks (BE-OO-25..29): the
   * QR itself is not a secret. 404 for an unknown table; a rotated (or
   * stripped) QR no longer opens it (Q57); then block/pause, the seated
   * gate, the optional table PIN and the device/phone/table caps.
   */
  private async guardQrTable(
    businessId: BusinessId,
    ordering: OrderingSettings,
    dto: CustomerPlaceOrderDto,
    device: QrDevice,
  ): Promise<QrTableGuard> {
    const table = await this.prisma.table.findUnique({
      where: {
        businessId_tableNumber: { businessId, tableNumber: dto.tableNumber },
      },
    });
    if (!table) {
      throw new NotFoundException(`Table ${dto.tableNumber} not found`);
    }
    assertTableQrToken(table.qrToken, dto.tableToken);

    const qrStore = getQrCounterStore();
    const deviceHash = qrAbuseHash('device', device.id);
    const phoneHash = qrPhoneHash(dto.customerPhone);
    const ids = { businessId, deviceHash, phoneHash };
    await assertNotBlockedOrPaused(this.prisma, { ...ids, table });
    const seated = await this.assertSeatedAndPin(ordering, {
      businessId,
      table,
      qrStore,
      deviceHash,
      tablePin: dto.tablePin,
    });
    await assertQrLimits(this.prisma, qrStore, { ...ids, tableId: table.id });
    // QA P2-10: staff already accepted this table's party, so a later
    // round goes straight to the kitchen (the caps above still applied).
    const acceptedParty =
      ordering.qrSkipApprovalAfterAccept &&
      (await tableHasAcceptedParty(this.prisma, businessId, table));
    return { ...ids, table, qrStore, seated, acceptedParty };
  }

  /**
   * BE-OO-25: with the gate on an unseated table is refused; with it off
   * (the default) the order goes through and staff see `tableNotSeated`.
   * BE-OO-26: with the table PIN on, this device must have entered it.
   * Returns whether the table is seated (for the risk hints).
   */
  private async assertSeatedAndPin(
    ordering: OrderingSettings,
    p: {
      businessId: BusinessId;
      table: QrTableGuard['table'];
      qrStore: QrTableGuard['qrStore'];
      deviceHash: string;
      tablePin: string | undefined;
    },
  ): Promise<boolean> {
    const { table } = p;
    const seated = await isTableSeated(this.prisma, p.businessId, table);
    if (ordering.qrRequireSeated && !seated) {
      throw tableNotSeated();
    }
    if (ordering.qrTablePin) {
      await assertTablePin(this.prisma, p.qrStore, {
        businessId: p.businessId,
        tableId: table.id,
        deviceHash: p.deviceHash,
        tablePin: p.tablePin,
      });
    }
    return seated;
  }

  /**
   * The QR cart resolved against the menu (prices, options), shared by the
   * quote and the place. Out by stock: QR blocks it (409 ITEM_OUT_OF_STOCK,
   * D5).
   */
  private async resolveQrCart(
    businessId: BusinessId,
    items: CustomerQuoteDto['items'],
  ): Promise<ReturnType<typeof resolveCartItems>> {
    const menuJson = await loadCustomerMenu(
      this.prisma,
      businessId,
      cartItemIds(items),
    );
    const cart = resolveCartItems(menuJson, items, this.logger);
    await assertCartStock(
      this.stockGate,
      businessId,
      'qr',
      cart.orderItems,
      cart.menuItemMap,
    );
    return cart;
  }

  /**
   * Per-line tax rate, then one pricing pass shared with the quote and POS.
   * QA P0-4: a QR table order is dine-in, so it takes the business's service
   * charge exactly as a POS dine-in order does.
   */
  private async priceQrCart(
    restaurant: { id: string; settings: unknown },
    cart: ReturnType<typeof resolveCartItems>,
  ): Promise<OrderPricing> {
    const taxContext = await applyCartTax(
      { taxService: this.taxService, logger: this.logger },
      restaurant,
      cart.orderItems,
      cart.menuItemMap,
    );
    return priceOrder({
      lines: toPricingLines(cart.orderItems),
      ...cartServiceCharge(restaurant.settings, 'dine_in'),
      tax: taxContext,
    });
  }

  /**
   * The order transaction: the row, its audit row and the plan's order
   * quota (last, BE-PA-08/20: the limit is checked and the usage row
   * incremented atomically, and a rolled-back order un-counts itself). A
   * concurrent retry with the same key that won the insert is answered with
   * its replay, and this request's phone slot goes back.
   */
  private async insertQrOrderOrReplay(
    write: QrOrderWrite,
    phoneHold: { release?: () => void },
  ) {
    try {
      const order = await this.prisma.$transaction(async (tx) => {
        const daily = await assignDailyNumber(tx, write.businessId);
        const created = await tx.order.create({
          data: qrOrderCreateData(write, daily),
          include: ORDER_TABLE_INCLUDE,
        });
        await tx.auditLog.create({ data: qrCreateAuditLog(write, created.id) });
        await consumeOrderQuota(tx, write.businessId, { channel: 'online' });
        return created;
      });
      return { order };
    } catch (error) {
      const replay = isUniqueViolation(error)
        ? await this.findQrOrderReplay({
            businessId: write.businessId,
            idempotencyKey: write.dto.idempotencyKey,
            fingerprint: write.fingerprint,
          })
        : null;
      if (!replay) throw error;
      // The winner holds this phone's slot; this request's goes back.
      phoneHold.release?.();
      phoneHold.release = undefined;
      return { replay };
    }
  }

  /**
   * After commit: the burst slot stays counted, the order counts against its
   * device and phone caps (BE-OO-27), POS sees it at once, and a later round
   * from an accepted table may be accepted straight away (QA P2-10); else
   * whoever can accept it is pushed (E1/E2).
   */
  private async afterQrOrderPlaced(
    order: PlacedQrOrder,
    p: {
      guard: QrTableGuard;
      riskFlags: QrRiskFlag[];
      phoneHold: { release?: () => void };
    },
  ): Promise<PlacedQrOrder> {
    const { guard } = p;
    p.phoneHold.release = undefined;
    await countQrOrder(guard.qrStore, {
      businessId: guard.businessId,
      deviceHash: guard.deviceHash,
      phoneHash: guard.phoneHash,
    });
    this.orderGateway.emitOrderCreated(guard.businessId, order);
    const accepted = qrRoundMayAutoAccept(
      guard.acceptedParty,
      !!this.orderService,
      p.riskFlags,
    )
      ? await this.tryAutoAcceptQrRound({
          businessId: guard.businessId,
          orderId: order.id,
        })
      : null;
    // Push E1/E2 to whoever can accept it (after commit; never throws).
    if (!accepted) {
      emitOrderAwaitingApproval(this.events, guard.businessId, order.id);
    }
    return accepted ?? order;
  }

  /**
   * The same accept as staff use (stock, events, KOT). If that fails (staff
   * decided it in the meantime, or the table can't take it) the round waits
   * for staff instead: null.
   */
  private async tryAutoAcceptQrRound({
    businessId,
    orderId,
  }: GuestOrderRef): Promise<PlacedQrOrder | null> {
    try {
      const accepted = await this.orderService.autoAcceptQrRound(
        businessId,
        orderId,
      );
      return accepted?.order ? accepted.order : null;
    } catch (err) {
      this.logger.warn(
        `Auto-accept of QR round ${orderId} failed: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The response for a QR order an earlier request placed with this
   * idempotency key, or null (also with no key). A key reused with a
   * different body, or one that belongs to an order from another channel,
   * is a 409.
   */
  private async findQrOrderReplay({
    businessId,
    idempotencyKey,
    fingerprint,
  }: QrReplayKey) {
    if (!idempotencyKey) return null;
    const order = await this.prisma.order.findUnique({
      where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
    });
    if (!order) return null;
    if (order.orderSource !== 'customer_qr') throw idempotencyKeyReused();
    assertSameRequest(order.idempotencyHash, fingerprint);
    const info = (order.customerInfo ?? {}) as { trackingToken?: string };
    return {
      order: publicPlacedOrder(order),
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
    const owner = await this.prisma.business.findUnique({
      where: { id: order.businessId },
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
   * `businessId`: the token is a globally unique uuid and is the capability.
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
    order: TrackingRetentionOrder & { businessId: BusinessId },
    now: Date,
  ): Promise<void> {
    if (!orderTrackingExpired(order, now)) return;
    const business = await this.prisma.business.findUnique({
      where: { id: order.businessId },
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
  private openSelfReport(order: { id: string; businessId: BusinessId }) {
    return this.prisma.payment.findFirst({
      where: {
        businessId: order.businessId,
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
    businessId: BusinessId,
    tableId: string,
    own: { id: string; createdAt: Date },
  ): Promise<{ balanceDue: number; orders: number } | null> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, businessId },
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
        businessId,
        tableId,
        deletedAt: null,
        status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
        AND: [scope],
      },
      select: { balanceDue: true },
    });
    // CH-2b: exact decimal sum (was a float reduce, rounded after).
    const due = sumMoney(rows.map((r) => Number(r.balanceDue) || 0));
    return { balanceDue: due, orders: rows.length };
  }

  async getOrderByToken(trackingToken: string, now: Date = new Date()) {
    const order = await this.findOrderForToken(trackingToken);
    const business = await this.prisma.business.findUnique({
      where: { id: order.businessId },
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
            where: { orderId: order.id, businessId: order.businessId },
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
        ? await this.tableBillOf(order.businessId, order.tableId, order)
        : null;
    const awaiting = !!pendingSelfReport;
    const terminal = TERMINAL_ORDER_STATUSES.includes(order.status);
    const unpaid = ['pending', 'partial'].includes(order.paymentStatus);
    const settings = (business.settings ?? {}) as Record<string, unknown>;
    // Pricing v3 §3.4–3.5: the review sheet and the guest theme follow the
    // business's plan (one cached read for both).
    const access = await this.featureAccess(order.businessId);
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
    order: PublicInvoiceSource,
    business: PublicSellerSource,
  ): PublicInvoice | null {
    return publicInvoiceOf(order, business);
  }

  /**
   * The seller details a printed bill shows (legal name, GSTIN, address),
   * safe for a public page: the GSTIN only when it is one (a sole
   * proprietor's `taxId` may be a personal PAN).
   */
  static publicSeller(business: PublicSellerSource): PublicSeller {
    return publicSellerOf(business);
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
    businessId: BusinessId;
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
        businessId: order.businessId,
        status: { in: ['pending', 'completed'] },
        // Only payments the bill counts: not deleted, not a UPI payment
        // marked not received (OFF-06), as buildOrderReceipt.
        payment: {
          orderId: order.id,
          businessId: order.businessId,
          deletedAt: null,
          OR: [{ verification: null }, { verification: { not: 'disputed' } }],
        },
      },
      select: { amount: true, status: true, refundedAt: true },
      orderBy: { refundedAt: 'asc' },
    });
    if (rows.length === 0) return null;
    // CH-2b: exact decimal sum (was a float reduce, rounded after).
    const amount = sumMoney(rows.map((r) => Number(r.amount)));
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
    const business = await this.prisma.business.findUnique({
      where: { id: order.businessId },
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
        type: true,
      },
    });
    assertBusinessPubliclyUsable(business?.status);
    await this.assertTrackingLive(order, now);

    const payments = await this.prisma.payment.findMany({
      where: {
        orderId: order.id,
        businessId: order.businessId,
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
        // CQ-16: a food business's FSSAI number, on every bill.
        fssai: billFssaiNumber(business),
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
        storefrontPlanOf(await this.featureAccess(order.businessId)),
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
    await this.orderService.cancelByCustomer(order.businessId, order.id);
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
    // BE-QR-03 / OFF-05a: table-QR and till orders are paid with staff.
    assertSelfReportOffered(order);
    const method = selfReportMethodOf(dto.method);
    // Server-side balance, not the client amount.
    const amount = selfReportAmountDue(order, dto.amount, this.logger);
    const payment = await recordSelfReport(this.prisma, {
      order,
      trackingToken,
      fields: {
        method,
        gatewayTransactionId: dto.transactionReference?.trim() || null,
        amount,
      },
    });
    this.emitSelfReported(order);
    return {
      payment,
      status: 'pending_verification' as const,
      message: 'Payment submitted. It will be confirmed by staff shortly.',
    };
  }

  /**
   * BE-ORD-03: the report is committed; staff screens showing this order
   * refetch it (the order row itself is unchanged by a self-report). A
   * socket failure never fails the report.
   */
  private emitSelfReported(order: { businessId: BusinessId }): void {
    try {
      this.orderGateway.emitOrderUpdated(order.businessId, order);
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for self-report: ${err}`);
    }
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
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const qr = trackingToken
      ? await this.upiQrForToken({
          businessId: restaurant.id,
          trackingToken,
          note,
        })
      : { amount, note };
    assertQrAmount(qr.amount);
    return this.upi.generatePaymentQr(
      restaurant.id,
      Number(qr.amount),
      qr.note,
    );
  }

  /**
   * The amount and note for a QR drawn for a placed order. Ownership before
   * retention: another business's token is a 404 here, never that
   * business's expired-link body.
   */
  private async upiQrForToken({
    businessId,
    trackingToken,
    note,
  }: {
    businessId: BusinessId;
    trackingToken: string;
    note: string | undefined;
  }): Promise<{ amount: number; note: string }> {
    const order = await this.findOrderForToken(trackingToken);
    assertOrderOfBusiness(order, businessId);
    await this.assertTrackingLive(order, new Date());
    return upiQrForOrder(order, note);
  }

  /**
   * Create a Dodo Payments checkout session for an order.
   * Returns { checkoutUrl, sessionId } or null if Dodo not configured.
   */
  async createDodoPaymentSession(trackingToken: string, returnUrl: string) {
    assertGuestReturnUrl(returnUrl);
    if (!this.dodoService.isOrderPaymentConfigured()) {
      return null;
    }

    const order = await this.orderForToken(trackingToken);
    assertDodoOrderOpen(order);
    // OFF-05a: a till order's link is for its invoice; it's paid at the
    // counter (a till may hold offline cash for it not synced yet).
    if (order.orderSource === 'pos') return null;
    assertQrOrderPayable(order);

    const request = dodoCheckoutRequest(order, { trackingToken, returnUrl });
    // A payment is starting (see markPaymentStarted).
    // CH-2b: Dodo charges in its order product's currency; an order in any
    // other currency would be charged the wrong amount. Not offered.
    const dodoCurrency = this.dodoService.orderPaymentCurrency();
    if (request.currency.toUpperCase() !== dodoCurrency) {
      return null;
    }
    const start = await markPaymentStarted(
      this.prisma,
      order.businessId,
      order.id,
      'dodo',
    );
    const checkout = await this.dodoService
      .createOrderPaymentCheckout(request)
      .catch(async (error) => {
        this.logger.error(
          `Dodo checkout creation failed: ${error.message}`,
          error.stack,
        );
        await this.undoPaymentStart(start);
        throw new BadRequestException(
          'Payment checkout unavailable. Please try again.',
        );
      });
    // No checkout was created (Dodo unconfigured meanwhile): nothing to capture.
    if (!checkout) await this.undoPaymentStart(start);
    return checkout;
  }

  /**
   * CH-2b: the Dodo call failed, so the payment never started: clear its
   * in-flight mark (else the guest can't cancel and the sweep skips the
   * order for 30 minutes). A failure here is logged, never thrown over the
   * gateway's error; the mark then just expires.
   */
  private async undoPaymentStart(start: PaymentStart): Promise<void> {
    try {
      await clearPaymentStarted(this.prisma, start);
    } catch (error) {
      this.logger.error(
        `Could not clear the payment start on order ${start.orderId}: ${error}`,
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
