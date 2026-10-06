import {
  Controller,
  Post,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  BadRequestException,
  NotFoundException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { roundMoney } from 'src/lib/payments';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { StripeGateway } from '../gateways/stripe.gateway';
import { StripeSettlementService } from './stripe-settlement.service';
import { CreateStripeIntentDto, ConfirmStripePaymentDto } from './dto';

/**
 * POS card collection through the business's own Stripe account (ORD-31).
 *
 * create-intent: the order is resolved inside the tenant and the amount is
 * capped at the server balance due (major units in, minor units to Stripe);
 * the intent carries `metadata.orderId/businessId/source=pos`.
 *
 * confirm: settles the intent server-side through StripeSettlementService —
 * the same routine as the webhook, idempotent on the intent id — so the
 * Payment row reflects what Stripe actually received. The POS must not record
 * a second manual payment for it.
 */
@Controller('business/:businessId/payments/stripe')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class StripeController {
  constructor(
    private readonly stripeGateway: StripeGateway,
    private readonly prisma: PrismaService,
    private readonly settlement: StripeSettlementService,
  ) {}

  @Post('create-intent')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async createPaymentIntent(
    @Param('businessId') businessId: string,
    @Body() dto: CreateStripeIntentDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, restaurantId: businessId, deletedAt: null },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'cancelled') {
      throw new BadRequestException('Cannot take payment on a cancelled order');
    }
    if (order.paymentStatus === 'paid') {
      throw new BadRequestException('Order is already fully paid');
    }

    const balanceDue = roundMoney(Number(order.balanceDue));
    const amount = roundMoney(dto.amount ?? balanceDue);
    if (!(amount > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }
    if (amount > balanceDue + 0.001) {
      throw new BadRequestException(
        `Payment amount (${amount}) exceeds balance due (${balanceDue})`,
      );
    }

    const result = await this.stripeGateway.createPaymentIntentForBusiness(
      businessId,
      {
        amount: Math.round(amount * 100),
        currency: order.currency || 'INR',
        orderId: order.id,
        customerEmail: dto.customerEmail,
        metadata: { source: 'pos', orderNumber: order.orderNumber },
      },
    );

    return {
      clientSecret: result.clientSecret,
      intentId: result.intentId,
      amount,
      currency: order.currency || 'INR',
    };
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async confirmPayment(
    @Param('businessId') businessId: string,
    @Body() dto: ConfirmStripePaymentDto,
    @Session() session: UserSession,
  ) {
    const result = await this.settlement.settle(businessId, {
      paymentIntentId: dto.intentId,
      expectedOrderId: dto.orderId,
      source: 'confirm',
      processedBy: session?.user?.id ?? null,
    });
    return { status: 'succeeded', ...result, recorded: true };
  }
}
