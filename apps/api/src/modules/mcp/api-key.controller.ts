import { ApiParam } from '@nestjs/swagger';
import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  Body,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  AllowInactiveBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  Session,
  type RequestBusinessUser,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { ApiKeyService, type ApiKeyActor } from './api-key.service';
import { CreateApiKeyDto } from './dto';

/**
 * Same set as `API_KEY_ROLES`, spelled out because `@BusinessRoles` needs the
 * literal list at decoration time. STAFF and ACCOUNTANT cannot manage
 * keys (AI-01); the service re-checks, so a future route that forgets this
 * still refuses.
 */
const KEY_MANAGER_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

function actorOf(
  session: { user: { id: string } },
  membership: RequestBusinessUser,
): ApiKeyActor {
  return {
    userId: session.user.id,
    role: membership.role,
    permissions: membership.permissions,
  };
}

@Controller('business/:businessId/api-keys')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class ApiKeyController {
  constructor(private readonly apiKeyService: ApiKeyService) {}

  @Post()
  @BusinessRoles(...KEY_MANAGER_ROLES)
  async create(
    @Param('businessId') businessId: string,
    @Session() session: { user: { id: string } },
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.apiKeyService.generate(
      actorOf(session, membership),
      businessId,
      dto,
    );
  }

  /**
   * Owners see every key in the business; managers their own. STAFF and
   * ACCOUNTANT get 403 ROLE_REQUIRED (Q36): they can't hold keys, so they
   * have nothing to list.
   */
  @Get()
  @AllowInactiveBusiness()
  @BusinessRoles(...KEY_MANAGER_ROLES)
  async list(
    @Param('businessId') businessId: string,
    @Session() session: { user: { id: string } },
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    return this.apiKeyService.list(actorOf(session, membership), businessId);
  }

  /**
   * Permissions and scopes this caller is allowed to put on a key.
   *
   * The key-creation UI used a hardcoded catalogue, so it offered permissions
   * (franchise:*, platform:*) that most roles cannot grant — `generate` then
   * rejected the whole request. Sourcing the list from here keeps the picker
   * and the ceiling check in agreement.
   */
  @Get('grantable')
  @ApiParam({ name: 'businessId', type: String })
  @BusinessRoles(...KEY_MANAGER_ROLES)
  grantable(
    @Session() session: { user: { id: string } },
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    return this.apiKeyService.getGrantablePermissions(
      actorOf(session, membership),
    );
  }

  /** Allowed while the business is suspended: revoking only reduces exposure. */
  @Delete(':keyId')
  @AllowInactiveBusiness()
  @BusinessRoles(...KEY_MANAGER_ROLES)
  async revoke(
    @Param('businessId') businessId: string,
    @Param('keyId') keyId: string,
    @Session() session: { user: { id: string } },
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    await this.apiKeyService.revoke(
      keyId,
      actorOf(session, membership),
      businessId,
    );
    return { message: 'API key revoked' };
  }

  @Post(':keyId/rotate')
  @BusinessRoles(...KEY_MANAGER_ROLES)
  async rotate(
    @Param('businessId') businessId: string,
    @Param('keyId') keyId: string,
    @Session() session: { user: { id: string } },
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    return this.apiKeyService.rotate(
      keyId,
      actorOf(session, membership),
      businessId,
    );
  }
}
