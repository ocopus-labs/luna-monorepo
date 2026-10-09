import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CouponService } from './coupon.service';
import {
  ArchiveCouponDto,
  CreateCouponDto,
  ListCouponsQueryDto,
  UpdateCouponDto,
} from './dto/coupon.dto';
import {
  ApplicableCouponsResponseDto,
  CouponDeletedResponseDto,
  CouponDetailResponseDto,
  CouponListResponseDto,
  CouponViewDto,
} from './dto/coupon-response.dto';

const MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Coupons (customers-brief §5.5, BE-CUS-25): opt-in through the `coupons`
 * feature. M+ manage; STAFF read the codes the till may apply.
 */
@Controller('business/:businessId/coupons')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('coupons')
export class CouponController {
  constructor(private readonly service: CouponService) {}

  @Get()
  @ApiOkResponse({ type: CouponListResponseDto })
  @BusinessRoles(...MANAGE_ROLES)
  list(
    @Param('businessId') businessId: string,
    @Query() query: ListCouponsQueryDto,
  ) {
    return this.service.list(businessId, { status: query.status });
  }

  /** The POS code picker: live coupons accepted at the till. */
  @Get('applicable')
  @ApiOkResponse({ type: ApplicableCouponsResponseDto })
  @BusinessRoles(...MANAGE_ROLES, USER_ROLES.STAFF)
  async applicable(@Param('businessId') businessId: string) {
    return { coupons: await this.service.listApplicable(businessId) };
  }

  @Get(':id')
  @ApiOkResponse({ type: CouponDetailResponseDto })
  @BusinessRoles(...MANAGE_ROLES)
  get(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.get(businessId, id);
  }

  @Post()
  @ApiOkResponse({ type: CouponViewDto })
  @BusinessRoles(...MANAGE_ROLES)
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCouponDto,
  ) {
    return this.service.create(businessId, dto);
  }

  @Patch(':id')
  @ApiOkResponse({ type: CouponViewDto })
  @BusinessRoles(...MANAGE_ROLES)
  update(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCouponDto,
  ) {
    return this.service.update(businessId, id, dto);
  }

  /** Archive (no new redemptions, history kept) or unarchive. */
  @Post(':id/archive')
  @ApiOkResponse({ type: CouponViewDto })
  @BusinessRoles(...MANAGE_ROLES)
  archive(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ArchiveCouponDto,
  ) {
    return this.service.setArchived(businessId, id, dto.archived);
  }

  /** Only a coupon that was never used; otherwise 409 COUPON_IN_USE. */
  @Delete(':id')
  @ApiOkResponse({ type: CouponDeletedResponseDto })
  @BusinessRoles(...MANAGE_ROLES)
  remove(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.remove(businessId, id);
  }
}
