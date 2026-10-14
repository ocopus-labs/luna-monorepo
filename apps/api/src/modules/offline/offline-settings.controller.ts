import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { BusinessRoles, Session, type UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { OfflineSettingsService } from './offline-settings.service';
import { offlineAuditContext } from './offline-grant.controller';
import { OfflineSettingsResponseDto, UpdateOfflineSettingsDto } from './dto';

/**
 * Settings › Offline (OFF-02b): the grant window (24 h – 5 days) and the
 * offline caps. Managers may read them (they work within them); only owners
 * change them, because the caps bound what a manager may approve offline.
 */
@Controller('business/:businessId/offline/settings')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class OfflineSettingsController {
  constructor(private readonly settings: OfflineSettingsService) {}

  @Get()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: OfflineSettingsResponseDto })
  get(
    @Param('businessId') businessId: string,
  ): Promise<OfflineSettingsResponseDto> {
    return this.settings.get(businessId);
  }

  @Put()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  @ApiOkResponse({ type: OfflineSettingsResponseDto })
  update(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateOfflineSettingsDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<OfflineSettingsResponseDto> {
    return this.settings.update(
      businessId,
      dto,
      session.user.id,
      offlineAuditContext(req),
    );
  }
}
