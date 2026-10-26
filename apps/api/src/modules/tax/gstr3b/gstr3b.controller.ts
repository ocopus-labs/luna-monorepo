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
import type { Request, Response } from 'express';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { Gstr1QueryDto } from '../dto/gstr1.dto';
import { Gstr3bSummaryResponseDto } from '../dto/gstr3b.dto';
import { GSTR1_ROLES } from '../gstr1';
import { Gstr3bService } from './gstr3b.service';

/**
 * RX-27: GSTR-3B for the business's GSTIN (and the caller's other outlets on
 * it, as GSTR-1), one month, plus the month's purchase / ITC register.
 * Never plan- or feature-gated (retail-erp-plan §8 Q8): the GST report
 * roles only (MANAGER+, ACCOUNTANT).
 */
@Controller('business/:businessId/tax/gstr3b')
@UsePipes(new ValidationPipe({ transform: true }))
export class Gstr3bController {
  constructor(private readonly gstr3b: Gstr3bService) {}

  /** Tables 3.1–6.1 and the check against GSTR-1. No suppliers. */
  @Get()
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({ type: Gstr3bSummaryResponseDto })
  async summary(
    @Param('businessId') businessId: string,
    @Query() query: Gstr1QueryDto,
    @Session() session: UserSession,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Gstr3bSummaryResponseDto> {
    res.setHeader('Cache-Control', 'no-store');
    return {
      summary: await this.gstr3b.summary(
        businessId,
        session.user.id,
        query.period,
      ),
    };
  }

  /** The return in GSTN key names, a reference for the CA (not a filing file). */
  @Get('file')
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({
    description: 'The GSTR-3B reference JSON (attachment).',
    content: { 'application/json': { schema: { type: 'object' } } },
  })
  async file(
    @Param('businessId') businessId: string,
    @Query() query: Gstr1QueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Record<string, unknown>> {
    const result = await this.gstr3b.file(
      businessId,
      session.user.id,
      query.period,
      {
        ipAddress: resolveClientIp(req) ?? undefined,
        userAgent: req.headers['user-agent'],
      },
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.filename}"`,
    );
    return result.file;
  }

  /** The month's purchase / ITC register, document-wise (suppliers' GSTINs). */
  @Get('itc-register')
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  async itcRegister(
    @Param('businessId') businessId: string,
    @Query() query: Gstr1QueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { csv, filename } = await this.gstr3b.registerCsv(
      businessId,
      session.user.id,
      query.period,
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
