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
import { VendorPaymentService } from './vendor-payment.service';
import { PayablesService } from './payables.service';
import type { PurchaseActor } from './purchase-order.service';
import {
  ApplyVendorPaymentDto,
  CreateVendorPaymentDto,
  EmailSupplierStatementDto,
  PayablesQueryDto,
  PayablesResponseDto,
  SupplierPayableDetailDto,
  SupplierStatementDto,
  SupplierStatementEmailResponseDto,
  SupplierStatementQueryDto,
  VendorPaymentListQueryDto,
  VendorPaymentListResponseDto,
  VendorPaymentResponseDto,
  VoidVendorPaymentDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface PayRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: PayRequest): PurchaseActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Vendor payments (RX-07, retail-ERP plan §6 lane A). Gated on `purchasing`
 * (covered by `inventory`, as bills and returns). Money documents: reads for
 * MANAGER+ and ACCOUNTANT; recording a payment and applying an advance for
 * MANAGER+; voiding one entered by mistake (RX-07b) for MANAGER+ too.
 * STAFF never see them. Uncached. Online only (a back-office document; the
 * offline transport refuses writes).
 */
@Controller('business/:businessId/vendor-payments')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('purchasing')
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class VendorPaymentController {
  constructor(private readonly payments: VendorPaymentService) {}

  @Get()
  @ApiOkResponse({ type: VendorPaymentListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: VendorPaymentListQueryDto,
  ): Promise<VendorPaymentListResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.payments.list(businessId, {
      supplierId: query.supplierId,
      method: query.method,
      q: query.q,
      advance: !!query.advance,
      status: query.status,
      limit,
      offset,
    });
  }

  @Get(':id')
  @ApiOkResponse({ type: VendorPaymentResponseDto })
  async findOne(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ): Promise<VendorPaymentResponseDto> {
    return { payment: await this.payments.findById(businessId, id) };
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: VendorPaymentResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateVendorPaymentDto,
    @Session() session: UserSession,
    @Req() req: PayRequest,
  ): Promise<VendorPaymentResponseDto> {
    return this.payments.create(businessId, dto, actorOf(session, req));
  }

  /** Apply what is left of a payment (its advance) to bills. */
  @Post(':id/allocations')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: VendorPaymentResponseDto })
  async apply(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ApplyVendorPaymentDto,
    @Session() session: UserSession,
    @Req() req: PayRequest,
  ): Promise<VendorPaymentResponseDto> {
    return this.payments.apply(businessId, id, dto, actorOf(session, req));
  }

  /**
   * RX-07b: void a payment entered by mistake (reason required). Its bills
   * owe again, its advance is gone, a drawer payout goes back into the same
   * open session and the books reverse it. Voiding twice is a 409.
   */
  @Post(':id/void')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: VendorPaymentResponseDto })
  async voidPayment(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: VoidVendorPaymentDto,
    @Session() session: UserSession,
    @Req() req: PayRequest,
  ): Promise<VendorPaymentResponseDto> {
    return this.payments.voidPayment(
      businessId,
      id,
      dto.reason,
      actorOf(session, req),
    );
  }
}

/**
 * Payables (RX-07): what the business owes each supplier, ageing (business
 * time zone) and the supplier statement (JSON, PDF, email). Gated on
 * `purchasing`; MANAGER+ and ACCOUNTANT; emailing the statement MANAGER+.
 * Never the supplier's bank details on a statement.
 */
@Controller('business/:businessId/payables')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('purchasing')
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class PayablesController {
  constructor(private readonly payables: PayablesService) {}

  @Get()
  @ApiOkResponse({ type: PayablesResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: PayablesQueryDto,
  ): Promise<PayablesResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.payables.list(businessId, {
      q: query.q,
      filter: query.filter,
      limit,
      offset,
    });
  }

  @Get('suppliers/:supplierId')
  @ApiOkResponse({ type: SupplierPayableDetailDto })
  async supplier(
    @Param('businessId') businessId: string,
    @Param('supplierId') supplierId: string,
  ): Promise<SupplierPayableDetailDto> {
    return this.payables.supplierDetail(businessId, supplierId);
  }

  @Get('suppliers/:supplierId/statement')
  @ApiOkResponse({ type: SupplierStatementDto })
  async statement(
    @Param('businessId') businessId: string,
    @Param('supplierId') supplierId: string,
    @Query() query: SupplierStatementQueryDto,
  ): Promise<SupplierStatementDto> {
    return this.payables.statement(businessId, supplierId, query);
  }

  /** The statement as a PDF (never bank details). */
  @Get('suppliers/:supplierId/statement/pdf')
  @AllowClosingBusiness()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async statementPdf(
    @Param('businessId') businessId: string,
    @Param('supplierId') supplierId: string,
    @Query() query: SupplierStatementQueryDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.payables.statementPdf(
      businessId,
      supplierId,
      query,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }

  @Post('suppliers/:supplierId/statement/email')
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: SupplierStatementEmailResponseDto })
  async emailStatement(
    @Param('businessId') businessId: string,
    @Param('supplierId') supplierId: string,
    @Body() dto: EmailSupplierStatementDto,
    @Session() session: UserSession,
    @Req() req: PayRequest,
  ): Promise<SupplierStatementEmailResponseDto> {
    const { sentTo } = await this.payables.emailStatement(
      businessId,
      supplierId,
      dto,
      actorOf(session, req),
    );
    return { message: `Emailed to ${sentTo}`, sentTo };
  }
}
