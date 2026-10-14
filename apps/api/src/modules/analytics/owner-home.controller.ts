import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, RequirePermission } from 'src/lib/common';
import { PERMISSIONS, USER_ROLES } from 'src/lib/auth/roles.constants';
import { OwnerHomeTodayDto } from './dto/owner-home.dto';
import { OwnerHomeService } from './owner-home.service';

/**
 * Owner home (NAT-08, native-apps-brief §2.2). The money on this screen is
 * for owners and managers only, enforced here: STAFF and ACCOUNTANT get 403
 * `ROLE_REQUIRED`, and a manager whose `analytics:view` was revoked gets
 * 403 `PERMISSION_REQUIRED`. Not feature-gated: the figures are the core
 * analytics every business has. Uncached.
 */
@Controller('business/:businessId/owner-home')
export class OwnerHomeController {
  constructor(private readonly ownerHome: OwnerHomeService) {}

  @Get('today')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @RequirePermission(PERMISSIONS.ANALYTICS.VIEW)
  @ApiOkResponse({ type: OwnerHomeTodayDto })
  today(@Param('businessId') businessId: string): Promise<OwnerHomeTodayDto> {
    return this.ownerHome.today(businessId);
  }
}
