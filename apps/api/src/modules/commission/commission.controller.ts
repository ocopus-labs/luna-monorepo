import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  Session,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CommissionService } from './commission.service';
import {
  CommissionPeriodDto,
  SetCategoryCommissionDto,
  SetStaffCommissionDto,
} from './dto';

/**
 * Payroll, so the floor is higher than the rest of the salon surface: STAFF is
 * absent. A stylist must not be able to read what their colleagues earn, and
 * the class-level decorator is what makes that the default — a route added here
 * without its own `@BusinessRoles` inherits the restriction rather than
 * inheriting nothing, which is how `CustomerController` came to leak PII.
 *
 * ACCOUNTANT is in: paying people is the job.
 */
const PAYROLL_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/** Setting the rates is an owner's decision, not a manager's. */
const RATE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
] as const;

@Controller('business/:businessId/commissions')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
// RX-20: commerce, not the salon pack: a shop's salespeople earn too, so the
// gate is the team feature every business type has (was `appointments`).
@RequireBusinessFeature('team')
@BusinessRoles(...PAYROLL_ROLES)
export class CommissionController {
  constructor(private readonly service: CommissionService) {}

  /** Everyone's earnings over a pay period. */
  @Get()
  report(
    @Param('businessId') businessId: string,
    @Query() query: CommissionPeriodDto,
  ) {
    return this.service.report(
      businessId,
      new Date(query.from),
      new Date(query.to),
    );
  }

  /** One member's individual lines — the payslip behind the report figure. */
  @Get('staff/:businessUserId')
  statement(
    @Param('businessId') businessId: string,
    @Param('businessUserId') businessUserId: string,
    @Query() query: CommissionPeriodDto,
  ) {
    return this.service.statement(
      businessId,
      businessUserId,
      new Date(query.from),
      new Date(query.to),
    );
  }

  /**
   * Set or clear a member's default rate. `PUT`, not `PATCH`: the pair of
   * fields is replaced wholesale, and `commissionType: null` is a removal
   * rather than an omission.
   */
  @Put('staff/:businessUserId/rate')
  @BusinessRoles(...RATE_ROLES)
  setRate(
    @Param('businessId') businessId: string,
    @Param('businessUserId') businessUserId: string,
    @Body() dto: SetStaffCommissionDto,
    @Session() session: UserSession,
  ) {
    return this.service.setRate(
      businessId,
      session.user.id,
      businessUserId,
      dto,
    );
  }

  /** RX-20: this outlet's category rates (retail rules). */
  @Get('categories')
  categoryRates(@Param('businessId') businessId: string) {
    return this.service.categoryRates(businessId);
  }

  /**
   * RX-20: set or clear a category's rate in this outlet. `PUT` with
   * `commissionType: null` removes it. Owner only, like a member's rate.
   */
  @Put('categories/:categoryId/rate')
  @BusinessRoles(...RATE_ROLES)
  setCategoryRate(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: SetCategoryCommissionDto,
    @Session() session: UserSession,
  ) {
    return this.service.setCategoryRate(
      businessId,
      session.user.id,
      categoryId,
      dto,
    );
  }
}
