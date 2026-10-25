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
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PurchaseBillService } from './purchase-bill.service';
import type { PurchaseActor } from './purchase-order.service';
import {
  CancelPurchaseBillDto,
  CreatePurchaseBillDto,
  PurchaseBillBillableQueryDto,
  PurchaseBillBillableResponseDto,
  PurchaseBillListQueryDto,
  PurchaseBillListResponseDto,
  PurchaseBillPreviewDto,
  PurchaseBillResponseDto,
  PurchaseRegisterQueryDto,
  ReleasePurchaseBillDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

const OWNERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
] as const;

interface BillRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: BillRequest): PurchaseActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Purchase bills (RX-05, retail-ERP plan §6 lane A). Gated on `purchasing`,
 * which `inventory` covers (RX-01 alias). Bills are cost documents: reads
 * and the register for MANAGER+ and ACCOUNTANT; entering, previewing and
 * cancelling a held bill for MANAGER+; releasing a held bill (accepting a
 * mismatch) for owners. STAFF never see them. Uncached. Online only (a
 * back-office document; the offline transport refuses writes).
 */
@Controller('business/:businessId/purchase-bills')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('purchasing')
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class PurchaseBillController {
  constructor(private readonly bills: PurchaseBillService) {}

  @Get()
  @ApiOkResponse({ type: PurchaseBillListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: PurchaseBillListQueryDto,
  ): Promise<PurchaseBillListResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.bills.list(businessId, {
      status: query.status,
      supplierId: query.supplierId,
      q: query.q,
      limit,
      offset,
    });
  }

  @Get('billable')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseBillBillableResponseDto })
  async billable(
    @Param('businessId') businessId: string,
    @Query() query: PurchaseBillBillableQueryDto,
  ): Promise<PurchaseBillBillableResponseDto> {
    return this.bills.billable(businessId, query.supplierId, query.receiptId);
  }

  @Get('register')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  async register(
    @Param('businessId') businessId: string,
    @Query() query: PurchaseRegisterQueryDto,
    @Session() session: UserSession,
    @Req() req: BillRequest,
    @Res() res: Response,
  ) {
    const { csv } = await this.bills.registerCsv(
      businessId,
      { from: query.from, to: query.to, status: query.status },
      actorOf(session, req),
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="purchase-register-${query.from}-to-${query.to}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }

  @Get(':id')
  @ApiOkResponse({ type: PurchaseBillResponseDto })
  async findOne(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ): Promise<PurchaseBillResponseDto> {
    return { bill: await this.bills.findById(businessId, id) };
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseBillPreviewDto })
  async preview(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseBillDto,
    @Session() session: UserSession,
    @Req() req: BillRequest,
  ): Promise<PurchaseBillPreviewDto> {
    return this.bills.preview(businessId, dto, actorOf(session, req));
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: PurchaseBillResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseBillDto,
    @Session() session: UserSession,
    @Req() req: BillRequest,
  ): Promise<PurchaseBillResponseDto> {
    return this.bills.create(businessId, dto, actorOf(session, req));
  }

  @Post(':id/release')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: PurchaseBillResponseDto })
  async release(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ReleasePurchaseBillDto,
    @Session() session: UserSession,
    @Req() req: BillRequest,
  ): Promise<PurchaseBillResponseDto> {
    return this.bills.release(businessId, id, dto.note, actorOf(session, req));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseBillResponseDto })
  async cancel(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: CancelPurchaseBillDto,
    @Session() session: UserSession,
    @Req() req: BillRequest,
  ): Promise<PurchaseBillResponseDto> {
    return this.bills.cancel(businessId, id, dto.reason, actorOf(session, req));
  }
}
