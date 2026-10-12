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
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AggregatorSettingsService } from './aggregator-settings.service';
import {
  AggregatorSettingsResponseDto,
  UpdateAggregatorSettingsDto,
} from './dto/aggregator-settings.dto';

interface AggregatorRequest {
  businessUser?: { role?: string } | null;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Settings › Online apps (AG-04, phase A). Every plan (D-AG-2): it is about
 * correct books, so there is no feature gate. Any member reads it (the POS
 * "Online app" sheet lists the apps that are on); MANAGER and above change
 * it. The commission % is left out for roles that don't read revenue.
 */
@Controller('business/:businessId/settings/aggregators')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class AggregatorSettingsController {
  constructor(private readonly settings: AggregatorSettingsService) {}

  @Get()
  @ApiOkResponse({ type: AggregatorSettingsResponseDto })
  get(
    @Param('businessId') businessId: string,
    @Req() req: AggregatorRequest,
  ): Promise<AggregatorSettingsResponseDto> {
    return this.settings.get(businessId, req.businessUser?.role);
  }

  @Put()
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: AggregatorSettingsResponseDto })
  update(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateAggregatorSettingsDto,
    @Session() session: UserSession,
    @Req() req: AggregatorRequest,
  ): Promise<AggregatorSettingsResponseDto> {
    const agent = req.headers?.['user-agent'];
    return this.settings.update(businessId, dto, {
      userId: session.user.id,
      role: req.businessUser?.role,
      ipAddress: req.ip,
      userAgent: Array.isArray(agent) ? agent[0] : agent,
    });
  }
}
