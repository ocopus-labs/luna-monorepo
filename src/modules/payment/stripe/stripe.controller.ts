import {
  Controller,
  Post,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  BadRequestException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { StripeGateway } from '../gateways/stripe.gateway';
import { CreateStripeIntentDto, ConfirmStripePaymentDto } from './dto';

@Controller('business/:businessId/payments/stripe')
@UsePipes(new ValidationPipe({ transform: true }))
export class StripeController {
  constructor(private readonly stripeGateway: StripeGateway) {}

  @Post('create-intent')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.STAFF,
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async createPaymentIntent(
    @Param('businessId') businessId: string,
    @Body() dto: CreateStripeIntentDto,
    @Session() session: UserSession,
  ) {
    const result = await this.stripeGateway.createPaymentIntent({
      amount: dto.amount,
      currency: dto.currency,
      orderId: dto.orderId,
      customerEmail: dto.customerEmail,
      metadata: { businessId },
    });

    return { clientSecret: result.clientSecret, intentId: result.intentId };
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.STAFF,
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async confirmPayment(
    @Body() dto: ConfirmStripePaymentDto,
    @Session() session: UserSession,
  ) {
    const result = await this.stripeGateway.confirmPayment(dto.intentId);
    return { status: result.status };
  }
}
