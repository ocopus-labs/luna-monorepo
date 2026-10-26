import {
  Controller,
  Get,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import { HqReportingService } from './hq-reporting.service';
import { HqOversightService } from './hq-oversight.service';
import {
  HqCompareQueryDto,
  HqCompareResponseDto,
  HqOffersQueryDto,
  HqOffersResponseDto,
  HqPurchasingQueryDto,
  HqPurchasingResponseDto,
  HqTransfersQueryDto,
  HqTransfersResponseDto,
  HqSalesQueryDto,
  HqSalesResponseDto,
  HqStockQueryDto,
  HqStockResponseDto,
  HqTodayResponseDto,
  HqTopItemsQueryDto,
  HqTopItemsResponseDto,
  HqTrendQueryDto,
  HqTrendResponseDto,
} from './dto';

/**
 * RX-37 — franchise HQ reporting (franchise-plan F5). Read-only; every route
 * resolves the caller's `hqScope` (403 `FRANCHISE_ACCESS_DENIED` /
 * `FRANCHISE_INACTIVE` otherwise), so an outlet's own staff, or another
 * brand's members, get nothing. Ranges are local `YYYY-MM-DD` dates read on
 * each outlet's clock, ≤ 366 days.
 */
@Controller('franchise')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class HqController {
  constructor(
    private readonly hq: HqReportingService,
    private readonly oversight: HqOversightService,
  ) {}

  @Get(':id/hq/today')
  @ApiOperation({
    summary: 'HQ today: every outlet vs the same weekday last week',
  })
  @ApiOkResponse({ type: HqTodayResponseDto })
  async today(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<HqTodayResponseDto> {
    return { today: await this.hq.today(id, session.user.id) };
  }

  @Get(':id/hq/offers')
  @ApiOperation({
    summary: 'HQ offers: each scheme’s bills, discount and sales per outlet',
  })
  @ApiOkResponse({ type: HqOffersResponseDto })
  async offers(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqOffersQueryDto,
  ): Promise<HqOffersResponseDto> {
    return { offers: await this.hq.offers(id, session.user.id, query) };
  }

  @Get(':id/hq/sales')
  @ApiOperation({ summary: 'HQ sales per outlet and per currency' })
  @ApiOkResponse({ type: HqSalesResponseDto })
  async sales(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqSalesQueryDto,
  ): Promise<HqSalesResponseDto> {
    return { sales: await this.hq.sales(id, session.user.id, query) };
  }

  @Get(':id/hq/trend')
  @ApiOperation({ summary: 'HQ sales per day or week, per currency' })
  @ApiOkResponse({ type: HqTrendResponseDto })
  async trend(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqTrendQueryDto,
  ): Promise<HqTrendResponseDto> {
    return { trend: await this.hq.trend(id, session.user.id, query) };
  }

  @Get(':id/hq/top-items')
  @ApiOperation({
    summary: 'HQ top items by style, or one style by variant',
  })
  @ApiOkResponse({ type: HqTopItemsResponseDto })
  async topItems(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqTopItemsQueryDto,
  ): Promise<HqTopItemsResponseDto> {
    return { topItems: await this.hq.topItems(id, session.user.id, query) };
  }

  @Get(':id/hq/compare')
  @ApiOperation({ summary: 'HQ outlets compared with the previous period' })
  @ApiOkResponse({ type: HqCompareResponseDto })
  async compare(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqCompareQueryDto,
  ): Promise<HqCompareResponseDto> {
    return { comparison: await this.hq.compare(id, session.user.id, query) };
  }

  @Get(':id/hq/stock')
  @ApiOperation({
    summary:
      'HQ stock by style/variant or SKU × outlet: on hand, value at cost, in transit',
  })
  @ApiOkResponse({ type: HqStockResponseDto })
  async stock(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqStockQueryDto,
  ): Promise<HqStockResponseDto> {
    return { stock: await this.hq.stock(id, session.user.id, query) };
  }

  @Get(':id/hq/transfers')
  @ApiOperation({
    summary:
      'HQ transfers: requested, in transit (ageing, value at cost), received and discrepancies per outlet',
  })
  @ApiOkResponse({ type: HqTransfersResponseDto })
  async transfers(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqTransfersQueryDto,
  ): Promise<HqTransfersResponseDto> {
    return {
      transfers: await this.oversight.transfers(id, session.user.id, query),
    };
  }

  @Get(':id/hq/purchasing')
  @ApiOperation({
    summary:
      'HQ purchasing per outlet: open POs, receipts to bill, payables and ageing, advances',
  })
  @ApiOkResponse({ type: HqPurchasingResponseDto })
  async purchasing(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqPurchasingQueryDto,
  ): Promise<HqPurchasingResponseDto> {
    return {
      purchasing: await this.oversight.purchasing(id, session.user.id, query),
    };
  }
}
