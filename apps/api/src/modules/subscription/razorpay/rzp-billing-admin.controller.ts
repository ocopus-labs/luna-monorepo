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
import { ApiOkResponse, ApiProperty } from '@nestjs/swagger';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { UserSession } from 'src/lib/common';
import { writePlatformAudit } from 'src/lib/billing';
import { AdminTwoFactorGuard } from 'src/modules/admin/admin-two-factor.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { RZP_BILLING_GATEWAY, type BillingGatewayV2 } from '../billing-gateway';
import { PlanService } from '../plan.service';
import { syncRzpPlans, type PlanSyncAction } from './rzp-plan-sync';

const SYNC_ACTIONS: PlanSyncAction[] = [
  'verified',
  'adopted',
  'created',
  'would_adopt',
  'would_create',
  'mismatch',
  'ambiguous',
  'refused',
];

export class RzpPlanIdInputDto {
  @IsString()
  @MaxLength(64)
  slug: string;

  @ApiProperty({ enum: ['month', 'year'] })
  @IsIn(['month', 'year'])
  interval: 'month' | 'year';

  /** An existing Razorpay plan to adopt (`plan_` + 14 characters). */
  @IsString()
  @Matches(/^plan_[A-Za-z0-9]{14}$/)
  planId: string;
}

export class RzpPlanSyncRequestDto {
  /** Report only; nothing is created or stored. Default true. */
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  /** Yearly plans too (default: only while yearly billing is open). */
  @IsOptional()
  @IsBoolean()
  includeYearly?: boolean;

  /** Existing Razorpay plans to adopt instead of matching or creating. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RzpPlanIdInputDto)
  explicit?: RzpPlanIdInputDto[];
}

export class RzpPlanSyncItemDto {
  slug: string;
  version: number;
  @ApiProperty({ enum: ['month', 'year'] })
  interval: 'month' | 'year';
  /** What Razorpay debits per cycle, incl. GST (paise). */
  amountPaise: number;
  @ApiProperty({ enum: SYNC_ACTIONS })
  action: PlanSyncAction;
  planId: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  origin: 'created' | 'adopted' | null;
  reason?: string;
}

export class RzpPlanSyncResultDto {
  dryRun: boolean;
  @ApiProperty({ enum: ['test', 'live'] })
  mode: 'test' | 'live';
  items: RzpPlanSyncItemDto[];
}

export class RzpPlanRowDto {
  slug: string;
  version: number;
  displayName: string;
  rzpPlanIdMonthly: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  rzpPlanOriginMonthly: 'created' | 'adopted' | null;
  rzpPlanIdYearly: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  rzpPlanOriginYearly: 'created' | 'adopted' | null;
}

export class RzpPlanListDto {
  /** Razorpay billing is configured (keys, or the fake). */
  enabled: boolean;
  @ApiProperty({ enum: ['test', 'live'], nullable: true })
  mode: 'test' | 'live' | null;
  plans: RzpPlanRowDto[];
}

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
