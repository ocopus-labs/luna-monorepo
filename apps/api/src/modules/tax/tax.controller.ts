import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  Param,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiParam,
  getSchemaPath,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import {
  GstSummaryQueryDto,
  GstSummaryResponseDto,
  TaxExportQueryDto,
  TaxReportResponseDto,
  TaxSettingsResponseDto,
  UpdateTaxSettingsDto,
  ValidateRegistrationDto,
} from './dto';
import {
  AllowClosingBusiness,
  BusinessRoles,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/** GST summary and tax export: MANAGER+ and ACCOUNTANT (finance-brief §3, D3). */
const TAX_REPORT_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

@Controller('business/:businessId/tax')
@UsePipes(new ValidationPipe({ transform: true }))
export class TaxController {
  constructor(
    private readonly taxService: TaxService,
    private readonly taxExportService: TaxExportService,
  ) {}

  @Get('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: TaxSettingsResponseDto })
  async getSettings(@Param('businessId') businessId: string) {
    const settings = await this.taxService.getSettings(businessId);
    return { settings };
  }

  @Put('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: TaxSettingsResponseDto })
  async updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateTaxSettingsDto,
    @Session() session: UserSession,
  ) {
    const settings = await this.taxService.updateSettings(
      businessId,
      dto as Partial<import('./interfaces').TaxSettings>,
      session.user.id,
    );
    return { settings };
  }

  @Post('validate')
  @ApiParam({ name: 'businessId', type: String })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async validateRegistration(@Body() dto: ValidateRegistrationDto) {
    const result = await this.taxService.validateRegistration(
      dto.regime,
      dto.registrationNumber,
    );
    return result;
  }

  @Get('regimes')
  @ApiParam({ name: 'businessId', type: String })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getRegimes() {
    const regimes = this.taxService.getRegimes();
    return { regimes };
  }

  /**
   * The month's (or any range's) GST return in brief (finance-brief §5.4):
   * invoices dated by when they were fully paid, credit notes by when they
   * were refunded, net liability. Accountants read it without tax settings
   * (FIN-FR-47). 409 `GST_NOT_ENABLED` for a business not on GST.
   */
  @Get('gst-summary')
  @BusinessRoles(...TAX_REPORT_ROLES)
  @ApiOkResponse({ type: GstSummaryResponseDto })
  async getGstSummary(
    @Param('businessId') businessId: string,
    @Query() query: GstSummaryQueryDto,
  ): Promise<GstSummaryResponseDto> {
    const summary = await this.taxService.getGstSummary(
      businessId,
      query.from,
      query.to,
    );
    return { summary };
  }

  /**
   * The tax return as JSON (preview) or CSV (download). Accountants file
   * returns, so they export too (BE-30, Q67, D3). The filename comes from the
   * parsed range (BE-FIN-31); each export leaves an audit row (BE-FIN-30).
   */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(...TAX_REPORT_ROLES)
  @ApiExtraModels(TaxReportResponseDto)
  @ApiOkResponse({
    description:
      '`format=json`: the return; `format=csv`: the same as a CSV file.',
    content: {
      'application/json': {
        schema: { $ref: getSchemaPath(TaxReportResponseDto) },
      },
      'text/csv': { schema: { type: 'string' } },
    },
  })
  async exportReport(
    @Param('businessId') businessId: string,
    @Query() query: TaxExportQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const format = query.format ?? 'json';
    const result = await this.taxExportService.exportTaxReport(
      businessId,
      query.from,
      query.to,
      format,
      {
        userId: session.user.id,
        ipAddress: resolveClientIp(req) ?? undefined,
        userAgent: req.headers['user-agent'],
      },
    );

    if (format === 'csv' && result.csv !== undefined) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${result.filename}"`,
      );
      res.setHeader('Cache-Control', 'no-store');
      return result.csv;
    }

    // The JSON carries buyer names and GSTINs: never cached either.
    res.setHeader('Cache-Control', 'no-store');
    return { report: result.data };
  }
}
