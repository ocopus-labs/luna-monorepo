import {
  Controller,
  Get,
  GoneException,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiGoneResponse, ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import { PrismaService } from 'src/modules/prisma';
import { ReportsService } from './reports/reports.service';
import {
  DayCloseQueryDto,
  DayCloseResponseDto,
  ReportHubResponseDto,
} from './dto/reports.dto';
import { DayCloseService } from './reports/day-close.service';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AnalyticsService } from './analytics.service';
import { AnalyticsChannelsService } from './channels.service';
import { AnalyticsChannelsResponseDto } from './dto/channels.dto';
import { HomeService } from './home.service';
import { AnalyticsTrendsService } from './trends.service';
import { SalespeopleService } from './salespeople.service';
import {
  SalesVariantsQueryDto,
  SalesVariantsResponseDto,
  SalespersonSalesResponseDto,
} from './dto/salespeople.dto';
import {
  AnalyticsBreakdownQueryDto,
  AnalyticsBreakdownResponseDto,
  AnalyticsCompareQueryDto,
  AnalyticsHeatmapResponseDto,
  AnalyticsSalesResponseDto,
  AnalyticsTrendQueryDto,
  AnalyticsTrendResponseDto,
} from './dto/trends.dto';
import {
  AnalyticsOverviewResponseDto,
  AnalyticsRangeQueryDto,
  AnalyticsTopItemsQueryDto,
  HomeResponseDto,
  StaffSalesResponseDto,
  TopItemsResponseDto,
} from './dto/home.dto';

interface AnalyticsRequest {
  businessUser?: { role?: string } | null;
}

const roleOf = (req: AnalyticsRequest): string => req.businessUser?.role ?? '';

/** MANAGER and above (the analytics page, §4). */
const ANALYTICS_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** Revenue roles (`canSeeRevenue`): MANAGER and above, and ACCOUNTANT. */
const REVENUE_ROLES = [...ANALYTICS_ROLES, USER_ROLES.ACCOUNTANT] as const;

function retired(): never {
  throw new GoneException({
    code: 'ENDPOINT_REMOVED',
    message:
      'This analytics endpoint was retired. Use GET …/home and GET …/analytics/overview.',
  });
}

/**
 * The business home (BE-ANA-07): every member reads it, so it carries no
 * money (BE-ANA-02). Not feature-gated: the home is the tenant root.
 * Uncached (BE-ANA-11).
 */
@Controller('business/:businessId/home')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Get()
  @ApiOkResponse({ type: HomeResponseDto })
  getHome(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<HomeResponseDto> {
    return this.home.getHome(businessId, query, roleOf(req));
  }
}

/**
 * Analytics on the one definition of sales (analytics-brief §7). Money
 * routes are role-gated (BE-ANA-02): the overview for revenue roles, the
 * rest for MANAGER and above. `analytics` is core for every type
 * (BE-ANA-17); the feature guard stays as a defensive check. Trends,
 * breakdowns, heatmap, item/staff reports and exports are full analytics
 * (plans v2): `full-analytics`, granted by GROWTH and above, no toggle.
 */
@Controller('business/:businessId/analytics')
@RequireBusinessFeature('analytics')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly trends: AnalyticsTrendsService,
    private readonly reports: ReportsService,
    private readonly prisma: PrismaService,
    private readonly channels: AnalyticsChannelsService,
    private readonly salespeople: SalespeopleService,
    private readonly dayClose: DayCloseService,
  ) {}

  /** The home's money (an01). Uncached: a refund shows on the next read. */
  @Get('overview')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiOkResponse({ type: AnalyticsOverviewResponseDto })
  getOverview(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<AnalyticsOverviewResponseDto> {
    return this.analyticsService.getOverview(businessId, query, roleOf(req));
  }

  /**
   * AG-04: sales by channel, each delivery app (Swiggy, Zomato, Other) on its
   * own row beside the restaurant's own sources, with the commission and
   * payout as an ESTIMATE from Settings › Online apps. Revenue roles only.
   * Uncached: an app refund shows on the next read.
   */
  @Get('channels')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiOkResponse({ type: AnalyticsChannelsResponseDto })
  getChannels(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<AnalyticsChannelsResponseDto> {
    return this.channels.getChannels(businessId, query);
  }

  // ── The analytics page (an09–an12). Cached 60 s behind the business's
  // analytics version (bumped by every order/money event); `asOf` says when
  // the figures were computed (BE-ANA-11).

  /** an09 strip with deltas, orders, voids, customers, costs (M1–M12, M21–M26). */
  @Get('sales')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: AnalyticsSalesResponseDto })
  getSalesSummary(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsCompareQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<AnalyticsSalesResponseDto> {
    return this.trends.getSales(businessId, query, roleOf(req));
  }

  /** an10: net/gross/refunds/bills per day (or week) with the comparison period. */
  @Get('trend')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: AnalyticsTrendResponseDto })
  getTrend(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsTrendQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<AnalyticsTrendResponseDto> {
    return this.trends.getTrend(businessId, query, roleOf(req));
  }

  /** an10–an12: ranked rows by item, category, source, staff or payment method. */
  @Get('breakdown')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: AnalyticsBreakdownResponseDto })
  getBreakdown(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsBreakdownQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<AnalyticsBreakdownResponseDto> {
    return this.trends.getBreakdown(businessId, query, roleOf(req));
  }

  /** an11: orders placed by weekday × hour on the business clock (M19, D6). */
  @Get('heatmap')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: AnalyticsHeatmapResponseDto })
  getHeatmap(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<AnalyticsHeatmapResponseDto> {
    return this.trends.getHeatmap(businessId, query, roleOf(req));
  }

  @Get('top-items')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: TopItemsResponseDto })
  getTopItems(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsTopItemsQueryDto,
  ): Promise<TopItemsResponseDto> {
    const { limit, ...range } = query;
    return this.analyticsService.getTopSellingItems(
      businessId,
      range,
      limit ? parseInt(limit, 10) : 10,
    );
  }

  @Get('staff')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: StaffSalesResponseDto })
  getStaffPerformance(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StaffSalesResponseDto> {
    return this.analyticsService.getStaffPerformance(businessId, query);
  }

  /**
   * RX-33: sales and commission by salesperson (the line's `soldBy`, else
   * the order's salesperson), one bucket per currency; closed days from the
   * retail rollup dimensions, the rest live. The payroll roles (MANAGER+ and
   * ACCOUNTANT); STAFF never see colleagues' sales or anyone's money.
   */
  @Get('salespeople')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiOkResponse({ type: SalespersonSalesResponseDto })
  getSalespeople(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<SalespersonSalesResponseDto> {
    return this.salespeople.getSalespeople(businessId, query, roleOf(req));
  }

  /**
   * RX-33: sales by item variant (size/colour), optionally for one
   * salesperson (`staffId`, `none` for lines with none) or one item.
   * Same roles and rules as `salespeople`.
   */
  @Get('salespeople/variants')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiOkResponse({ type: SalesVariantsResponseDto })
  getSalesVariants(
    @Param('businessId') businessId: string,
    @Query() query: SalesVariantsQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<SalesVariantsResponseDto> {
    return this.salespeople.getVariants(businessId, query, roleOf(req));
  }

  /**
   * The reports hub (an13; ACCOUNTANT: summary only, an16, D9). Closed days
   * from the `sales_daily` rollup, today live (D8); uncached.
   */
  @Get('report')
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiOkResponse({ type: ReportHubResponseDto })
  getReport(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<ReportHubResponseDto> {
    return this.reports.getReport(businessId, query, roleOf(req));
  }

  /**
   * CQ-21 (R-19): the printable day close ("Z report") for one business day
   * (`date`, default today on the business clock): sales, tenders, drawers
   * and tax by rate, all existing aggregates. MANAGER and above only: STAFF
   * never see totals and ACCOUNTANT has the reports summary instead. Its own
   * plan-only FREE feature (`day-close`, PD-31), so every plan, Free
   * included, can close its day. Uncached.
   */
  @Get('day-close')
  @RequireBusinessFeature('day-close')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: DayCloseResponseDto })
  getDayClose(
    @Param('businessId') businessId: string,
    @Query() query: DayCloseQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<DayCloseResponseDto> {
    return this.dayClose.getDayClose(businessId, query.date, roleOf(req));
  }

  /**
   * The report as CSV (§11, ANL-FR-27): built on the server from the same
   * payload; first line names the period and timezone. Audited.
   */
  @Get('report/export')
  @AllowClosingBusiness()
  @RequireBusinessFeature('full-analytics')
  @BusinessRoles(...REVENUE_ROLES)
  @ApiProduces('text/csv')
  async exportReport(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
    @Req() req: AnalyticsRequest & Request,
    @Session() session: UserSession,
    @Res() res: Response,
  ) {
    const report = await this.reports.getReport(businessId, query, roleOf(req));
    const csv = this.reports.toCsv(report);
    await recordExportAudit(this.prisma, {
      businessId,
      userId: session.user.id,
      kind: 'sales_report',
      from: report.range.from,
      to: report.range.to,
      format: 'csv',
      rows: csv.rows.length,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : undefined,
    });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sales-report-${report.range.from}-to-${report.range.to}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(`${csv.preamble}
${generateCsv(csv.headers, csv.rows)}`);
  }

  // ── Retired (D14, BE-ANA-10, -13): 410 for one release, then removed ──

  @Get('dashboard')
  @ApiGoneResponse({ description: 'ENDPOINT_REMOVED: use home + overview' })
  getDashboard(): never {
    return retired();
  }

  @Get('payments')
  @ApiGoneResponse({ description: 'ENDPOINT_REMOVED: use payments/summary' })
  getPayments(): never {
    return retired();
  }

  @Get('hourly')
  @ApiGoneResponse({ description: 'ENDPOINT_REMOVED: use overview hours' })
  getHourly(): never {
    return retired();
  }

  @Get('daily/:date')
  @ApiGoneResponse({
    description: 'ENDPOINT_REMOVED: the daily snapshot is no longer written',
  })
  getDaily(): never {
    return retired();
  }

  @Post('daily/generate')
  @HttpCode(HttpStatus.GONE)
  @ApiGoneResponse({
    description: 'ENDPOINT_REMOVED: the daily snapshot is no longer written',
  })
  generateDaily(): never {
    return retired();
  }
}
