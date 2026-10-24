import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { KitchenStationService } from './kitchen-station.service';
import {
  CategoryRouteResponseDto,
  CreateStationDto,
  RouteCategoryDto,
  UpdateStationDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/kitchen-stations')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
// PRO-tier (registry minimumTier): the plan grant is checked by FeatureAccessGuard.
@RequireBusinessFeature('kds')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class KitchenStationController {
  constructor(private readonly kitchenStationService: KitchenStationService) {}

  /**
   * Active stations; `?includeInactive=true` adds the deactivated ones so
   * Settings can offer Reactivate (BE-SET-15). KDS clients omit it.
   */
  @Get()
  @ApiQuery({
    name: 'includeInactive',
    required: false,
    enum: ['true', 'false'],
  })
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

  /**
   * The category form's station picker: route a category to one station
   * (`stationId`) or to none (`null`), moving it off any other station.
   */
  @Put('routes/:categoryId')
  @ApiOkResponse({ type: CategoryRouteResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async routeCategory(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: RouteCategoryDto,
    @Session() session: UserSession,
  ) {
    return this.kitchenStationService.routeCategory(
      businessId,
      categoryId,
      dto.stationId ?? null,
      session.user.id,
    );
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
