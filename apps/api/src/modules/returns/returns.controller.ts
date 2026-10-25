import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';
import { ReturnsService } from './returns.service';
import {
  CreateReturnDto,
  CreateReturnResponseDto,
  ListReturnsQueryDto,
  QuoteReturnDto,
  ReturnQuoteResponseDto,
  ReturnableOrderResponseDto,
  ReturnCreditResponseDto,
  SalesReturnDto,
  SalesReturnListResponseDto,
} from './dto';

/**
 * ORD-4 line returns. MANAGER+, like refunds; RX-19: STAFF may also find a
 * bill's returnable lines, quote and make a return worth up to the business's
 * `settings.staffReturnLimit` (0 = none), checked by the service on the
 * server-priced value under the order lock. The list and detail stay MANAGER+.
 */
const STAFF_RETURN_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
];

@Controller('business/:businessId/returns')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  /**
   * Return lines of a paid order. The value is computed by the server from
   * the order's stored pricing and refunded over the bill's payments
   * (largest first), one GST credit note per payment touched.
   */
  @Post()
  @BusinessRoles(...STAFF_RETURN_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CreateReturnResponseDto })
  @Throttle({
    short: { ttl: 2000, limit: 2 },
    medium: { ttl: 10000, limit: 6 },
  })
  createReturn(
    @Param('businessId') businessId: string,
    @Body() dto: CreateReturnDto,
    @Session() session: UserSession,
    @Req()
    req: {
      ip?: string;
      headers: Record<string, unknown>;
      businessUser?: { role?: string };
    },
  ) {
    return this.returns.createReturn(
      businessId,
      session.user.id,
      dto,
      {
        ipAddress: req.ip,
        userAgent:
          typeof req.headers['user-agent'] === 'string'
            ? req.headers['user-agent']
            : undefined,
      },
      { role: req.businessUser?.role },
    );
  }

  /**
   * What these lines would be worth if returned now, priced as `POST
   * …/returns` prices them, with nothing written: the return sheet's
   * preview. The return is priced again under the order lock.
   */
  @Post('quote')
  @BusinessRoles(...STAFF_RETURN_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReturnQuoteResponseDto })
  @Throttle({
    short: { ttl: 1000, limit: 5 },
    medium: { ttl: 10000, limit: 30 },
  })
  quoteReturn(
    @Param('businessId') businessId: string,
    @Body() dto: QuoteReturnDto,
  ) {
    return this.returns.quoteReturn(businessId, dto);
  }

  @Get()
  @ApiOkResponse({ type: SalesReturnListResponseDto })
  listReturns(
    @Param('businessId') businessId: string,
    @Query() q: ListReturnsQueryDto,
  ) {
    return this.returns.listReturns(businessId, q);
  }

  /** The order's lines with what can still come back, valued by the server. */
  @Get('returnable/:orderId')
  @BusinessRoles(...STAFF_RETURN_ROLES)
  @ApiOkResponse({ type: ReturnableOrderResponseDto })
  getReturnable(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    return this.returns.getReturnable(businessId, orderId);
  }

  /**
   * ORD-5: a return credit's balance for the till (STAFF too: they take it as
   * a payment). This business only.
   */
  @Get('credits/:creditId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @ApiOkResponse({ type: ReturnCreditResponseDto })
  getCredit(
    @Param('businessId') businessId: string,
    @Param('creditId') creditId: string,
    @Req() req: { businessUser?: { role?: string } },
  ) {
    // STAFF get the balance the till needs, not other bills' spends.
    return this.returns.getCredit(businessId, creditId, {
      withRedemptions: canSeeRevenue(req.businessUser?.role),
    });
  }

  @Get(':returnId')
  @ApiOkResponse({ type: SalesReturnDto })
  getReturn(
    @Param('businessId') businessId: string,
    @Param('returnId') returnId: string,
  ) {
    return this.returns.getReturn(businessId, returnId);
  }
}
