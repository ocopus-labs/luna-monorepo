import { ApiOkResponse } from '@nestjs/swagger';
import {
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Body,
  Param,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  UserSession,
  GUEST_THROTTLE,
  guestDeviceTracker,
  ipAndParamTracker,
  qrPlaceHourlyLimit,
} from 'src/lib/common';
import { BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CustomerOrderService } from './customer-order.service';
import { qrDeviceFromRequest } from 'src/lib/qr-abuse';

/** The QR device (BE-OO-27); see `qrDeviceFromRequest`. */
const qrDevice = qrDeviceFromRequest;
/** One throttle bucket per guest device at a store (QA P0-2). */
const perGuest = guestDeviceTracker('slug');
/** One throttle bucket per tracker (QA P0-2). */
const perTracker = ipAndParamTracker('trackingToken');
import {
  CustomerPlaceOrderDto,
  CustomerPaymentDto,
  CustomerQuoteDto,
  OrderFeedbackDto,
  UpdateOrderingSettingsDto,
  GenerateCustomerPaymentQrDto,
  CreatePaymentCheckoutDto,
  OrderingSettingsResponseDto,
} from './dto';

@UseInterceptors(GuestContactInterceptor)
@Controller()
@UsePipes(new ValidationPipe({ transform: true }))
export class CustomerOrderController {
  constructor(private readonly customerOrderService: CustomerOrderService) {}

  // ==================== PUBLIC ENDPOINTS (no auth) ====================

  @Get('public/order/:slug')
  @AllowAnonymous()
  // QA P0-2: per guest device, with a per-IP ceiling (GUEST_THROTTLE).
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.readBurst.ttl,
      limit: GUEST_THROTTLE.readBurst.limit,
      getTracker: perGuest,
    },
    medium: {
      ttl: GUEST_THROTTLE.readPerMinute.ttl,
      limit: GUEST_THROTTLE.readPerMinute.limit,
    },
  })
  async getPublicBusinessInfo(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query('table') table?: string,
    @Query('t') tableToken?: string,
  ) {
    return this.customerOrderService.getPublicBusinessInfo(
      slug,
      table?.slice(0, 20),
      tableToken?.slice(0, 64),
      qrDevice(req, res),
    );
  }

  @Get('public/order/:slug/menu')
  @AllowAnonymous()
  // QA P0-2: per guest device, with a per-IP ceiling (GUEST_THROTTLE).
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.readBurst.ttl,
      limit: GUEST_THROTTLE.readBurst.limit,
      getTracker: perGuest,
    },
    medium: {
      ttl: GUEST_THROTTLE.readPerMinute.ttl,
      limit: GUEST_THROTTLE.readPerMinute.limit,
    },
  })
  async getPublicMenu(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    qrDevice(req, res);
    return this.customerOrderService.getPublicMenu(slug);
  }

  /** Price a QR cart exactly as place will (BE-02). Writes nothing. */
  @Post('public/order/:slug/quote')
  @HttpCode(200)
  @AllowAnonymous()
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.quoteBurst.ttl,
      limit: GUEST_THROTTLE.quoteBurst.limit,
      getTracker: perGuest,
    },
    medium: {
      ttl: GUEST_THROTTLE.readPerMinute.ttl,
      limit: GUEST_THROTTLE.readPerMinute.limit,
    },
  })
  async quoteCustomerOrder(
    @Param('slug') slug: string,
    @Body() dto: CustomerQuoteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    qrDevice(req, res);
    return this.customerOrderService.quoteCustomerOrder(slug, dto);
  }

  /**
   * Place a QR table order. Device: the `qr_did` cookie (set here when
   * absent) or the `x-device-id` header. QR anti-abuse refusals: 409
   * `TABLE_NOT_SEATED` (BE-OO-25), 400 `TABLE_PIN_REQUIRED` / 400
   * `TABLE_PIN_INVALID` / 429 `TABLE_PIN_LOCKED` (BE-OO-26), 409
   * `TABLE_PENDING_LIMIT`, 429 `QR_DEVICE_LIMIT` / `QR_PHONE_LIMIT`
   * (BE-OO-27), 403 `QR_ORDERING_BLOCKED`, 409 `TABLE_QR_PAUSED` (BE-OO-29).
   * The order waits for staff to accept it, unless staff already accepted
   * this table's party (QA P2-10, `ordering.qrSkipApprovalAfterAccept`);
   * the guest pays at the end (qr-ordering-simple-brief).
   *
   * Throttled per guest device (3 / 10 s) with a per-IP ceiling (60 / min,
   * 400 / h) so diners on one Wi-Fi don't block each other (QA P0-2,
   * `GUEST_THROTTLE`); the table, device and phone caps above do the rest.
   */
  @Post('public/order/:slug/place')
  @AllowAnonymous()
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
    // 400 an hour per IP; QR_PLACE_HOURLY_LIMIT raises it outside production
    // only, for local e2e runs.
    long: { ttl: 3600000, limit: qrPlaceHourlyLimit() },
  })
  async placeCustomerOrder(
    @Param('slug') slug: string,
    @Body() dto: CustomerPlaceOrderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.customerOrderService.placeCustomerOrder(
      slug,
      dto,
      qrDevice(req, res),
    );
  }

  @Get('public/order/track/:trackingToken')
  @AllowAnonymous()
  // QA P0-2: per tracker (a guest polling their own order), with a per-IP
  // ceiling every tracker on one Wi-Fi shares.
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.trackBurst.ttl,
      limit: GUEST_THROTTLE.trackBurst.limit,
      getTracker: perTracker,
    },
    // The global medium tier (100 / 10 s per IP) still applies.
    long: {
      ttl: GUEST_THROTTLE.trackPerMinute.ttl,
      limit: GUEST_THROTTLE.trackPerMinute.limit,
    },
  })
  async getOrderTracking(@Param('trackingToken') trackingToken: string) {
    return this.customerOrderService.getOrderByToken(trackingToken);
  }

  /**
   * The printable receipt / tax invoice for the print page (CX4,
   * `/track/<token>/receipt`): stored server figures only, no guest
   * contact details. The token is the only credential, as for the tracker.
   */
  @Get('public/order/track/:trackingToken/receipt')
  @AllowAnonymous()
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.trackBurst.ttl,
      limit: GUEST_THROTTLE.trackBurst.limit,
      getTracker: perTracker,
    },
    long: { ttl: 60000, limit: 10, getTracker: perTracker },
  })
  async getOrderReceipt(@Param('trackingToken') trackingToken: string) {
    return this.customerOrderService.getReceiptByToken(trackingToken);
  }

  /**
   * The customer cancels their own order while it is unpaid and the
   * restaurant hasn't accepted it (Q3, CUS-13c). 409 `ORDER_NOT_CANCELLABLE`
   * otherwise. Returns the updated tracking view.
   */
  @Post('public/order/track/:trackingToken/cancel')
  @HttpCode(200)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 5000, limit: 2 },
    medium: { ttl: 60000, limit: 5 },
  })
  async cancelOrder(@Param('trackingToken') trackingToken: string) {
    return this.customerOrderService.cancelByCustomer(trackingToken);
  }

  /**
   * "I've paid" on an online order: a pending payment staff confirm. 409
   * `SELF_REPORT_NOT_AVAILABLE` for a table-QR order, which is paid to staff
   * at the end (BE-QR-03).
   */
  @Post('public/order/track/:trackingToken/payment')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 5000, limit: 1 },
    medium: { ttl: 60000, limit: 5 },
  })
  async createCustomerPayment(
    @Param('trackingToken') trackingToken: string,
    @Body() dto: CustomerPaymentDto,
  ) {
    return this.customerOrderService.createCustomerPayment(trackingToken, dto);
  }

  @Post('public/order/:slug/payment-qr')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 3000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  async generatePaymentQr(
    @Param('slug') slug: string,
    @Body() dto: GenerateCustomerPaymentQrDto,
  ) {
    return this.customerOrderService.generatePublicPaymentQr(
      slug,
      dto.amount,
      dto.note,
      dto.trackingToken,
    );
  }

  @Post('public/order/pay/:trackingToken/checkout')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 5000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  async createPaymentCheckout(
    @Param('trackingToken') trackingToken: string,
    @Body() dto: CreatePaymentCheckoutDto,
  ) {
    const result = await this.customerOrderService.createDodoPaymentSession(
      trackingToken,
      dto.returnUrl,
    );

    if (!result) {
      return { checkoutUrl: null, message: 'Online payment not available' };
    }

    return {
      checkoutUrl: result.checkoutUrl,
      sessionId: result.sessionId,
    };
  }

  @Post('public/order/track/:trackingToken/feedback')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 5000, limit: 1 },
    medium: { ttl: 60000, limit: 3 },
  })
  async submitFeedback(
    @Param('trackingToken') trackingToken: string,
    @Body() body: OrderFeedbackDto,
  ) {
    return this.customerOrderService.submitFeedback(trackingToken, body);
  }

  // ==================== PROTECTED ENDPOINTS (business owner/manager) ====================

  @Get('business/:businessId/ordering/settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: OrderingSettingsResponseDto })
  async getOrderingSettings(@Param('businessId') businessId: string) {
    const settings =
      await this.customerOrderService.getOrderingSettings(businessId);
    return { settings };
  }

  @Put('business/:businessId/ordering/settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: OrderingSettingsResponseDto })
  async updateOrderingSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateOrderingSettingsDto,
    @Session() session: UserSession,
  ) {
    const settings = await this.customerOrderService.updateOrderingSettings(
      businessId,
      dto,
      session.user.id,
    );
    return { settings };
  }
}
