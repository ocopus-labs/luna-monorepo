import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
  UseGuards,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ApiQuery } from '@nestjs/swagger';
import { KitchenStationService } from './kitchen-station.service';
import { CreateStationDto, UpdateStationDto } from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { RequireFeature, SubscriptionGuard } from 'src/modules/subscription';

@Controller('business/:businessId/kitchen-stations')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('kds')
@RequireFeature('kitchenDisplay')
@UseGuards(SubscriptionGuard)
export class KitchenStationController {
  constructor(private readonly kitchenStationService: KitchenStationService) {}

  /**
   * Active stations; `?includeInactive=true` adds the deactivated ones so
   * Settings can offer Reactivate (BE-SET-15). KDS clients omit it.
   */
  @Get()
  @ApiQuery({ name: 'includeInactive', required: false, enum: ['true', 'false'] })
  async findAll(
    @Param('businessId') businessId: string,
    @Query('includeInactive') includeInactive?: string,
  ) {
    return this.kitchenStationService.findAll(
      businessId,
      includeInactive === 'true',
    );
  }

  @Post()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateStationDto,
    @Session() session: UserSession,
  ) {
    return this.kitchenStationService.create(businessId, session.user.id, dto);
  }

  @Get('unassigned-categories')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getUnassignedCategories(@Param('businessId') businessId: string) {
    return this.kitchenStationService.getUnassignedCategories(businessId);
  }

  @Get(':stationId')
  async findById(
    @Param('businessId') businessId: string,
    @Param('stationId') stationId: string,
  ) {
    return this.kitchenStationService.findById(businessId, stationId);
  }

  @Patch(':stationId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async update(
    @Param('businessId') businessId: string,
    @Param('stationId') stationId: string,
    @Body() dto: UpdateStationDto,
    @Session() session: UserSession,
  ) {
    return this.kitchenStationService.update(
      businessId,
      stationId,
      session.user.id,
      dto,
    );
  }

  @Delete(':stationId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async delete(
    @Param('businessId') businessId: string,
    @Param('stationId') stationId: string,
    @Session() session: UserSession,
  ) {
    return this.kitchenStationService.delete(
      businessId,
      stationId,
      session.user.id,
    );
  }
}
