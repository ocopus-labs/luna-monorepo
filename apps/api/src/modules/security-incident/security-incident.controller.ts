import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { assertStepUp } from 'src/lib/auth/step-up';
import { Sanitize, UserSession } from 'src/lib/common';
import { AdminTwoFactorGuard } from 'src/modules/admin';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CreateSecurityIncidentDto,
  SecurityIncidentListDto,
  SecurityIncidentListQueryDto,
  SecurityIncidentResponseDto,
  TenantNoticeDto,
  TenantNoticePreviewDto,
  TenantNoticeResultDto,
  UpdateSecurityIncidentDto,
} from './dto/security-incident.dto';
import {
  SecurityIncidentService,
  type IncidentActor,
} from './security-incident.service';

function actorOf(session: UserSession, req: Request): IncidentActor {
  const ua = req.headers['user-agent'];
  return {
    adminId: session.user.id,
    ipAddress: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua : (ua?.[0] ?? null),
  };
}

/**
 * The breach register (compliance PR-6, docs/compliance/incident-runbook.md):
 * SUPER_ADMIN with two-step verification, like the rest of `/admin`. Every
 * change writes a platform audit row; sending the owners' notice also needs
 * a recent step-up (it emails people outside the company).
 */
@Controller('admin/security-incidents')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
@Sanitize()
export class SecurityIncidentController {
  constructor(
    private readonly incidents: SecurityIncidentService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Breach register, newest first' })
  @ApiOkResponse({ type: SecurityIncidentListDto })
  list(
    @Query() q: SecurityIncidentListQueryDto,
  ): Promise<SecurityIncidentListDto> {
    return this.incidents.list(q);
  }

  @Get(':id')
  @ApiOkResponse({ type: SecurityIncidentResponseDto })
  async get(@Param('id') id: string): Promise<SecurityIncidentResponseDto> {
    return { incident: await this.incidents.get(id) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOkResponse({ type: SecurityIncidentResponseDto })
  async create(
    @Body() dto: CreateSecurityIncidentDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<SecurityIncidentResponseDto> {
    return {
      incident: await this.incidents.create(dto, actorOf(session, req)),
    };
  }

  @Patch(':id')
  @ApiOkResponse({ type: SecurityIncidentResponseDto })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateSecurityIncidentDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<SecurityIncidentResponseDto> {
    return {
      incident: await this.incidents.update(id, dto, actorOf(session, req)),
    };
  }

  @Post(':id/tenant-notice/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Render the owners' notice and count its recipients",
  })
  @ApiOkResponse({ type: TenantNoticePreviewDto })
  preview(
    @Param('id') id: string,
    @Body() dto: TenantNoticeDto,
  ): Promise<TenantNoticePreviewDto> {
    return this.incidents.previewTenantNotice(id, dto);
  }

  @Post(':id/tenant-notice')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: 'Email every owner of every affected business' })
  @ApiOkResponse({ type: TenantNoticeResultDto })
  async send(
    @Param('id') id: string,
    @Body() dto: TenantNoticeDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<TenantNoticeResultDto> {
    await assertStepUp(
      this.prisma,
      session.session?.id,
      'security_incident.notify_tenants',
    );
    return this.incidents.sendTenantNotice(id, dto, actorOf(session, req));
  }
}
