import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { GatewayAttemptService } from './gateway-attempt.service';
import {
  ArmGatewayAttemptDto,
  ClearGatewayAttemptDto,
  GatewayAttemptCheckResponseDto,
  GatewayAttemptClearResponseDto,
  GatewayAttemptResponseDto,
} from './dto/gateway-attempt.dto';

/**
 * BE-POS-06 (Q43): the pending gateway attempt on an order — the "don't
 * charge the customer again" guard, read by every device that opens the
 * order (POS payment panel, order page; PRD 03 POS-FR-45, PRD 04 ORD-FR-23,
 * -72). Attempts are created by our own Stripe create-intent / Razorpay
 * create-order and armed by confirm/verify; these routes read, arm (the
 * client's early report), re-check and, MANAGER+ only, clear with a reason.
 */
@Controller('business/:businessId/orders/:orderId/gateway-attempt')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class GatewayAttemptController {
  constructor(private readonly attempts: GatewayAttemptService) {}

  @Get()
  @ApiOkResponse({ type: GatewayAttemptResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    return this.attempts.get(businessId, orderId);
  }

  @Post('arm')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: GatewayAttemptResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async arm(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: ArmGatewayAttemptDto,
  ) {
    const attempt = await this.attempts.arm(businessId, orderId, dto, {
      strict: true,
    });
    return { attempt };
  }

  @Post('check')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: GatewayAttemptCheckResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @Throttle({
    short: { ttl: 2000, limit: 1 },
    medium: { ttl: 10000, limit: 5 },
  })
  async check(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    return this.attempts.check(businessId, orderId, session.user.id);
  }

  @Post('clear')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: GatewayAttemptClearResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async clear(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: ClearGatewayAttemptDto,
    @Session() session: UserSession,
    @Req() req: { ip?: string; headers: Record<string, string | undefined> },
  ) {
    return this.attempts.clear(
      businessId,
      orderId,
      session.user.id,
      dto.reason,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }
}
