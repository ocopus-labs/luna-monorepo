import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  Session,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { ResourceService } from './resource.service';
import {
  CreateResourceDto,
  ListResourcesQueryDto,
  UpdateResourceDto,
} from './dto';

/**
 * Reading the room list is front-desk work — the booking screen needs it — so
 * STAFF can list. Changing what the salon's rooms *are* is configuration, and
 * sits with the people who configure everything else.
 */
const READ_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

const MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

@Controller('business/:businessId/resources')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('appointments')
@BusinessRoles(...MANAGE_ROLES)
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class ResourceController {
  constructor(private readonly service: ResourceService) {}

  @Get()
  @BusinessRoles(...READ_ROLES)
  list(
    @Param('businessId') businessId: string,
    @Query() query: ListResourcesQueryDto,
  ) {
    return this.service.list(businessId, query);
  }

  @Get(':id')
  @BusinessRoles(...READ_ROLES)
  get(@Param('businessId') businessId: string, @Param('id') id: string) {
    return this.service.get(businessId, id);
  }

  @Post()
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateResourceDto,
    @Session() session: UserSession,
  ) {
    return this.service.create(businessId, session.user.id, dto);
  }

  @Patch(':id')
  update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateResourceDto,
    @Session() session: UserSession,
  ) {
    return this.service.update(businessId, session.user.id, id, dto);
  }

  @Delete(':id')
  remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    return this.service.remove(businessId, session.user.id, id);
  }
}
