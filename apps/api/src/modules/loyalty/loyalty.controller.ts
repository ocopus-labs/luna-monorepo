import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { LoyaltyService } from './loyalty.service';
import {
  UpdateLoyaltySettingsDto,
  RedeemPointsDto,
  AdjustPointsDto,
  ConfigureTiersDto,
  CreatePromotionDto,
  LoyaltySettingsResponseDto,
} from './dto';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/loyalty')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('loyalty')
export class LoyaltyController {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  @Get('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: LoyaltySettingsResponseDto })
  async getSettings(@Param('businessId') businessId: string) {
    const settings = await this.loyaltyService.getSettings(businessId);
    return { settings };
  }

  @Put('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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

  @Get('customers/:customerId')
  async getAccount(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
  ) {
    const account = await this.loyaltyService.getAccount(
      businessId,
      customerId,
    );
    return { account };
  }

  @Get('customers/:customerId/transactions')
  async getTransactions(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    const result = await this.loyaltyService.getAccountWithTransactions(
      businessId,
      customerId,
      {
        limit: pagination.limit,
        offset: pagination.offset,
      },
    );
    return {
      account: result.account,
      transactions: result.transactions,
      total: result.total,
    };
  }

  @Post('customers/:customerId/redeem')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async redeemPoints(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
    @Body() dto: RedeemPointsDto,
  ) {
    return this.loyaltyService.redeemPoints(businessId, customerId, dto.points);
  }

  @Post('customers/:customerId/adjust')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async adjustPoints(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
    @Body() dto: AdjustPointsDto,
    @Session() session: UserSession,
  ) {
    const account = await this.loyaltyService.adjustPoints(
      businessId,
      customerId,
      dto.points,
      dto.reason,
      session.user.id,
    );
    return { account };
  }

  @Get('leaderboard')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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

  // ==================== TIER ENDPOINTS ====================

  @Post('tiers')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async configureTiers(
    @Param('businessId') businessId: string,
    @Body() dto: ConfigureTiersDto,
  ) {
    const tiers = await this.loyaltyService.configureTiers(
      businessId,
      dto.tiers,
    );
    return { tiers };
  }

  @Get('tiers')
  async getTiers(@Param('businessId') businessId: string) {
    const tiers = await this.loyaltyService.getTiers(businessId);
    return { tiers };
  }

  @Get('accounts/:customerId/tier')
  async getAccountTier(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
  ) {
    const progress = await this.loyaltyService.getAccountTierProgress(
      businessId,
      customerId,
    );
    return progress;
  }

  // ==================== REFERRAL ENDPOINTS ====================

  @Post('referrals')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateReferral(
    @Param('businessId') businessId: string,
    @Body('customerId') customerId: string,
  ) {
    const referral = await this.loyaltyService.generateReferralCode(
      businessId,
      customerId,
    );
    return { referral };
  }

  @Post('referrals/:code/complete')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async completeReferral(
    @Param('businessId') businessId: string,
    @Param('code') code: string,
    @Body('customerId') customerId: string,
  ) {
    const referral = await this.loyaltyService.processReferral(
      businessId,
      code,
      customerId,
    );
    return { referral };
  }

  // ==================== PROMOTION ENDPOINTS ====================

  @Post('promotions')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createPromotion(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePromotionDto,
  ) {
    const promotion = await this.loyaltyService.createPromotion(
      businessId,
      dto,
    );
    return { promotion };
  }

  @Get('promotions')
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
