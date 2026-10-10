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
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiGoneResponse, ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AnalyticsService } from './analytics.service';
import { HomeService } from './home.service';
import {
  AnalyticsOverviewResponseDto,
  AnalyticsRangeQueryDto,
  AnalyticsTopItemsQueryDto,
  HomeResponseDto,
  SalesReportResponseDto,
  SalesSummaryResponseDto,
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
 * (BE-ANA-17); the feature guard stays as a defensive check.
 */
@Controller('business/:businessId/analytics')
@RequireBusinessFeature('analytics')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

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

  @Get('sales')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: SalesSummaryResponseDto })
  getSalesSummary(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<SalesSummaryResponseDto> {
    return this.analyticsService.getSalesSummary(businessId, query);
  }

  @Get('top-items')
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
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: StaffSalesResponseDto })
  getStaffPerformance(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StaffSalesResponseDto> {
    return this.analyticsService.getStaffPerformance(businessId, query);
  }

  @Get('report')
  @BusinessRoles(...ANALYTICS_ROLES)
  @ApiOkResponse({ type: SalesReportResponseDto })
  getReport(
    @Param('businessId') businessId: string,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<SalesReportResponseDto> {
    return this.analyticsService.getDateRangeReport(businessId, query);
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
