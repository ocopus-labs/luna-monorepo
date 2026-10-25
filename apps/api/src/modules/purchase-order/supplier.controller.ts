import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  businessFinanceContext,
  clampPagination,
  formatDateOnlyInTz,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PrismaService } from 'src/modules/prisma';
import { SupplierService, type SupplierActor } from './supplier.service';
import {
  CreateSupplierDto,
  SupplierBankResponseDto,
  SupplierExportQueryDto,
  SupplierListQueryDto,
  SupplierListResponseDto,
  SupplierResponseDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface SupplierRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const contextOf = (req: SupplierRequest) => ({
  ipAddress: req?.ip,
  userAgent: req?.headers?.['user-agent'] as string | undefined,
});

const roleOf = (req: SupplierRequest) => req?.businessUser?.role ?? null;

const actorOf = (
  session: UserSession,
  req: SupplierRequest,
): SupplierActor => ({
  userId: session.user.id,
  role: roleOf(req),
  context: contextOf(req),
});

/**
 * Suppliers (PRD 09 §5.2, BE-21; RX-02 supplier v2): reads for any member
 * (money fields hidden from STAFF), writes MGR+, the CSV and the bank details
 * MGR+ and ACCOUNTANT, behind the `inventory` feature like the rest of
 * purchasing until lane A gates it as `purchasing`.
 */
@Controller('business/:businessId/suppliers')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class SupplierController {
  constructor(
    private readonly suppliers: SupplierService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ApiOkResponse({ type: SupplierListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: SupplierListQueryDto,
    @Req() req: SupplierRequest,
  ): Promise<SupplierListResponseDto> {
    const page = clampPagination(query.limit, query.offset);
    return this.suppliers.list(
      businessId,
      { q: query.q, status: query.status, ...page },
      roleOf(req),
    );
  }

  /**
   * The supplier list as CSV (RX-02): MGR+ and ACCOUNTANT. No bank details.
   * More than the cap is a 413 `EXPORT_TOO_LARGE`. Audited.
   */
  @Get('export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  async exportCsv(
    @Param('businessId') businessId: string,
    @Query() query: SupplierExportQueryDto,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
    @Res() res: Response,
  ) {
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const { csv } = await this.suppliers.exportCsv(
      businessId,
      { status: query.status },
      actorOf(session, req),
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="suppliers-${formatDateOnlyInTz(new Date(), timeZone)}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }

  @Get(':id')
  @ApiOkResponse({ type: SupplierResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: SupplierRequest,
  ): Promise<SupplierResponseDto> {
    return { supplier: await this.suppliers.get(businessId, id, roleOf(req)) };
  }

  /**
   * The supplier's full bank details, to pay them (RX-02): MGR+ and
   * ACCOUNTANT. Each read writes a `supplier.bank_viewed` audit row (no
   * values). `no-store`: never cached.
   */
  @Get(':id/bank')
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  @ApiOkResponse({ type: SupplierBankResponseDto })
  async bank(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SupplierBankResponseDto> {
    res.set('Cache-Control', 'no-store');
    return {
      bank: await this.suppliers.bankDetails(
        businessId,
        id,
        actorOf(session, req),
      ),
    };
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: SupplierResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSupplierDto,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<SupplierResponseDto> {
    return {
      supplier: await this.suppliers.create(
        businessId,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Patch(':id')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: SupplierResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<SupplierResponseDto> {
    return {
      supplier: await this.suppliers.update(
        businessId,
        id,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...MANAGERS)
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<void> {
    await this.suppliers.remove(businessId, id, actorOf(session, req));
  }
}
