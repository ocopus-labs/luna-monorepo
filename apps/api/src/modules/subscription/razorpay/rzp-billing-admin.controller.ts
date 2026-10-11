import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Post,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { UserSession } from 'src/lib/common';
import { writePlatformAudit } from 'src/lib/billing';
import { AdminTwoFactorGuard } from 'src/modules/admin/admin-two-factor.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { RZP_BILLING_GATEWAY, type BillingGatewayV2 } from '../billing-gateway';
import { PlanService } from '../plan.service';
import { syncRzpPlans } from './rzp-plan-sync';
import {
  RzpPlanListDto,
  RzpPlanSyncRequestDto,
  RzpPlanSyncResultDto,
} from './dto/rzp-billing-admin.dto';

/**
 * Razorpay plan ids (BE-RZP-04): read them, and run the idempotent sync that
 * verifies, adopts (explicit id or a matching existing plan) or creates one
 * per paid plan and interval. SUPER_ADMIN with two-step verification;
 * every non-dry run writes a platform audit row. Plan ids aren't secret.
 */
@Controller('admin/billing/razorpay')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class RzpBillingAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanService,
    @Optional()
    @Inject(RZP_BILLING_GATEWAY)
    private readonly gateway?: BillingGatewayV2 | null,
  ) {}

  @Get('plans')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: RzpPlanListDto })
  async list(): Promise<RzpPlanListDto> {
    const rows = await this.prisma.subscriptionPlan.findMany({
      where: { status: 'active', NOT: { slug: 'free' } },
      orderBy: { sortOrder: 'asc' },
    });
    return {
      enabled: !!this.gateway,
      mode: this.gateway?.mode ?? null,
      plans: rows.map((p) => ({
        slug: p.slug,
        version: p.version,
        displayName: p.displayName,
        rzpPlanIdMonthly: p.rzpPlanIdMonthly,
        rzpPlanOriginMonthly: p.rzpPlanOriginMonthly as
          'created' | 'adopted' | null,
        rzpPlanIdYearly: p.rzpPlanIdYearly,
        rzpPlanOriginYearly: p.rzpPlanOriginYearly as
          'created' | 'adopted' | null,
      })),
    };
  }

  @Post('plans/sync')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RzpPlanSyncResultDto })
  async sync(
    @Body() dto: RzpPlanSyncRequestDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<RzpPlanSyncResultDto> {
    if (!this.gateway) {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: 'Razorpay billing is not configured on this server.',
      });
    }
    const explicit: Record<
      string,
      Partial<Record<'month' | 'year', string>>
    > = {};
    for (const e of dto.explicit ?? []) {
      (explicit[e.slug] ??= {})[e.interval] = e.planId;
    }
    const dryRun = dto.dryRun ?? true;
    const result = await syncRzpPlans(this.prisma, this.gateway, {
      dryRun,
      includeYearly: dto.includeYearly,
      explicit,
    });
    if (!dryRun) {
      await this.plans.invalidatePlanCache();
      const ua = req.headers['user-agent'];
      await writePlatformAudit(this.prisma, {
        actorUserId: session.user.id,
        action: 'admin.billing.rzp_plans_synced',
        targetType: 'plan',
        after: {
          mode: result.mode,
          // Plan ids aren't secret: `growth:month:adopted:plan_…`.
          items: result.items.map(
            (i) => `${i.slug}:${i.interval}:${i.action}:${i.planId ?? '-'}`,
          ),
        },
        ip: req.ip,
        userAgent: typeof ua === 'string' ? ua : ua?.[0],
      });
    }
    return result;
  }
}
