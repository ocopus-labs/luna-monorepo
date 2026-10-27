import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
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
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PrismaService } from 'src/modules/prisma';
import { RetailReportsService } from './retail-reports.service';
import {
  RetailAbcResponseDto,
  RetailAgeingResponseDto,
  RetailExportQueryDto,
  RetailGmroiResponseDto,
  RetailOptionsResponseDto,
  RetailReportQueryDto,
  RetailSellThroughResponseDto,
  RetailSizeCurveResponseDto,
  RetailValuationResponseDto,
} from './dto/retail-reports.dto';

interface AnalyticsRequest {
  businessUser?: { role?: string } | null;
}

const roleOf = (req: AnalyticsRequest): string => req.businessUser?.role ?? '';

/** Revenue and stock-cost roles: MANAGER and above, and ACCOUNTANT. */
const RETAIL_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * RX-46 retail reports (Reports › Retail): one outlet's size curve,
 * sell-through, stock ageing, ABC, stock valuation and GMROI, and each as
 * CSV. Full analytics (GROWTH and above); MANAGER+ and ACCOUNTANT only:
 * STAFF never see money. Uncached.
 */
@Controller('business/:businessId/analytics/retail')
@RequireBusinessFeature('full-analytics')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class RetailReportsController {
  constructor(
    private readonly retail: RetailReportsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Categories, collections (seasons) and sized styles for the filters. */
  @Get('options')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailOptionsResponseDto })
  options(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailOptionsResponseDto> {
    return this.retail.options(businessId, roleOf(req), query.axis);
  }

  /** Stock at WAC by category/style/variant, with the books parity check. */
  @Get('valuation')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailValuationResponseDto })
  valuation(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailValuationResponseDto> {
    return this.retail.valuation(businessId, query, roleOf(req));
  }

  /** On-hand by age bucket from FIFO receipt layers. */
  @Get('ageing')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailAgeingResponseDto })
  ageing(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailAgeingResponseDto> {
    return this.retail.ageing(businessId, query, roleOf(req));
  }

  /** Sold ÷ (opening + received) for the range, by style/category/variant. */
  @Get('sell-through')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailSellThroughResponseDto })
  sellThrough(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailSellThroughResponseDto> {
    return this.retail.sellThrough(businessId, query, roleOf(req));
  }

  /** Gross margin ÷ average inventory at cost, by category or style. */
  @Get('gmroi')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailGmroiResponseDto })
  gmroi(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailGmroiResponseDto> {
    return this.retail.gmroi(businessId, query, roleOf(req));
  }

  /** ABC classes by net revenue or margin (thresholds `a`, `b`). */
  @Get('abc')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailAbcResponseDto })
  abc(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailAbcResponseDto> {
    return this.retail.abc(businessId, query, roleOf(req));
  }

  /** Units sold vs on hand per size, for a style, a category or all. */
  @Get('size-curve')
  @BusinessRoles(...RETAIL_ROLES)
  @ApiOkResponse({ type: RetailSizeCurveResponseDto })
  sizeCurve(
    @Param('businessId') businessId: string,
    @Query() query: RetailReportQueryDto,
    @Req() req: AnalyticsRequest,
  ): Promise<RetailSizeCurveResponseDto> {
    return this.retail.sizeCurve(businessId, query, roleOf(req));
  }

  /** One report as CSV (every row, no cap); audited. */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(...RETAIL_ROLES)
  @ApiProduces('text/csv')
  async export(
    @Param('businessId') businessId: string,
    @Query() query: RetailExportQueryDto,
    @Req() req: AnalyticsRequest & Request,
    @Session() session: UserSession,
    @Res() res: Response,
  ) {
    const { report, ...rest } = query;
    const csv = await this.retail.csv(report, businessId, rest, roleOf(req));
    await recordExportAudit(this.prisma, {
      businessId,
      userId: session.user.id,
      kind: 'retail_report',
      from: csv.from,
      to: csv.to,
      format: 'csv',
      rows: csv.rows.length,
      filters: {
        report,
        ...(rest.by ? { by: rest.by } : {}),
        ...(rest.measure ? { measure: rest.measure } : {}),
      },
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : undefined,
    });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="retail-${report}${csv.from ? `-${csv.from}-to-${csv.to}` : ''}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(`${csv.preamble}\n${generateCsv(csv.headers, csv.rows)}`);
  }
}
