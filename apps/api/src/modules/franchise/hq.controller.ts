import {
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiOkResponse, ApiOperation, ApiProduces } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { HqReportingService } from './hq-reporting.service';
import { HqOversightService } from './hq-oversight.service';
import { HqPnlService } from './hq-pnl.service';
import { hqPnlCsv } from './hq-pnl';
import { HqBalanceSheetService } from './hq-balance-sheet.service';
import { hqBalanceSheetCsv } from './hq-balance-sheet';
import {
  HqBalanceSheetQueryDto,
  HqBalanceSheetResponseDto,
  HqPnlQueryDto,
  HqPnlResponseDto,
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
    private readonly pnl: HqPnlService,
    private readonly balanceSheets: HqBalanceSheetService,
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

  @Get(':id/hq/profit-and-loss')
  @ApiOperation({
    summary:
      'HQ profit and loss from the outlets’ journals: per outlet, and the brand per currency with inter-branch transfers eliminated',
  })
  @ApiOkResponse({ type: HqPnlResponseDto })
  async profitAndLoss(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqPnlQueryDto,
  ): Promise<HqPnlResponseDto> {
    return {
      profitAndLoss: await this.pnl.profitAndLoss(id, session.user.id, query),
    };
  }

  /** The same report as CSV (one block per currency); audited at each outlet in it. */
  @Get(':id/hq/profit-and-loss/export')
  // Two journal reads over every outlet plus one audit row each: a few a minute.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'The HQ P&L as CSV, one block per currency.',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  async profitAndLossExport(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqPnlQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const report = await this.pnl.profitAndLoss(id, session.user.id, query);
    if (!report.money) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your HQ role does not see money figures.',
      });
    }
    const rows = report.currencies.reduce((n, c) => n + c.rows.length, 0);
    await this.pnl.recordExport(report, {
      userId: session.user.id,
      format: 'csv',
      rows,
      filters: {
        scope: 'hq',
        franchiseId: id,
        ...(report.compare ? { compare: report.compare } : {}),
      },
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent: req.headers['user-agent'],
    });
    const name = `hq-profit-and-loss-${report.from}_to_${report.to}`;
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(hqPnlCsv(report));
  }

  @Get(':id/hq/balance-sheet')
  @ApiOperation({
    summary:
      'HQ balance sheet from the outlets’ journals as at a date: per outlet, and the brand per currency with branch accounts between the outlets merged',
  })
  @ApiOkResponse({ type: HqBalanceSheetResponseDto })
  async balanceSheet(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqBalanceSheetQueryDto,
  ): Promise<HqBalanceSheetResponseDto> {
    return {
      balanceSheet: await this.balanceSheets.balanceSheet(
        id,
        session.user.id,
        query,
      ),
    };
  }

  /** The same report as CSV (one block per currency); audited at each outlet in it. */
  @Get(':id/hq/balance-sheet/export')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'The HQ balance sheet as CSV, one block per currency.',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  async balanceSheetExport(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqBalanceSheetQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const report = await this.balanceSheets.balanceSheet(
      id,
      session.user.id,
      query,
    );
    if (!report.money) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your HQ role does not see money figures.',
      });
    }
    await this.balanceSheets.recordExport(report, {
      userId: session.user.id,
      format: 'csv',
      rows: report.currencies.reduce((n, c) => n + c.rows.length, 0),
      filters: { scope: 'hq', franchiseId: id },
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent: req.headers['user-agent'],
    });
    const name = `hq-balance-sheet-${report.asOf}`;
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(hqBalanceSheetCsv(report));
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
