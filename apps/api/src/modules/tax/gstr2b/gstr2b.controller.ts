import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import {
  Gstr2bHeadsDto,
  Gstr2bImportFormDto,
  Gstr2bImportListResponseDto,
  Gstr2bImportResultDto,
  Gstr2bQueryDto,
  Gstr2bSummaryResponseDto,
} from '../dto/gstr2b.dto';
import { GSTR1_ROLES } from '../gstr1';
import { money } from '../utils/tax-value';
import { Gstr2bFileInterceptor } from './gstr2b-file.interceptor';
import type { ReconHeads } from './gstr2b-reconcile';
import { Gstr2bService, type UploadedGstr2bFile } from './gstr2b.service';

const num = (h: ReconHeads): Gstr2bHeadsDto => ({
  taxable: money(h.taxable),
  igst: money(h.igst),
  cgst: money(h.cgst),
  sgst: money(h.sgst),
  cess: money(h.cess),
  tax: money(h.igst.plus(h.cgst).plus(h.sgst).plus(h.cess)),
});

/**
 * RX-50: GSTR-2B import and ITC reconciliation for the business's GSTIN
 * (and the caller's other outlets on it, as GSTR-1/3B), one month. Never
 * plan- or feature-gated (retail-erp-plan §8 Q8): the GST report roles only
 * (MANAGER+, ACCOUNTANT).
 */
@Controller('business/:businessId/tax/gstr2b')
@UsePipes(new ValidationPipe({ transform: true }))
export class Gstr2bController {
  constructor(private readonly gstr2b: Gstr2bService) {}

  /** The month's reconciliation: GSTR-2B against Luna's input-tax documents. */
  @Get()
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({ type: Gstr2bSummaryResponseDto })
  async summary(
    @Param('businessId') businessId: string,
    @Query() query: Gstr2bQueryDto,
    @Session() session: UserSession,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Gstr2bSummaryResponseDto> {
    res.setHeader('Cache-Control', 'no-store');
    const s = await this.gstr2b.summary(
      businessId,
      session.user.id,
      query.period,
      query.tolerance,
    );
    return {
      summary: {
        ...s,
        rows: s.rows.map((r) => ({
          ...r,
          gstr2b: r.gstr2b ? num(r.gstr2b) : null,
          books: r.books ? num(r.books) : null,
          difference: r.difference ? num(r.difference) : null,
        })),
        totals: s.totals.map((t) => ({
          ...t,
          gstr2b: num(t.gstr2b),
          books: num(t.books),
        })),
        statementItc: num(s.statementItc),
      },
    };
  }

  /** The GSTIN's imported months. */
  @Get('imports')
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({ type: Gstr2bImportListResponseDto })
  async imports(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Gstr2bImportListResponseDto> {
    res.setHeader('Cache-Control', 'no-store');
    return this.gstr2b.listImports(businessId, session.user.id);
  }

  /**
   * Import the GSTR-2B JSON downloaded from the GST portal (one statement,
   * in one or more files). Replaces this outlet's earlier import of the
   * month; the same files again change nothing.
   */
  @Post('import')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...GSTR1_ROLES)
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @UseInterceptors(Gstr2bFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: Gstr2bImportFormDto })
  @ApiOkResponse({ type: Gstr2bImportResultDto })
  @ApiPayloadTooLargeResponse({ description: 'GSTR_2B_IMPORT_TOO_LARGE' })
  async import(
    @Param('businessId') businessId: string,
    @UploadedFiles() files: UploadedGstr2bFile[] | undefined,
    @Body() body: { period?: unknown } | undefined,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<Gstr2bImportResultDto> {
    return this.gstr2b.importFiles(
      businessId,
      session.user.id,
      files,
      typeof body?.period === 'string' ? body.period : undefined,
      {
        ipAddress: resolveClientIp(req) ?? undefined,
        userAgent: req.headers['user-agent'],
      },
    );
  }

  /** The reconciliation as CSV (attachment, `no-store`). */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  async export(
    @Param('businessId') businessId: string,
    @Query() query: Gstr2bQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { csv, filename } = await this.gstr2b.csv(
      businessId,
      session.user.id,
      query.period,
      query.tolerance,
      {
        ipAddress: resolveClientIp(req) ?? undefined,
        userAgent: req.headers['user-agent'],
      },
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    res.send(csv);
  }
}
