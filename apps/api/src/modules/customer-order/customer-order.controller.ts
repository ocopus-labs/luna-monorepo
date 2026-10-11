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
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  UserSession,
  qrPlaceHourlyLimit,
} from 'src/lib/common';
import { BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CustomerOrderService } from './customer-order.service';
import {
  QR_DEVICE_COOKIE,
  QR_DEVICE_COOKIE_MAX_AGE_MS,
  QR_DEVICE_HEADER,
  resolveQrDevice,
  type QrDevice,
} from 'src/lib/qr-abuse';
import { useSecureCookies } from 'src/lib/common/utils/cookie-security.util';

/**
 * The QR device (BE-OO-27): the first-party `qr_did` cookie, else the web
 * app's `x-device-id` header (its localStorage uuid), else a new id. The
 * cookie is (re)set whenever the request didn't bring it, so the device keeps
 * one id across reloads. Only an HMAC of it is ever stored.
 */
function qrDevice(req: Request, res: Response): QrDevice {
  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[
    QR_DEVICE_COOKIE
  ];
  const device = resolveQrDevice(cookie, req.headers[QR_DEVICE_HEADER]);
  if (cookie !== device.id) {
    res.cookie(QR_DEVICE_COOKIE, device.id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: useSecureCookies(
        process.env.AUTH_BASE_URL || 'http://localhost:3000',
      ),
      maxAge: QR_DEVICE_COOKIE_MAX_AGE_MS,
      path: '/',
    });
  }
  return device;
}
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

@Controller()
@UsePipes(new ValidationPipe({ transform: true }))
export class CustomerOrderController {
  constructor(private readonly customerOrderService: CustomerOrderService) {}

  // ==================== PUBLIC ENDPOINTS (no auth) ====================

  @Get('public/order/:slug')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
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
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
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
    short: { ttl: 2000, limit: 6 },
    medium: { ttl: 60000, limit: 60 },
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
   * The order waits for staff to accept it; the guest pays at the end
   * (qr-ordering-simple-brief).
   */
  @Post('public/order/:slug/place')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 5000, limit: 1 },
    medium: { ttl: 60000, limit: 5 },
    // 20 an hour per IP; QR_PLACE_HOURLY_LIMIT raises it outside production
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
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 60 },
  })
  async getOrderTracking(@Param('trackingToken') trackingToken: string) {
    return this.customerOrderService.getOrderByToken(trackingToken);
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
