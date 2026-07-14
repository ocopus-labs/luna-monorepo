import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous, Session, UserSession } from 'src/lib/common';
import { BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { OnlineOrderService } from './online-order.service';
import {
  OnlineOrderCheckoutDto,
  PreviewCouponDto,
  UpdateOnlineOrderingSettingsDto,
} from './dto';
import { CheckoutAuthGuard, OptionalCustomerAuthGuard } from '../customer-auth';

@Controller()
@UsePipes(new ValidationPipe({ transform: true }))
export class OnlineOrderController {
  constructor(private readonly onlineOrderService: OnlineOrderService) {}

  // ==================== PUBLIC ENDPOINTS (no auth) ====================

  @Get('order-online/:slug/menu')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
  })
  async getOnlineMenu(@Param('slug') slug: string) {
    return this.onlineOrderService.getOnlineMenu(slug);
  }

  @Get('order-online/:slug/config')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
  })
  async getOnlineConfig(@Param('slug') slug: string) {
    return this.onlineOrderService.getOnlineConfig(slug);
  }

  @Post('order-online/:slug/checkout')
  @UseGuards(CheckoutAuthGuard)
  @Throttle({
    short: { ttl: 5000, limit: 1 },
    medium: { ttl: 60000, limit: 5 },
    long: { ttl: 3600000, limit: 20 },
  })
  async checkout(
    @Param('slug') slug: string,
    @Body() dto: OnlineOrderCheckoutDto,
    @Req() req: { endCustomer?: Record<string, unknown> },
  ) {
    return this.onlineOrderService.checkout(slug, dto, req.endCustomer);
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
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 10 },
  })
  async createPaymentIntent(
    @Param('slug') slug: string,
    @Body()
    dto: {
      orderId: string;
      amount: number;
      currency: string;
      customerEmail?: string;
    },
  ) {
    return this.onlineOrderService.createOnlineStripeIntent(slug, dto);
  }

  @Post('order-online/:slug/create-razorpay-order')
  @UseGuards(CheckoutAuthGuard)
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
  async getOnlineOrderingSettings(@Param('businessId') businessId: string) {
    const settings =
      await this.onlineOrderService.getOnlineOrderingSettings(businessId);
    return { settings };
  }

  @Put('business/:businessId/online-ordering/settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
