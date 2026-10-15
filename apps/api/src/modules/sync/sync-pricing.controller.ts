import { ApiOkResponse } from '@nestjs/swagger';
import { Controller, Get, Header, Param } from '@nestjs/common';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { OrderService } from 'src/modules/order/order.service';
import { OfflinePricingKitDto } from './dto';

/**
 * The offline pricing kit (OFF-04, offline-write-brief §3.8): fetched by a
 * shared till while online, with its grant, so a bill it takes offline is
 * estimated the way the server will price it. Same roles and feature as the
 * sync endpoint. Tax settings, not money: no totals, no customers.
 */
@Controller('business/:businessId/sync/pricing')
export class SyncPricingController {
  constructor(private readonly orders: OrderService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @BusinessRoles(
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @RequireBusinessFeature('pos')
  @ApiOkResponse({ type: OfflinePricingKitDto })
  pricing(
    @Param('businessId') businessId: string,
  ): Promise<OfflinePricingKitDto> {
    return this.orders.offlinePricingKit(businessId);
  }
}
