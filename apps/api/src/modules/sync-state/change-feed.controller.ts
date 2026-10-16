import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { ChangeFeedService } from './change-feed.service';
import {
  ChangeFeedQueryDto,
  ChangeFeedResponseDto,
} from './dto/change-feed.dto';

/**
 * OFF-02a / BE-OFF-02 (offline-write-brief §5.4):
 * `GET /business/:businessId/pos/changes?since=<cursor>&limit=500`.
 *
 * STAFF and above on a business with POS (offline-write-brief §2.1: no
 * ACCOUNTANT, the role has no till). Per caller and meant to be fresh, so
 * `private, no-store`. A cursor older than the kept changes is a 410
 * `CHANGES_CURSOR_EXPIRED`: the device refetches every family and continues
 * from `sync-state.changes.cursor`.
 */
@Controller('business/:businessId/pos/changes')
@RequireBusinessFeature('pos')
export class ChangeFeedController {
  constructor(private readonly feed: ChangeFeedService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @ApiOkResponse({ type: ChangeFeedResponseDto })
  changes(
    @Param('businessId') businessId: string,
    @Query() query: ChangeFeedQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<ChangeFeedResponseDto> {
    // `view=staff` (the LAN hub) only ever narrows the projection.
    const role = query.view === 'staff' ? USER_ROLES.STAFF : member.role;
    return this.feed.read(businessId, role, query.since, query.limit);
  }
}
