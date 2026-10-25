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
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { Gstr1QueryDto, Gstr1SummaryResponseDto } from '../dto/gstr1.dto';
import { GSTR1_ROLES, Gstr1Service } from './gstr1.service';

/**
 * RX-26: GSTR-1 for the business's GSTIN (and the caller's other outlets on
 * it), one month. Never plan- or feature-gated (GST exports never are,
 * retail-erp-plan §8 Q8): the GST report roles only.
 */
@Controller('business/:businessId/tax/gstr1')
@UsePipes(new ValidationPipe({ transform: true }))
export class Gstr1Controller {
  constructor(private readonly gstr1: Gstr1Service) {}

  /** Totals per section, Table 13, problems and the summary check. No buyers. */
  @Get()
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({ type: Gstr1SummaryResponseDto })
  async summary(
    @Param('businessId') businessId: string,
    @Query() query: Gstr1QueryDto,
    @Session() session: UserSession,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Gstr1SummaryResponseDto> {
    res.setHeader('Cache-Control', 'no-store');
    return {
      summary: await this.gstr1.summary(
        businessId,
        session.user.id,
        query.period,
      ),
    };
  }

  /**
   * The GSTR-1 JSON as the GST offline tool writes it (schema v4.1), to
   * upload on the portal. Carries buyers' GSTINs: never cached; each
   * download leaves an audit row.
   */
  @Get('file')
  @AllowClosingBusiness()
  @BusinessRoles(...GSTR1_ROLES)
  @ApiOkResponse({
    description: 'The GSTR-1 offline-tool JSON file (attachment).',
    content: { 'application/json': { schema: { type: 'object' } } },
  })
  async file(
    @Param('businessId') businessId: string,
    @Query() query: Gstr1QueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Record<string, unknown>> {
    const result = await this.gstr1.file(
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
    return result.file as unknown as Record<string, unknown>;
  }
}
