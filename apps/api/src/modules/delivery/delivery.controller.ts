import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import {
  CreateDriverDto,
  UpdateDriverDto,
  CreateZoneDto,
  AssignDeliveryDto,
  UpdateDeliveryStatusDto,
} from './dto';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/delivery')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('delivery')
export class DeliveryController {
  constructor(
    private readonly deliveryService: DeliveryService,
    private readonly deliveryZoneService: DeliveryZoneService,
  ) {}

  // ==================== DRIVER ENDPOINTS ====================

  @Post('drivers')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createDriver(
    @Param('businessId') businessId: string,
    @Body() dto: CreateDriverDto,
  ) {
    const driver = await this.deliveryService.createDriver(businessId, dto);
    return { message: 'Driver created successfully', driver };
  }

  @Get('drivers')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getDrivers(
    @Param('businessId') businessId: string,
    @Query('status') status?: string,
  ) {
    const drivers = await this.deliveryService.getDrivers(businessId, status);
    return { drivers };
  }

  @Patch('drivers/:id')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateDriver(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateDriverDto,
  ) {
    const driver = await this.deliveryService.updateDriver(businessId, id, dto);
    return { message: 'Driver updated successfully', driver };
  }

  // ==================== ZONE ENDPOINTS ====================

  @Post('zones')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createZone(
    @Param('businessId') businessId: string,
    @Body() dto: CreateZoneDto,
  ) {
    const zone = await this.deliveryZoneService.createZone(businessId, dto);
    return { message: 'Delivery zone created successfully', zone };
  }

  @Get('zones')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getZones(@Param('businessId') businessId: string) {
    const zones = await this.deliveryZoneService.getZones(businessId);
    return { zones };
  }

  @Patch('zones/:id')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateZone(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: CreateZoneDto,
  ) {
    const zone = await this.deliveryZoneService.updateZone(businessId, id, dto);
    return { message: 'Delivery zone updated successfully', zone };
  }

  // ==================== DELIVERY ENDPOINTS ====================

  @Post('assign')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async assignDelivery(
    @Param('businessId') businessId: string,
    @Body() dto: AssignDeliveryDto,
  ) {
    const delivery = await this.deliveryService.assignDelivery(
      businessId,
      dto.orderId,
      dto.driverId,
    );
    return { message: 'Delivery assigned successfully', delivery };
  }

  @Patch(':id/status')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async updateDeliveryStatus(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateDeliveryStatusDto,
  ) {
    const delivery = await this.deliveryService.updateDeliveryStatus(
      businessId,
      id,
      dto.status,
    );
    return { message: 'Delivery status updated successfully', delivery };
  }

  @Get('active')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getActiveDeliveries(@Param('businessId') businessId: string) {
    const deliveries =
      await this.deliveryService.getActiveDeliveries(businessId);
    return { deliveries };
  }
}
