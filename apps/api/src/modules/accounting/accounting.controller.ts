import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Req,
  Res,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { AccountingService } from './accounting.service';
import {
  AllowClosingBusiness,
  BusinessRoles,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AccountingExportListQueryDto,
  AccountingExportListResponseDto,
  CreateAccountingExportResponseDto,
  CreateExportDto,
} from './dto';

/**
 * Accounting exports: MANAGER+ and ACCOUNTANT (finance-brief §3, D3; the
 * accountant's one "write" is generating an export, which is a read of the
 * books). SUPER_ADMIN matches the other finance controllers (BE-FIN-29).
 */
export const ACCOUNTING_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

const actorOf = (session: UserSession, req: Request) => ({
  userId: session.user.id,
  ipAddress: resolveClientIp(req) ?? undefined,
  userAgent: req.headers['user-agent'],
});

@Controller('business/:businessId/accounting')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class AccountingController {
  private readonly logger = new Logger(AccountingController.name);

  constructor(private readonly accountingService: AccountingService) {}

  @Post('export')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiCreatedResponse({ type: CreateAccountingExportResponseDto })
  async createExport(
    @Param('businessId') businessId: string,
    @Body() dto: CreateExportDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<CreateAccountingExportResponseDto> {
    // Pricing v3 §3.10: the provider's plan check is in the service, so the
    // assistant / MCP path gets it too.
    const exportRecord = await this.accountingService.createExport(
      businessId,
      dto.provider,
      dto.startDate,
      dto.endDate,
      actorOf(session, req),
    );
    return {
      message: 'Export generated successfully',
      export: exportRecord,
    };
  }

  @Get('exports')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiOkResponse({ type: AccountingExportListResponseDto })
  async getExports(
    @Param('businessId') businessId: string,
    @Query() query: AccountingExportListQueryDto,
  ): Promise<AccountingExportListResponseDto> {
    const pagination = clampPagination(query.limit, query.offset);
    const result = await this.accountingService.getExports(
      businessId,
      pagination.limit,
      pagination.offset,
    );
    return result;
  }

  /** The file, any number of times (BE-FIN-19); each download is audited. */
  @Get('exports/:id/download')
  @AllowClosingBusiness()
  @BusinessRoles(...ACCOUNTING_ROLES)
  @ApiOkResponse({
    description: 'The export file (Tally XML, CSV, or QuickBooks IIF).',
    content: {
      'application/xml': { schema: { type: 'string', format: 'binary' } },
      'text/csv': { schema: { type: 'string', format: 'binary' } },
      'text/plain': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async downloadExport(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, mimeType, filename } =
      await this.accountingService.downloadExport(
        businessId,
        id,
        actorOf(session, req),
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
