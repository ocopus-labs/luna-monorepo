import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  Session,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PromotionService } from './promotion.service';
import {
  CreateSchemeDto,
  OfferReportQueryDto,
  OfferReportResponseDto,
  SchemeListResponseDto,
  SchemeResponseDto,
  UpdateSchemeDto,
} from './dto';

/** Reading the schemes: managers up and the accountant. */
const READ_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/** Schemes change prices: owners and managers set them, never STAFF. */
const WRITE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * RX-21: Settings › Promotions. An outlet's own schemes, plus (read-only)
 * the ones its brand sets. Gated by the `promotions` feature (GROWTH). The
 * till never calls this: it gets schemes priced by the quote and, offline,
 * in the pricing kit.
 */
@Controller('business/:businessId/promotions')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('promotions')
@BusinessRoles(...READ_ROLES)
export class PromotionController {
  constructor(private readonly service: PromotionService) {}

  @Get()
  @ApiOkResponse({ type: SchemeListResponseDto })
  async list(@Param('businessId') businessId: string) {
    return { promotions: await this.service.listForBusiness(businessId) };
  }

  /**
   * RX-22: the offers report (each scheme's bills, units, discount and
   * sales over a period of the business's days, per currency). Same
   * readers as the list: managers up and the accountant.
   */
  @Get('report')
  @ApiOkResponse({ type: OfferReportResponseDto })
  async report(
    @Param('businessId') businessId: string,
    @Query() query: OfferReportQueryDto,
  ) {
    return { report: await this.service.reportForBusiness(businessId, query) };
  }

  @Post()
  @BusinessRoles(...WRITE_ROLES)
  @ApiCreatedResponse({ type: SchemeResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSchemeDto,
    @Session() session: UserSession,
  ) {
    return {
      promotion: await this.service.createForBusiness(
        businessId,
        dto,
        session.user.id,
      ),
    };
  }

  @Patch(':id')
  @BusinessRoles(...WRITE_ROLES)
  @ApiOkResponse({ type: SchemeResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSchemeDto,
    @Session() session: UserSession,
  ) {
    return {
      promotion: await this.service.updateForBusiness(
        businessId,
        id,
        dto,
        session.user.id,
      ),
    };
  }

  /** Archive (gone for good; past orders keep what they were charged). */
  @Delete(':id')
  @BusinessRoles(...WRITE_ROLES)
  @HttpCode(HttpStatus.NO_CONTENT)
  async archive(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.service.archiveForBusiness(businessId, id, session.user.id);
  }
}
