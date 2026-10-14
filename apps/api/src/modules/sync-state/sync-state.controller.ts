import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { CurrentBusinessUser } from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { SyncStateService } from './sync-state.service';
import { SyncStateResponseDto } from './dto/sync-state.dto';

/**
 * BE-READ-01 (read-layer-brief §5.2): `GET /business/:businessId/sync-state`.
 * Any member of the business may read it (the global guards prove the
 * membership); it holds versions only. Per user (the capability hash) and
 * meant to be fresh, so `private, no-store` and never `@HttpCacheTTL`.
 */
@Controller('business/:businessId/sync-state')
export class SyncStateController {
  constructor(private readonly syncState: SyncStateService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: SyncStateResponseDto })
  get(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<SyncStateResponseDto> {
    return this.syncState.forMember(businessId, member);
  }
}
