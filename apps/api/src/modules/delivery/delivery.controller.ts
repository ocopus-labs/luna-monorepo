import {
  Controller,
  Post,
  Get,
  Patch,
  Put,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import {
  CreateDriverDto,
  UpdateDriverDto,
  CreateZoneDto,
  AssignDeliveryDto,
  RetryDeliveryDto,
  UpdateDeliveryStatusDto,
  ReassignDeliveryDto,
  ReplaceDeliveryBandsDto,
  DriversQueryDto,
  DeliveryBoardResponseDto,
  RiderLinkResponseDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
// From their files: specs that load this module stub 'src/lib/common'.
import { CurrentBusinessUser } from 'src/lib/common/decorators/business-user.decorator';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import {
  presentDeliveryBoard,
  presentDeliveryBoardItem,
  withoutStaffBalance,
} from './delivery-board-view';

const MANAGER_UP = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

const STAFF_UP = [...MANAGER_UP, USER_ROLES.STAFF] as const;

@Controller('business/:businessId/delivery')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('delivery')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class DeliveryController {
  constructor(
    private readonly deliveryService: DeliveryService,
    private readonly deliveryZoneService: DeliveryZoneService,
  ) {}

  // ==================== DRIVER ENDPOINTS ====================

  @Post('drivers')
  @BusinessRoles(...MANAGER_UP)
  async createDriver(
    @Param('businessId') businessId: string,
    @Body() dto: CreateDriverDto,
  ) {
    const driver = await this.deliveryService.createDriver(businessId, dto);
    return { message: 'Driver created successfully', driver };
  }

  @Get('drivers')
  @BusinessRoles(...STAFF_UP)
  async getDrivers(
    @Param('businessId') businessId: string,
    @Query() query: DriversQueryDto,
  ) {
    const drivers = await this.deliveryService.getDrivers(
      businessId,
      query.status,
    );
    return { drivers };
  }

  @Patch('drivers/:id')
  @BusinessRoles(...MANAGER_UP)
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
  @BusinessRoles(...MANAGER_UP)
  async createZone(
    @Param('businessId') businessId: string,
    @Body() dto: CreateZoneDto,
  ) {
    const zone = await this.deliveryZoneService.createZone(businessId, dto);
    return { message: 'Delivery zone created successfully', zone };
  }

  @Get('zones')
  @BusinessRoles(...STAFF_UP)
  async getZones(@Param('businessId') businessId: string) {
    const zones = await this.deliveryZoneService.getZones(businessId);
    return { zones };
  }

  @Patch('zones/:id')
  @BusinessRoles(...MANAGER_UP)
  async updateZone(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: CreateZoneDto,
  ) {
    const zone = await this.deliveryZoneService.updateZone(businessId, id, dto);
    return { message: 'Delivery zone updated successfully', zone };
  }

  // ==================== DISTANCE BANDS (CX5) ====================

  @Get('bands')
  @BusinessRoles(...STAFF_UP)
  async getBands(@Param('businessId') businessId: string) {
    const bands = await this.deliveryZoneService.getBands(businessId);
    return { bands };
  }

  /** The whole list, nearest first (≤ 6); MANAGER+. */
  @Put('bands')
  @BusinessRoles(...MANAGER_UP)
  async replaceBands(
    @Param('businessId') businessId: string,
    @Body() dto: ReplaceDeliveryBandsDto,
    @Session() session: UserSession,
  ) {
    const bands = await this.deliveryZoneService.replaceBands(
      businessId,
      dto.bands,
      session?.user?.id ?? null,
    );
    return { message: 'Delivery bands saved', bands };
  }

  // ==================== DELIVERY ENDPOINTS ====================

  @Post('assign')
  @BusinessRoles(...MANAGER_UP)
  async assignDelivery(
    @Param('businessId') businessId: string,
    @Body() dto: AssignDeliveryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ) {
    const delivery = await this.deliveryService.assignDelivery(
      businessId,
      dto.orderId,
      dto.driverId,
      session?.user?.id ?? null,
      { convertToCod: dto.convertToCod === true },
    );
    return {
      message: 'Delivery assigned successfully',
      delivery: presentDeliveryBoardItem(delivery, bu?.role),
    };
  }

  /** QA-5 P1-6: send a failed delivery again with a driver. */
  @Post(':id/retry')
  @BusinessRoles(...MANAGER_UP)
  async retryDelivery(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: RetryDeliveryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ) {
    const delivery = await this.deliveryService.retryDelivery(
      businessId,
      id,
      dto.driverId,
      session?.user?.id ?? null,
    );
    return {
      message: 'Delivery sent again',
      delivery: presentDeliveryBoardItem(delivery, bu?.role),
    };
  }

  /** QA-5 P1-6: the guest collects a failed delivery from the restaurant. */
  @Post(':id/pickup')
  @BusinessRoles(...MANAGER_UP)
  async switchToPickup(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ) {
    const delivery = await this.deliveryService.switchToPickup(
      businessId,
      id,
      session?.user?.id ?? null,
    );
    return {
      message: 'Switched to pickup',
      delivery: presentDeliveryBoardItem(delivery, bu?.role),
    };
  }

  /** BE-DLV-03: another driver for an assigned or picked-up delivery. */
  @Post(':id/reassign')
  @BusinessRoles(...MANAGER_UP)
  async reassignDelivery(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ReassignDeliveryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ) {
    const delivery = await this.deliveryService.reassignDelivery(
      businessId,
      id,
      dto.driverId,
      dto.reason,
      session?.user?.id ?? null,
    );
    return {
      message: 'Delivery reassigned',
      delivery: presentDeliveryBoardItem(delivery, bu?.role),
    };
  }

  @Patch(':id/status')
  @BusinessRoles(...STAFF_UP)
  async updateDeliveryStatus(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateDeliveryStatusDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ) {
    const delivery = await withoutStaffBalance(bu?.role, () =>
      this.deliveryService.updateDeliveryStatus(
        businessId,
        id,
        dto.status,
        dto.reason,
        session?.user?.id ?? null,
      ),
    );
    // QA-6 P1-2: STAFF move deliveries along; the echo is shaped like the board.
    return {
      message: 'Delivery status updated successfully',
      delivery: presentDeliveryBoardItem(delivery, bu?.role),
    };
  }

  /**
   * Plan §12.3: the rider link for this delivery (`/r/<token>` on the guest
   * host). Each call rotates the token; the URL is only in this response.
   */
  @Post(':id/rider-link')
  @BusinessRoles(...STAFF_UP)
  @ApiOkResponse({ type: RiderLinkResponseDto })
  async issueRiderLink(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ): Promise<RiderLinkResponseDto> {
    return withoutStaffBalance(bu?.role, () =>
      this.deliveryService.issueRiderLink(
        businessId,
        id,
        session?.user?.id ?? null,
      ),
    );
  }

  /** BE-DLV-12: the dispatch board (open + the last 12 hours' finished). */
  @Get('active')
  @BusinessRoles(...STAFF_UP)
  @ApiOkResponse({ type: DeliveryBoardResponseDto })
  async getActiveDeliveries(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu?: RequestBusinessUser,
  ): Promise<DeliveryBoardResponseDto> {
    // QA-6 P1-2: STAFF get the phone's last four, no pin, fee or balance
    // (bar the cash to collect) and no tracking token; MANAGER+ everything.
    return presentDeliveryBoard(
      await this.deliveryService.getBoard(businessId),
      bu?.role,
    );
  }
}
