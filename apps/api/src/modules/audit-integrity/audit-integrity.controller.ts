import {
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { writePlatformAudit } from 'src/lib/billing';
import { UserSession } from 'src/lib/common';
import { AdminTwoFactorGuard } from 'src/modules/admin';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditChainService } from './audit-chain.service';
import { AuditChainReportDto } from './dto/audit-chain-report.dto';

/**
 * Audit-log integrity checks for the admin console (compliance PR-6).
 * SUPER_ADMIN with 2FA like the rest of `/admin`. A verify seals what is
 * pending first, so it's a POST; each run writes a platform audit row.
 */
@Controller('admin/audit-chain')
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AuditIntegrityController {
  constructor(
    private readonly chain: AuditChainService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('businesses/:id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify one business's audit-log hash chain" })
  @ApiOkResponse({ type: AuditChainReportDto })
  async verifyBusiness(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AuditChainReportDto> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    const report = await this.chain.verifyBusiness(id);
    await this.audit(session, req, 'business', id, report);
    return report;
  }

  @Post('platform/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify the platform audit-log hash chain' })
  @ApiOkResponse({ type: AuditChainReportDto })
  async verifyPlatform(
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AuditChainReportDto> {
    const report = await this.chain.verifyPlatform();
    await this.audit(session, req, 'platform_settings', null, report);
    return report;
  }

  private async audit(
    session: UserSession,
    req: Request,
    targetType: 'business' | 'platform_settings',
    targetId: string | null,
    report: AuditChainReportDto,
  ) {
    const ua = req.headers['user-agent'];
    await writePlatformAudit(this.prisma, {
      actorUserId: session.user.id,
      action: 'admin.audit_chain.verify',
      targetType,
      targetId,
      restaurantId: targetType === 'business' ? targetId : null,
      after: {
        ok: report.ok,
        checked: report.checked,
        unsealed: report.unsealed,
        firstBrokenId: report.firstBrokenId,
        reason: report.reason,
      },
      ip: req.ip ?? null,
      userAgent: typeof ua === 'string' ? ua : (ua?.[0] ?? null),
    });
  }
}
