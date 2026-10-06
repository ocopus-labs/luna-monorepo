import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CouponService } from './coupon.service';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';

const MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

@Controller('business/:businessId/coupons')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class CouponController {
  constructor(private readonly service: CouponService) {}

  @Get()
  @BusinessRoles(...MANAGE_ROLES)
  list(@Param('businessId') businessId: string) {
    return this.service.list(businessId);
  }

  @Post()
  @BusinessRoles(...MANAGE_ROLES)
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCouponDto,
  ) {
    return this.service.create(businessId, dto);
  }

  @Patch(':id')
  @BusinessRoles(...MANAGE_ROLES)
  update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateCouponDto,
  ) {
    return this.service.update(businessId, id, dto);
  }

  @Delete(':id')
  @BusinessRoles(...MANAGE_ROLES)
  remove(@Param('businessId') businessId: string, @Param('id') id: string) {
    return this.service.remove(businessId, id);
  }
}
