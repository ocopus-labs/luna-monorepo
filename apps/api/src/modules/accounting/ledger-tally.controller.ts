import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { AccountingService } from './accounting.service';
import { ACCOUNTING_ROLES } from './accounting.controller';
import {
  AccountingExportListQueryDto,
  AccountingExportListResponseDto,
  CreateAccountingExportResponseDto,
  CreateTallyExportDto,
} from './dto';

/**
 * RX-32: Finance › Books › Export to Tally. The TallyPrime file (masters +
 * vouchers) built from the journal for a period, its history and repeat
 * downloads. Same readers as the books (MANAGER+, ACCOUNTANT), behind the
 * books' own feature (`accounting-ledgers`, PRO, §8 Q8). Every export and
 * download is audited (`finance.accounting.export` / `.download`, provider
 * `tally`). The same file is also on Finance › Exports (`accounting/export`
 * with provider `tally`, gated `accounting-integrations`).
 */
@Controller('business/:businessId/ledger/tally')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('accounting-ledgers')
export class LedgerTallyController {
  constructor(private readonly accounting: AccountingService) {}

  @Post('exports')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiCreatedResponse({ type: CreateAccountingExportResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateTallyExportDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<CreateAccountingExportResponseDto> {
    const row = await this.accounting.createExport(
      businessId,
      'tally',
      dto.from,
      dto.to,
      actorOf(session, req),
      { planChecked: true },
    );
    return { message: 'Export generated successfully', export: row };
  }

  @Get('exports')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiOkResponse({ type: AccountingExportListResponseDto })
  list(
    @Param('businessId') businessId: string,
    @Query() query: AccountingExportListQueryDto,
  ): Promise<AccountingExportListResponseDto> {
    const p = clampPagination(query.limit, query.offset);
    return this.accounting.getExports(businessId, p.limit, p.offset, 'tally');
  }

  @Get('exports/:id/download')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiOkResponse({
    description: 'The TallyPrime import file (XML).',
    content: {
      'application/xml': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async download(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, mimeType, filename } = await this.accounting.downloadExport(
      businessId,
      id,
      actorOf(session, req),
      { provider: 'tally' },
    );
    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'no-store',
    });
    return res.send(buffer);
  }
}

const actorOf = (session: UserSession, req: Request) => ({
  userId: session.user.id,
  ipAddress: resolveClientIp(req) ?? undefined,
  userAgent: req.headers['user-agent'],
});
