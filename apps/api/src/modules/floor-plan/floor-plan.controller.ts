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
  Put,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  type RequestBusinessUser,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { presentTables } from 'src/lib/tables';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { FloorPlanService } from './floor-plan.service';
import {
  CreateFloorAreaDto,
  CreateFloorFixtureDto,
  FloorAreaEnvelopeDto,
  FloorAreaListResponseDto,
  FloorFixtureEnvelopeDto,
  FloorPlanMessageDto,
  SaveFloorLayoutDto,
  UpdateFloorAreaDto,
  UpdateFloorFixtureDto,
} from './dto';

/** An area with its tables reduced to what the caller's role may read. */
function presentArea<A extends { tables: readonly unknown[] }>(
  area: A,
  role: string,
): A {
  return { ...area, tables: presentTables(area.tables, role) };
}

/**
 * The floor plan: areas (rooms/floors), their fixtures, and the atomic layout
 * save. Reads follow `GET /tables` (any member of the business); writes are
 * MANAGER+. Not cached: a refetch after `floor:updated` must see the write.
 */
@Controller('business/:businessId/floor-areas')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('tables')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class FloorPlanController {
  constructor(private readonly floorPlan: FloorPlanService) {}

  /** Every area with its tables (live status, as `GET /tables`) and fixtures. */
  @Get()
  @ApiOkResponse({ type: FloorAreaListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ) {
    const { areas, unassignedTables } =
      await this.floorPlan.listAreas(businessId);
    return {
      areas: areas.map((a) => presentArea(a, member.role)),
      unassignedTables: presentTables(unassignedTables, member.role),
    };
  }

  @Get(':areaId')
  @ApiOkResponse({ type: FloorAreaEnvelopeDto })
  async get(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('areaId') areaId: string,
  ) {
    const area = await this.floorPlan.getArea(businessId, areaId);
    return { area: presentArea(area, member.role) };
  }

  @Post()
  @ApiCreatedResponse({ type: FloorAreaEnvelopeDto })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Body() dto: CreateFloorAreaDto,
    @Session() session: UserSession,
  ) {
    const area = await this.floorPlan.createArea(
      businessId,
      dto,
      session.user.id,
    );
    return { area: presentArea(area, member.role) };
  }

  @Patch(':areaId')
  @ApiOkResponse({ type: FloorAreaEnvelopeDto })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async update(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('areaId') areaId: string,
    @Body() dto: UpdateFloorAreaDto,
    @Session() session: UserSession,
  ) {
    const area = await this.floorPlan.updateArea(
      businessId,
      areaId,
      dto,
      session.user.id,
    );
    return { area: presentArea(area, member.role) };
  }

  /** 409 `FLOOR_AREA_NOT_EMPTY` while tables remain in the area. */
  @Delete(':areaId')
  @ApiOkResponse({ type: FloorPlanMessageDto })
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async remove(
    @Param('businessId') businessId: string,
    @Param('areaId') areaId: string,
    @Session() session: UserSession,
  ) {
    await this.floorPlan.deleteArea(businessId, areaId, session.user.id);
    return { message: 'Floor area deleted' };
  }

  /**
   * Save the editor in one transaction. 409 `FLOOR_LAYOUT_CONFLICT` when
   * `expectedVersion` is stale; 400 `FLOOR_LAYOUT_INVALID` for unknown or
   * repeated ids, items off the canvas or a seat layout that doesn't match.
   */
  @Put(':areaId/layout')
  @ApiOkResponse({ type: FloorAreaEnvelopeDto })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async saveLayout(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('areaId') areaId: string,
    @Body() dto: SaveFloorLayoutDto,
    @Session() session: UserSession,
  ) {
    const area = await this.floorPlan.saveLayout(
      businessId,
      areaId,
      dto,
      session.user.id,
    );
    return { area: presentArea(area, member.role) };
  }

  @Post(':areaId/fixtures')
  @ApiCreatedResponse({ type: FloorFixtureEnvelopeDto })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async createFixture(
    @Param('businessId') businessId: string,
    @Param('areaId') areaId: string,
    @Body() dto: CreateFloorFixtureDto,
  ) {
    const fixture = await this.floorPlan.createFixture(businessId, areaId, dto);
    return { fixture };
  }

  @Patch(':areaId/fixtures/:fixtureId')
  @ApiOkResponse({ type: FloorFixtureEnvelopeDto })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateFixture(
    @Param('businessId') businessId: string,
    @Param('areaId') areaId: string,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: UpdateFloorFixtureDto,
  ) {
    const fixture = await this.floorPlan.updateFixture(
      businessId,
      areaId,
      fixtureId,
      dto,
    );
    return { fixture };
  }

  @Delete(':areaId/fixtures/:fixtureId')
  @ApiOkResponse({ type: FloorPlanMessageDto })
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async removeFixture(
    @Param('businessId') businessId: string,
    @Param('areaId') areaId: string,
    @Param('fixtureId') fixtureId: string,
  ) {
    await this.floorPlan.deleteFixture(businessId, areaId, fixtureId);
    return { message: 'Fixture deleted' };
  }
}
