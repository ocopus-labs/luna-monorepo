import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { RZP_BILLING_GATEWAY, type BillingGatewayV2 } from '../billing-gateway';
import {
  FAKE_RZP_ADVANCES,
  FakeRazorpayGateway,
  type FakeRzpAdvance,
} from './fake-razorpay-gateway';

export class FakeAdvanceDto {
  @IsString()
  @MaxLength(64)
  businessId: string;

  @ApiProperty({ enum: FAKE_RZP_ADVANCES })
  @IsIn(FAKE_RZP_ADVANCES)
  to: FakeRzpAdvance;
}

/**
 * `POST /api/v1/__test__/billing/advance` (§13.3): e2e time travel for the
 * fake Razorpay gateway — a renewal, the trial-conversion start, a failed
 * debit, a halt, a recovery, a customer pause or cancel. It exists only
 * while the fake is the gateway (`BILLING_GATEWAY=fake`, which production
 * refuses at boot); otherwise it is a 404.
 */
@Controller('__test__/billing')
@AllowAnonymous()
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class RzpFakeAdvanceController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(RZP_BILLING_GATEWAY)
    private readonly gateway?: BillingGatewayV2 | null,
  ) {}

  @Post('advance')
  @HttpCode(HttpStatus.OK)
  async advance(@Body() dto: FakeAdvanceDto) {
    const fake = this.gateway;
    if (
      !(fake instanceof FakeRazorpayGateway) ||
      process.env.NODE_ENV === 'production'
    ) {
      throw new NotFoundException();
    }
    const row = await this.prisma.subscription.findFirst({
      where: {
        restaurantId: dto.businessId,
        OR: [
          { razorpaySubscriptionId: { not: null } },
          { pendingRzpSubscriptionId: { not: null } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { razorpaySubscriptionId: true, pendingRzpSubscriptionId: true },
    });
    const subId = row?.razorpaySubscriptionId ?? row?.pendingRzpSubscriptionId;
    if (!subId)
      throw new NotFoundException('No Razorpay subscription for that business');
    const sub = await fake.advance(subId, dto.to);
    return { subscriptionId: sub.id, status: sub.status };
  }
}
