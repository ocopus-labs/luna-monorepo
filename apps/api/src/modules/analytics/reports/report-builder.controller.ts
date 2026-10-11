import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiParam, ApiProduces } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { ReportBuilderService } from './report-builder.service';
import {
  DeleteSavedReportResponseDto,
  ReportDimensionsResponseDto,
  ReportMetricsResponseDto,
  ReportQueryDto,
  ReportQueryResponseDto,
  REPORT_BUILDER_MAX_ROWS,
  SaveReportDto,
  SavedReportResponseDto,
  SavedReportRunResponseDto,
  SavedReportsResponseDto,
} from '../dto/report-builder.dto';

/**
 * The report builder (an17/an18): SA, FO, OWN, MGR (BE-ANA-15/§4; not
 * STAFF, not ACCOUNTANT). Query bodies are validated against the whitelist
 * by the pipe and again by the service.
 */
@Controller('business/:businessId/analytics/reports')
@ApiParam({ name: 'businessId', type: String })
// The report builder is full analytics (plans v2, GROWTH and above).
@RequireBusinessFeature('full-analytics')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
export class ReportBuilderController {
  constructor(
    private readonly reportBuilderService: ReportBuilderService,
    private readonly prisma: PrismaService,
  ) {}

  /** Dimensions and metrics (with labels, formats, additivity) in one call. */
  @Get('dimensions')
  @ApiOkResponse({ type: ReportDimensionsResponseDto })
  getDimensions(): ReportDimensionsResponseDto {
    return {
      dimensions: this.reportBuilderService.getDimensions(),
      metrics: this.reportBuilderService.getMetrics(),
      maxRows: REPORT_BUILDER_MAX_ROWS,
    };
  }

  @Get('metrics')
  @ApiOkResponse({ type: ReportMetricsResponseDto })
  getMetrics(): ReportMetricsResponseDto {
    return { metrics: this.reportBuilderService.getMetrics() };
  }

  @Post('query')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReportQueryResponseDto })
  async executeQuery(
    @Param('businessId') businessId: string,
    @Body() dto: ReportQueryDto,
  ): Promise<ReportQueryResponseDto> {
    return {
      result: await this.reportBuilderService.executeQuery(businessId, dto),
    };
  }

  /**
   * The shown result as CSV (ANL-FR-36): the rows the builder shows plus the
   * server TOTAL row (additive metrics only); a truncated result says so on
   * its first line. Audited (who, range, rows), never the content.
   */
  @Post('query/export')
  @HttpCode(HttpStatus.OK)
  @ApiProduces('text/csv')
  async exportQuery(
    @Param('businessId') businessId: string,
    @Body() dto: ReportQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const result = await this.reportBuilderService.executeQuery(
      businessId,
      dto,
    );
    const csv = this.reportBuilderService.toCsv(result);
    const body = generateCsv(csv.headers, csv.rows);
    await recordExportAudit(this.prisma, {
      restaurantId: businessId,
      userId: session.user.id,
      kind: 'report_builder',
      from: result.meta.from,
      to: result.meta.to,
      format: 'csv',
      rows: result.rows.length,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : undefined,
    });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="report-${result.meta.from}-to-${result.meta.to}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv.preamble ? `${csv.preamble}\n${body}` : body);
  }

  @Post('saved')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SavedReportResponseDto })
  async saveReport(
    @Param('businessId') businessId: string,
    @Body() dto: SaveReportDto,
    @Session() session: UserSession,
  ): Promise<SavedReportResponseDto> {
    return {
      report: await this.reportBuilderService.saveReport(
        businessId,
        dto,
        session.user.id,
      ),
    };
  }

  @Get('saved')
  @ApiOkResponse({ type: SavedReportsResponseDto })
  async getSavedReports(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<SavedReportsResponseDto> {
    return {
      reports: await this.reportBuilderService.getSavedReports(
        businessId,
        session.user.id,
      ),
    };
  }

  @Get('saved/:reportId/run')
  @ApiOkResponse({ type: SavedReportRunResponseDto })
  runSavedReport(
    @Param('businessId') businessId: string,
    @Param('reportId') reportId: string,
    @Session() session: UserSession,
  ): Promise<SavedReportRunResponseDto> {
    return this.reportBuilderService.runSavedReport(
      businessId,
      reportId,
      session.user.id,
    );
  }

  @Delete('saved/:reportId')
  @ApiOkResponse({ type: DeleteSavedReportResponseDto })
  deleteSavedReport(
    @Param('businessId') businessId: string,
    @Param('reportId') reportId: string,
    @Session() session: UserSession,
  ): Promise<DeleteSavedReportResponseDto> {
    return this.reportBuilderService.deleteSavedReport(
      businessId,
      reportId,
      session.user.id,
    );
  }
}
