import {
  Body,
  Controller,
  Get,
  GoneException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ApiOkResponse } from '@nestjs/swagger';
import { LoyaltyService } from './loyalty.service';
import {
  AdjustPointsDto,
  ConfigureTiersDto,
  CreatePromotionDto,
  LoyaltySettingsResponseDto,
  UpdateLoyaltySettingsDto,
  UpdatePromotionDto,
  LoyaltyOverviewQueryDto,
  ReferralCustomerDto,
} from './dto';
import {
  LoyaltyAdjustResponseDto,
  LoyaltyLeaderboardResponseDto,
  LoyaltyLedgerResponseDto,
  LoyaltyOverviewResponseDto,
  LoyaltyPromotionResponseDto,
  LoyaltyPromotionsResponseDto,
  LoyaltyReferralResponseDto,
  LoyaltyReferralMutationResponseDto,
  LoyaltySummaryResponseDto,
  LoyaltyTierProgressResponseDto,
  LoyaltyTiersResponseDto,
} from './dto/loyalty-response.dto';
import {
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
// From their files: specs that load this module stub 'src/lib/common'.
import { CurrentBusinessUser } from 'src/lib/common/decorators/business-user.decorator';
import {
  rangeForDateStrings,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';

/** SA/FO/OWN/MGR. */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;
/** Who may open a customer's points (they attach customers at the till). */
const MEMBER_READERS = [...MANAGERS, USER_ROLES.STAFF] as const;
/** Programme reads (tiers, promotions): everyone, ACCOUNTANT included. */
const PROGRAMME_READERS = [
  ...MANAGERS,
  USER_ROLES.STAFF,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * Loyalty (customers-brief §3, §5.4, BE-CUS-39): every route has roles, and
 * the whole controller is behind the `loyalty` feature.
 */
@Controller('business/:businessId/loyalty')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('loyalty')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class LoyaltyController {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  @Get('settings')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: LoyaltySettingsResponseDto })
  async getSettings(@Param('businessId') businessId: string) {
    const settings = await this.loyaltyService.getSettings(businessId);
    return { settings };
  }

  @Put('settings')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: LoyaltySettingsResponseDto })
  async updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateLoyaltySettingsDto,
    @Session() session: UserSession,
  ) {
    const settings = await this.loyaltyService.updateSettings(
      businessId,
      dto,
      session.user.id,
    );
    return { settings };
  }

  /** Balance, tier, next tier and expiring points. Never creates an account. */
  @Get('customers/:customerId')
  @ApiOkResponse({ type: LoyaltySummaryResponseDto })
  @BusinessRoles(...MEMBER_READERS)
  async getSummary(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return {
      summary: await this.loyaltyService.getSummary(businessId, customerId),
    };
  }

  @Get('customers/:customerId/transactions')
  @ApiOkResponse({ type: LoyaltyLedgerResponseDto })
  @BusinessRoles(...MEMBER_READERS)
  async getTransactions(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    return this.loyaltyService.getLedger(businessId, customerId, pagination);
  }

  /** The customer's referral code, if one exists (no writes). */
  @Get('customers/:customerId/referral')
  @ApiOkResponse({ type: LoyaltyReferralResponseDto })
  @BusinessRoles(...MEMBER_READERS)
  async getReferral(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return {
      referral: await this.loyaltyService.getReferralCode(
        businessId,
        customerId,
      ),
    };
  }

  /**
   * Removed (BE-CUS-01): points are redeemed on a bill, through the order's
   * `PATCH …/orders/:orderId/loyalty-redemption` (or `loyaltyRedemption` on
   * order create), so they come off a bill and come back on cancel/refund.
   */
  @Post('customers/:customerId/redeem')
  @BusinessRoles(...MEMBER_READERS)
  redeemRemoved(): never {
    throw new GoneException({
      code: 'ENDPOINT_REMOVED',
      message:
        'Points are redeemed on an order: PATCH /business/:businessId/orders/:orderId/loyalty-redemption.',
      replacement:
        'PATCH /api/v1/business/{businessId}/orders/{orderId}/loyalty-redemption',
    });
  }

  @Post('customers/:customerId/adjust')
  @ApiOkResponse({ type: LoyaltyAdjustResponseDto })
  @BusinessRoles(...MANAGERS)
  async adjustPoints(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: AdjustPointsDto,
    @Session() session: UserSession,
  ) {
    const account = await this.loyaltyService.adjustPoints(
      businessId,
      customerId,
      dto.points,
      dto.reason,
      session.user.id,
      dto.idempotencyKey,
    );
    return {
      account: {
        points: account.points,
        lifetimePoints: account.lifetimePoints,
      },
    };
  }

  @Get('leaderboard')
  @ApiOkResponse({ type: LoyaltyLeaderboardResponseDto })
  @BusinessRoles(...MANAGERS)
  async getLeaderboard(
    @Param('businessId') businessId: string,
    @Query('limit') limit?: string,
  ) {
    const pagination = clampPagination(limit);
    const leaderboard = await this.loyaltyService.getLeaderboard(
      businessId,
      pagination.limit,
    );
    return { leaderboard };
  }

  /**
   * The /loyalty figures (server-side): outstanding points and liability,
   * earned / redeemed in the period, the redemption rate, expiring in 30
   * days, weekly bars and members by tier. Top members (names) for M+ only;
   * ACCOUNTANT gets the figures.
   */
  @Get('overview')
  @ApiOkResponse({ type: LoyaltyOverviewResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  async getOverview(
    @Param('businessId') businessId: string,
    @Query() query: LoyaltyOverviewQueryDto,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const program = await this.loyaltyService.getProgram(businessId);
    const range = loyaltyRange(query, program.timezone);
    const role = bu?.role;
    return this.loyaltyService.getOverview(businessId, range, {
      includeTopMembers: role !== USER_ROLES.ACCOUNTANT,
    });
  }

  // ==================== TIERS ====================

  @Put('tiers')
  @ApiOkResponse({ type: LoyaltyTiersResponseDto })
  @BusinessRoles(...MANAGERS)
  async configureTiers(
    @Param('businessId') businessId: string,
    @Body() dto: ConfigureTiersDto,
  ) {
    return {
      tiers: await this.loyaltyService.configureTiers(businessId, dto.tiers),
    };
  }

  @Get('tiers')
  @ApiOkResponse({ type: LoyaltyTiersResponseDto })
  @BusinessRoles(...PROGRAMME_READERS)
  async getTiers(@Param('businessId') businessId: string) {
    return { tiers: await this.loyaltyService.getTiers(businessId) };
  }

  @Get('accounts/:customerId/tier')
  @ApiOkResponse({ type: LoyaltyTierProgressResponseDto })
  @BusinessRoles(...MEMBER_READERS)
  async getAccountTier(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return this.loyaltyService.getAccountTierProgress(businessId, customerId);
  }

  // ==================== REFERRALS ====================

  @Post('referrals')
  @ApiOkResponse({ type: LoyaltyReferralMutationResponseDto })
  @BusinessRoles(...MANAGERS)
  async generateReferral(
    @Param('businessId') businessId: string,
    @Body() dto: ReferralCustomerDto,
  ) {
    const referral = await this.loyaltyService.generateReferralCode(
      businessId,
      dto.customerId,
    );
    return { referral };
  }

  @Post('referrals/:code/complete')
  @ApiOkResponse({ type: LoyaltyReferralMutationResponseDto })
  @BusinessRoles(...MANAGERS)
  async completeReferral(
    @Param('businessId') businessId: string,
    @Param('code') code: string,
    @Body() dto: ReferralCustomerDto,
  ) {
    const referral = await this.loyaltyService.processReferral(
      businessId,
      code,
      dto.customerId,
    );
    return { referral };
  }

  // ==================== PROMOTIONS ====================

  @Post('promotions')
  @ApiOkResponse({ type: LoyaltyPromotionResponseDto })
  @BusinessRoles(...MANAGERS)
  async createPromotion(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePromotionDto,
  ) {
    return {
      promotion: await this.loyaltyService.createPromotion(businessId, dto),
    };
  }

  @Patch('promotions/:id')
  @ApiOkResponse({ type: LoyaltyPromotionResponseDto })
  @BusinessRoles(...MANAGERS)
  async updatePromotion(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePromotionDto,
  ) {
    return {
      promotion: await this.loyaltyService.updatePromotion(businessId, id, dto),
    };
  }

  /** `?all=true`: every promotion with its status; otherwise active ones. */
  @Get('promotions')
  @ApiOkResponse({ type: LoyaltyPromotionsResponseDto })
  @BusinessRoles(...PROGRAMME_READERS)
  async getPromotions(
    @Param('businessId') businessId: string,
    @Query('all') all?: string,
  ) {
    const promotions =
      all === 'true'
        ? await this.loyaltyService.getAllPromotions(businessId)
        : await this.loyaltyService.getPromotions(businessId);
    return { promotions };
  }
}

/** The overview period: `from`..`to` days in the business tz (default this month). */
function loyaltyRange(
  q: LoyaltyOverviewQueryDto,
  timezone: string,
): { from: Date; to: Date } {
  if (q.from && q.to) {
    const r = rangeForDateStrings(q.from, q.to, timezone);
    return { from: r.start, to: r.end };
  }
  // This calendar month in the business timezone.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());
  const [y, m] = today.split('-').map(Number);
  return {
    from: zonedWallClockToUtc(y, m, 1, timezone),
    to: zonedWallClockToUtc(y, m + 1, 1, timezone),
  };
}
