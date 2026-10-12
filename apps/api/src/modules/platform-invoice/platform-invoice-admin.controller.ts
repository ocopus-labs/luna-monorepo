import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { UserSession } from 'src/lib/common';
import { AdminTwoFactorGuard } from 'src/modules/admin/admin-two-factor.guard';
import { PlatformInvoiceService } from './platform-invoice.service';
import {
  AdminPlatformInvoiceListDto,
  AdminPlatformInvoiceQueryDto,
} from './dto/platform-invoice.dto';

/**
 * Every Ocopus Labs-issued invoice and credit note, across businesses (BE-INV-09).
 * SUPER_ADMIN with two-step verification, like the rest of the console. The
 * list carries no buyer name or GSTIN; the PDF does, and opening it writes a
 * platform audit row.
 */
@Controller('admin/billing/invoices')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class PlatformInvoiceAdminController {
  constructor(private readonly invoices: PlatformInvoiceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AdminPlatformInvoiceListDto })
  list(
    @Query() q: AdminPlatformInvoiceQueryDto,
  ): Promise<AdminPlatformInvoiceListDto> {
    return this.invoices.adminList(q);
  }

  @Get(':id/pdf')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'The tax invoice or credit note as a PDF (audited).',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async pdf(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ua = req.headers['user-agent'];
    const { buffer, filename } = await this.invoices.adminPdf(id, {
      adminId: session.user.id,
      ipAddress: req.ip,
      userAgent: typeof ua === 'string' ? ua : ua?.[0],
    });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }
}
