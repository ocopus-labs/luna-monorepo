import {
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Body,
  Param,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import {
  AllowAnonymous,
  GUEST_THROTTLE,
  Session,
  UserSession,
  guestDeviceTracker,
  GUEST_READ_THROTTLE,
  GUEST_QUOTE_THROTTLE,
  qrPlaceHourlyLimit,
} from 'src/lib/common';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { OnlineOrderService } from './online-order.service';
import {
  OnlineOrderCheckoutDto,
  OnlineQuoteDto,
  PreviewCouponDto,
  UpdateOnlineOrderingSettingsDto,
  OnlineOrderingSettingsResponseDto,
} from './dto';
import {
  AttachOptionalCustomer,
  CheckoutAuthGuard,
  OptionalCustomerAuthGuard,
} from '../customer-auth';
import { OnlineStripeIntentDto } from 'src/modules/payment';
import { DeliveryCheckDto } from 'src/lib/orders/delivery-check.dto';

/** One throttle bucket per guest device at a store (QA P0-2). */
const perGuest = guestDeviceTracker('slug');
/** Guest reads: per device, per IP + store, per IP (QA-7). */
const GUEST_READ = GUEST_READ_THROTTLE;
const GUEST_QUOTE = GUEST_QUOTE_THROTTLE;

@UseInterceptors(GuestContactInterceptor)
@Controller()
@UsePipes(new ValidationPipe({ transform: true }))
export class OnlineOrderController {
  constructor(private readonly onlineOrderService: OnlineOrderService) {}

  // ==================== PUBLIC ENDPOINTS (no auth) ====================

  @Get('order-online/:slug/menu')
  @AllowAnonymous()
  // QA-7: per guest device, per IP + store, per IP (GUEST_THROTTLE).
  @Throttle(GUEST_READ)
  async getOnlineMenu(@Param('slug') slug: string) {
    return this.onlineOrderService.getOnlineMenu(slug);
  }

  @Get('order-online/:slug/config')
  @AllowAnonymous()
  // QA-7: per guest device, per IP + store, per IP (GUEST_THROTTLE).
  @Throttle(GUEST_READ)
  async getOnlineConfig(@Param('slug') slug: string) {
    return this.onlineOrderService.getOnlineConfig(slug);
  }

  // CheckoutAuthGuard routes are @AllowAnonymous only so the global *staff*
  // AuthGuard stands aside (shoppers have no staff session and were 401'd
  // before reaching it). CheckoutAuthGuard still enforces the business's
  // customer-auth / phone-verification settings.
  @Post('order-online/:slug/checkout')
  @UseGuards(CheckoutAuthGuard)
  // CX4: with sign-in at checkout off, a present (verified) session still
  // attaches the order to the account; only this route reads it.
  @AttachOptionalCustomer()
  @AllowAnonymous()
  // QA P0-2: per guest device (3 / 10 s), with per-IP ceilings sized for a
  // carrier NAT (60 / min, 400 / h). Checkout is idempotent on its key.
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.placeBurst.ttl,
      limit: GUEST_THROTTLE.placeBurst.limit,
      getTracker: perGuest,
    },
    medium: {
      ttl: GUEST_THROTTLE.placePerMinute.ttl,
      limit: GUEST_THROTTLE.placePerMinute.limit,
    },
    long: { ttl: 3600000, limit: qrPlaceHourlyLimit() },
  })
  async checkout(
    @Param('slug') slug: string,
    @Body() dto: OnlineOrderCheckoutDto,
    @Req()
    req: {
      endCustomer?: Record<string, unknown>;
      endCustomerOptional?: boolean;
      checkoutSignIn?: 'optional' | 'required';
    },
  ) {
    // CX4: with sign-in at checkout off, a session that is present still
    // attaches the order to the account (CheckoutAuthGuard marks it optional).
    return this.onlineOrderService.checkout(slug, dto, req.endCustomer, {
      optionalSession: req.endCustomerOptional === true,
      signInOptional: req.checkoutSignIn === 'optional',
    });
  }

  /**
   * Price the cart before checkout (BE-02): lines, pricing (tax, discount,
   * delivery fee), coupon, delivery zone, store state and blockers. Writes
   * nothing. Debounced by the client; the throttle allows one quote per
   * keystroke burst.
   */
  @Post('order-online/:slug/quote')
  @HttpCode(200)
  @UseGuards(OptionalCustomerAuthGuard)
  @AllowAnonymous()
  // Debounced at 300 ms by the client, so a few a second at most. Tighter
  // than a raw keystroke rate because a quote also checks a coupon code.
  @Throttle(GUEST_QUOTE)
  async quote(
    @Param('slug') slug: string,
    @Body() dto: OnlineQuoteDto,
    @Req() req: { endCustomer?: Record<string, unknown> },
  ) {
    return this.onlineOrderService.quote(slug, dto, req.endCustomer);
  }

  /**
   * CX5 (plan §12.2): can this pin get a delivery, for how much and when
   * (the address sheet's live check). Writes nothing; never echoes the pin.
   * QA-7: a guest read (5 / 2 s per guest device, 600 / min per IP + store,
   * 1,800 / min per IP); it was 30 / min per IP across every business, which
   * refused guests on one Wi-Fi or carrier NAT.
   */
  @Post('public/business/:slug/delivery/check')
  @HttpCode(200)
  @AllowAnonymous()
  @Throttle(GUEST_READ)
  async checkDelivery(
    @Param('slug') slug: string,
    @Body() dto: DeliveryCheckDto,
  ) {
    return this.onlineOrderService.checkDelivery(slug, dto);
  }

  @Post('order-online/:slug/coupon/preview')
  @UseGuards(OptionalCustomerAuthGuard)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 20 },
  })
  async previewCoupon(
    @Param('slug') slug: string,
    @Body() dto: PreviewCouponDto,
    @Req() req: { endCustomer?: Record<string, unknown> },
  ) {
    return this.onlineOrderService.previewCoupon(slug, dto, req.endCustomer);
  }

  @Post('order-online/:slug/create-payment-intent')
  @UseGuards(CheckoutAuthGuard)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 10 },
  })
  async createPaymentIntent(
    @Param('slug') slug: string,
    @Body() dto: OnlineStripeIntentDto,
  ) {
    // The server charges the order's balance due in the order's currency
    // (CUS-04); a body currency is ignored and a body amount, when sent,
    // must match the balance (CH-1b, the same rule as Razorpay).
    return this.onlineOrderService.createOnlineStripeIntent(slug, dto);
  }

  @Post('order-online/:slug/create-razorpay-order')
  // Inline body type (no DTO class), so documented by hand. The amount is not
  // trusted: the service re-reads the order's balance.
  @ApiBody({
    schema: {
      type: 'object',
      required: ['orderId', 'amount', 'currency'],
      properties: {
        orderId: { type: 'string' },
        amount: { type: 'number' },
        currency: { type: 'string' },
      },
    },
  })
  @UseGuards(CheckoutAuthGuard)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 10 },
  })
  async createRazorpayOrder(
    @Param('slug') slug: string,
    @Body() dto: { orderId: string; amount: number; currency: string },
  ) {
    return this.onlineOrderService.createOnlineRazorpayOrder(slug, dto);
  }

  @Post('order-online/:slug/verify-razorpay-payment')
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'orderId',
        'razorpay_order_id',
        'razorpay_payment_id',
        'razorpay_signature',
      ],
      properties: {
        orderId: { type: 'string' },
        razorpay_order_id: { type: 'string' },
        razorpay_payment_id: { type: 'string' },
        razorpay_signature: { type: 'string' },
      },
    },
  })
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 10 },
  })
  async verifyRazorpayPayment(
    @Param('slug') slug: string,
    @Body()
    dto: {
      orderId: string;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    },
  ) {
    return this.onlineOrderService.verifyOnlineRazorpayPayment(slug, dto);
  }

  // ==================== PROTECTED ENDPOINTS (business owner/manager) ====================

  @Get('business/:businessId/online-ordering/settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: OnlineOrderingSettingsResponseDto })
  async getOnlineOrderingSettings(@Param('businessId') businessId: string) {
    const settings =
      await this.onlineOrderService.getOnlineOrderingSettings(businessId);
    return { settings };
  }

  @Put('business/:businessId/online-ordering/settings')
  // Pricing v3 §3.1: saving needs the plan (STARTER) and the toggle; the
  // GET above stays open so the page can show what the plan would unlock.
  @RequireBusinessFeature('online-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: OnlineOrderingSettingsResponseDto })
  async updateOnlineOrderingSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateOnlineOrderingSettingsDto,
    @Session() session: UserSession,
  ) {
    const settings = await this.onlineOrderService.updateOnlineOrderingSettings(
      businessId,
      dto,
      session.user.id,
    );
    return { settings };
  }
}
