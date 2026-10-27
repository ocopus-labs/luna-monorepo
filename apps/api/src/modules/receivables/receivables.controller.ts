import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  ActorThrottle,
  AllowClosingBusiness,
  BusinessRoles,
  clampPagination,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  ReceivablesService,
  type ReceivableActor,
} from './receivables.service';
import {
  ApplyCustomerReceiptDto,
  CreateCustomerReceiptDto,
  CustomerCreditCheckDto,
  CustomerCreditCheckQueryDto,
  CustomerCreditResponseDto,
  CustomerReceiptListQueryDto,
  CustomerReceiptListResponseDto,
  CustomerReceiptResponseDto,
  CustomerReceivableDetailDto,
  CustomerStatementEmailResponseDto,
  EmailCustomerStatementDto,
  ReceivableStatementDto,
  ReceivableStatementQueryDto,
  ReceivablesQueryDto,
  ReceivablesResponseDto,
  UpdateCustomerCreditDto,
  VoidCustomerReceiptDto,
} from './dto/receivables.dto';

/**
 * The till's credit check, per signed-in user and business: a cashier asks
 * once or twice per bill; this keeps anyone from probing a customer's credit
 * left by trying amounts (STAFF never see the figure itself).
 */
const CREDIT_CHECK_THROTTLE = {
  scope: 'receivables-credit-check',
  limits: {
    minute: { ttl: 60_000, limit: 12 },
    hour: { ttl: 3_600_000, limit: 120 },
  },
};

/** Spelled out: the capability generator reads these statically. */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReqLike): ReceivableActor => ({
  userId: session.user.id,
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Receivables on account (RX-31, retail-erp-plan §6 lane E): what customers
 * owe on account, ageing (business time zone), the customer statement and
 * customer receipts. Money figures: reads for MANAGER+ and ACCOUNTANT;
 * receipts and applying an advance for MANAGER+ and ACCOUNTANT (QA-F3
 * ACC-3, bookkeeping); credit terms and voiding a receipt (RX-31b) for
 * MANAGER+. STAFF see
 * only the till's credit check (whether a bill fits, never the room left).
 * Not gated on a feature: nothing goes on account until a manager gives a
 * customer a credit limit. Online only (the offline transport refuses
 * writes; `customer.receipt` is an offline-refused command kind).
 */
@Controller('business/:businessId/receivables')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class ReceivablesController {
  constructor(private readonly receivables: ReceivablesService) {}

  @Get()
  @ApiOkResponse({ type: ReceivablesResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: ReceivablesQueryDto,
  ): Promise<ReceivablesResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.receivables.list(businessId, {
      q: query.q,
      filter: query.filter,
      limit,
      offset,
    });
  }

  @Get('receipts')
  @ApiOkResponse({ type: CustomerReceiptListResponseDto })
  async listReceipts(
    @Param('businessId') businessId: string,
    @Query() query: CustomerReceiptListQueryDto,
  ): Promise<CustomerReceiptListResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.receivables.listReceipts(businessId, {
      customerId: query.customerId,
      from: query.from,
      to: query.to,
      method: query.method,
      status: query.status,
      advance: !!query.advance,
      limit,
      offset,
    });
  }

  @Post('receipts')
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  @ApiCreatedResponse({ type: CustomerReceiptResponseDto })
  async createReceipt(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCustomerReceiptDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<CustomerReceiptResponseDto> {
    return this.receivables.createReceipt(
      businessId,
      dto,
      actorOf(session, req),
    );
  }

  @Get('receipts/:receiptId')
  @ApiOkResponse({ type: CustomerReceiptResponseDto })
  async findReceipt(
    @Param('businessId') businessId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
  ): Promise<CustomerReceiptResponseDto> {
    return {
      receipt: await this.receivables.findReceipt(businessId, receiptId),
    };
  }

  /** RX-31b: one receipt as a PDF (customer name and GSTIN only). */
  @Get('receipts/:receiptId/pdf')
  @AllowClosingBusiness()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async receiptPdf(
    @Param('businessId') businessId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.receivables.receiptPdf(
      businessId,
      receiptId,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }

  /**
   * RX-31b: void a receipt entered by mistake (MANAGER+, reason required).
   * Its bills owe again, its advance is gone, drawer cash comes back out of
   * the same open session and the books reverse it. Voiding twice is a 409.
   */
  @Post('receipts/:receiptId/void')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: CustomerReceiptResponseDto })
  async voidReceipt(
    @Param('businessId') businessId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Body() dto: VoidCustomerReceiptDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<CustomerReceiptResponseDto> {
    return this.receivables.voidReceipt(
      businessId,
      receiptId,
      dto.reason,
      actorOf(session, req),
    );
  }

  /** Apply what is left of a receipt (its advance) to on-account bills. */
  @Post('receipts/:receiptId/allocations')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  @ApiOkResponse({ type: CustomerReceiptResponseDto })
  async applyReceipt(
    @Param('businessId') businessId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Body() dto: ApplyCustomerReceiptDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<CustomerReceiptResponseDto> {
    return this.receivables.applyReceipt(
      businessId,
      receiptId,
      dto,
      actorOf(session, req),
    );
  }

  @Get('customers/:customerId')
  @ApiOkResponse({ type: CustomerReceivableDetailDto })
  async customer(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ): Promise<CustomerReceivableDetailDto> {
    return this.receivables.customerDetail(businessId, customerId);
  }

  @Get('customers/:customerId/statement')
  @ApiOkResponse({ type: ReceivableStatementDto })
  async statement(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: ReceivableStatementQueryDto,
  ): Promise<ReceivableStatementDto> {
    return this.receivables.statement(businessId, customerId, query);
  }

  /** QA ACC-5: the statement as a PDF (name and GSTIN only). */
  @Get('customers/:customerId/statement/pdf')
  @AllowClosingBusiness()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async statementPdf(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: ReceivableStatementQueryDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.receivables.statementPdf(
      businessId,
      customerId,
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

  /** QA ACC-5: email the statement PDF to the customer (bookkeeping roles). */
  @Post('customers/:customerId/statement/email')
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  @ApiCreatedResponse({ type: CustomerStatementEmailResponseDto })
  async emailStatement(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: EmailCustomerStatementDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<CustomerStatementEmailResponseDto> {
    const { sentTo } = await this.receivables.emailStatement(
      businessId,
      customerId,
      dto,
      actorOf(session, req),
    );
    return { message: `Emailed to ${sentTo}`, sentTo };
  }

  /** A customer's credit terms (null limit = no credit). */
  @Patch('customers/:customerId/credit')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: CustomerCreditResponseDto })
  async updateCredit(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: UpdateCustomerCreditDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<CustomerCreditResponseDto> {
    return {
      credit: await this.receivables.updateCredit(
        businessId,
        customerId,
        dto,
        actorOf(session, req),
      ),
    };
  }

  /**
   * The till's check before it offers "On account": STAFF too (they take
   * payments), but only MANAGER+ / ACCOUNTANT get the room left.
   */
  @Get('customers/:customerId/credit-check')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ActorThrottle(CREDIT_CHECK_THROTTLE)
  @ApiOkResponse({ type: CustomerCreditCheckDto })
  async creditCheck(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: CustomerCreditCheckQueryDto,
    @Req() req: ReqLike,
  ): Promise<CustomerCreditCheckDto> {
    return this.receivables.creditCheck(
      businessId,
      customerId,
      query.amount,
      req?.businessUser?.role ?? null,
    );
  }
}
