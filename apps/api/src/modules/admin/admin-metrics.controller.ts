import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { UserSession } from 'src/lib/common';
import { AdminMetricsService, type AdminActor } from './admin-metrics.service';
import { AdminPlatformChartsService } from './admin-platform-charts.service';
import {
  AdminDailyDto,
  AdminDailyQueryDto,
  AdminPlatformMixDto,
} from './dto/admin-platform-charts.dto';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import {
  AcknowledgeDriftDto,
  AdminAnalyticsDto,
  AdminHealthDto,
  AdminLiveStatsDto,
  BillingDriftListDto,
  BillingDriftQueryDto,
  BillingDriftRowDto,
  BillingReconcileResultDto,
  MetricsChurnDto,
  MetricsChurnQueryDto,
  MetricsCollectedDto,
  MetricsMrrDto,
  MetricsMrrQueryDto,
  MetricsOverviewDto,
  MetricsOverviewQueryDto,
  MetricsRangeQueryDto,
  MetricsTenantSalesDto,
} from './dto/admin-metrics.dto';

/**
 * Platform metrics, monitoring and the Dodo reconcile (platform-admin brief
 * §7, §12.2, phase C). SUPER_ADMIN with two-step verification, like the rest
 * of the console. Every read is uncached (`no-store`): the console polls
 * monitoring every 10 s and must never see a stale figure.
 */
@Controller('admin')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AdminMetricsController {
  constructor(
    private readonly metrics: AdminMetricsService,
    private readonly charts: AdminPlatformChartsService,
  ) {}

  private actor(session: UserSession, req: Request): AdminActor {
    const ua = req.headers['user-agent'];
    return {
      adminId: session.user.id,
      ipAddress: req.ip,
      userAgent: typeof ua === 'string' ? ua : ua?.[0],
    };
  }

  /** P1, P3, P7, P8, P10, P12 + webhook health and open reconcile findings. */
  @Get('metrics/overview')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MetricsOverviewDto })
  overview(@Query() q: MetricsOverviewQueryDto): Promise<MetricsOverviewDto> {
    return this.metrics.overview(q.at);
  }

  /** P1 per month and P2 movement, IST months (pa10). */
  @Get('metrics/mrr')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MetricsMrrDto })
  mrr(@Query() q: MetricsMrrQueryDto): Promise<MetricsMrrDto> {
    return this.metrics.mrr(q);
  }

  /** P4–P6 and the churned businesses of one IST month (pa10). */
  @Get('metrics/churn')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MetricsChurnDto })
  churn(@Query() q: MetricsChurnQueryDto): Promise<MetricsChurnDto> {
    return this.metrics.churn(q);
  }

  /** P9 cash collected (ex-GST and incl. GST) over IST days. */
  @Get('metrics/collected')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MetricsCollectedDto })
  collected(@Query() q: MetricsRangeQueryDto): Promise<MetricsCollectedDto> {
    return this.metrics.collected(q);
  }

  /** P11 tenant sales per currency, ≤ 366 days (never "revenue"). */
  @Get('metrics/tenant-sales')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MetricsTenantSalesDto })
  tenantSales(
    @Query() q: MetricsRangeQueryDto,
  ): Promise<MetricsTenantSalesDto> {
    return this.metrics.tenantSales(q);
  }

  /**
   * pa11: tenant sales per currency with the previous range, top businesses
   * per currency, new users/businesses (BE-PA-27, BE-PA-31: ≤ 366 days,
   * per-currency ranking, cancelled orders never counted).
   */
  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminAnalyticsDto })
  analytics(@Query() q: MetricsRangeQueryDto): Promise<AdminAnalyticsDto> {
    return this.metrics.analytics(q);
  }

  /** pa12: today in IST, per-currency tenant sales, the last 24 IST hours. */
  @Get('live-stats')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminLiveStatsDto })
  liveStats(): Promise<AdminLiveStatsDto> {
    return this.metrics.liveStats();
  }

  /** UI-4g: counts per IST day (audit entries, webhooks received/failed), ≤ 366 days. */
  @Get('metrics/daily')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminDailyDto })
  daily(@Query() q: AdminDailyQueryDto): Promise<AdminDailyDto> {
    return this.charts.daily(q);
  }

  /** UI-4g: businesses by plan and by state, and the 90-day signup funnel. */
  @Get('metrics/platform-mix')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminPlatformMixDto })
  platformMix(): Promise<AdminPlatformMixDto> {
    return this.charts.mix();
  }

  /** pa12: process and database health. */
  @Get('health')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminHealthDto })
  health(): Promise<AdminHealthDto> {
    return this.metrics.health();
  }

  // ── Reconcile findings ─────────────────────────────────────────────────

  @Get('billing-drift')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: BillingDriftListDto })
  drifts(@Query() q: BillingDriftQueryDto): Promise<BillingDriftListDto> {
    return this.metrics.drifts(q);
  }

  /** Run the reconcile now (reads Dodo; writes findings only). */
  @Post('billing-drift/run')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  @ApiOkResponse({ type: BillingReconcileResultDto })
  run(
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<BillingReconcileResultDto> {
    return this.metrics.runReconcile(this.actor(session, req));
  }

  /** Close a finding after fixing the row; changes no billing state. */
  @Post('billing-drift/:id/acknowledge')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingDriftRowDto })
  acknowledge(
    @Param('id') id: string,
    @Body() dto: AcknowledgeDriftDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<BillingDriftRowDto> {
    return this.metrics.acknowledgeDrift(
      id,
      dto.reason,
      this.actor(session, req),
    );
  }
}
