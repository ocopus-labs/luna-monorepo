import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
// Direct path: route specs mock the 'src/lib/common' barrel.
import { AllowClosingBusiness } from 'src/lib/common/decorators/allow-inactive-business.decorator';
import { GuestContactInterceptor } from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import type { Request, Response } from 'express';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  BillSplitPreviewResponseDto,
  ConfirmSelfReportResponseDto,
  CreatePaymentResponseDto,
  CreateSplitPaymentResponseDto,
  RefundResponseDto,
  RejectSelfReportResponseDto,
} from './dto/payment-response.dto';
import { PaymentService } from './payment.service';
import {
  DisputeUpiPaymentDto,
  UpiVerificationListResponseDto,
  UpiVerificationQueryDto,
  UpiVerificationResultDto,
} from './dto/upi-verification.dto';
import {
  BillSplitPreviewDto,
  CreatePaymentDto,
  CreateSplitPaymentDto,
  ProcessRefundDto,
  ConfirmSelfReportDto,
  RejectSelfReportDto,
} from './dto';
import {
  FinancePageQueryDto,
  PaymentExportQueryDto,
  PaymentListQueryDto,
  PaymentListResponseDto,
  PaymentRefundListResponseDto,
  PaymentSummaryQueryDto,
  PaymentSummaryResponseDto,
} from './dto/payment-finance.dto';
import {
  ActorThrottle,
  type ActorThrottleOptions,
  BusinessRoles,
  generateCsv,
  clampPagination,
  formatDateOnlyInTz,
  formatTimeInTz,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';

/** Who reads every payment and the summary (BE-FIN-04; ACCOUNTANT per D3). */
const PAYMENT_READ_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * Recording a payment is limited per cashier (signed-in user + business), not
 * per IP: every till in a restaurant shares one NAT address, and the old
 * per-IP 1-per-2s / 5-per-10s limit 429'd 1.5-10 % of cash payments with only
 * two tills (load benchmark bug #4). Single and split payments share the
 * bucket. Double charges are prevented by the idempotency key, not by this.
 *
 * - `short` 4 / 2 s: the worst honest burst is two tender legs posted back to
 *   back, each retried once after a dropped response (the retry is a cheap
 *   409 on the idempotency key, but it still counts).
 * - `medium` 15 / 10 s: a fast cashier closes a bill every ~3 s (3-4 per 10 s,
 *   ~8 with split legs); a manager settling a stack of tabs at close clicks
 *   through about one a second. A client looping on the endpoint is held to
 *   1.5/s.
 * - `long` 60 / 60 s: a payment every second for a whole minute is beyond any
 *   person at a till, so this only ever stops a runaway client.
 *
 * The global per-IP tiers (15/1s, 100/10s, 300/60s) still apply first, as the
 * outer bound for the restaurant's address.
 */
export const PAYMENT_WRITE_THROTTLE: ActorThrottleOptions = {
  scope: 'payments',
  limits: {
    short: { ttl: 2_000, limit: 4 },
    medium: { ttl: 10_000, limit: 15 },
    long: { ttl: 60_000, limit: 60 },
  },
};

@UseInterceptors(GuestContactInterceptor)
@Controller('business/:businessId/payments')
@UsePipes(new ValidationPipe({ transform: true }))
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  @Post()
  @ApiCreatedResponse({ type: CreatePaymentResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @ActorThrottle(PAYMENT_WRITE_THROTTLE)
  async createPayment(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePaymentDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.createPayment(businessId, session.user.id, dto, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      actorRole: req.businessUser?.role,
    });
  }

  /**
   * Split bill (QA P2-1): where the order's split stands (paid parts, what
   * is left of each line) and, with `split`, the share the next payment
   * would cover. Reads only; the payment re-computes it under the lock.
   */
  @Post('split/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillSplitPreviewResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async previewSplit(
    @Param('businessId') businessId: string,
    @Body() dto: BillSplitPreviewDto,
  ) {
    return this.paymentService.previewSplit(businessId, dto);
  }

  @Post('split')
  @ApiCreatedResponse({ type: CreateSplitPaymentResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @ActorThrottle(PAYMENT_WRITE_THROTTLE)
  async createSplitPayment(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSplitPaymentDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.createSplitPayment(
      businessId,
      session.user.id,
      dto,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        actorRole: req.businessUser?.role,
      },
    );
  }

  /**
   * The payment list (BE-FIN-04). MANAGER+ and ACCOUNTANT see every payment;
   * STAFF only with `scope=own_shift` (D12): their own payments since
   * clock-in, customers masked. STAFF without it get 403 ROLE_REQUIRED.
   */
  @Get()
  @ApiOkResponse({ type: PaymentListResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
    USER_ROLES.STAFF,
  )
  async getPayments(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Query() query: PaymentListQueryDto,
    @Req() req: { businessUser?: { role?: string } },
  ) {
    const role = req?.businessUser?.role;
    if (!canSeeRevenue(role) && query.scope !== 'own_shift') {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your role can see only the payments you took in your shift.',
        details: { requiredRoles: PAYMENT_READ_ROLES },
      });
    }
    const pagination = clampPagination(query.limit, query.offset);
    return this.paymentService.getPayments(businessId, {
      method: query.method,
      status: query.status,
      from: query.from,
      to: query.to,
      scope: query.scope,
      actorId: session.user.id,
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  /**
   * CSV of payments (BE-FIN-16): every matching row (paged reads, 413
   * `EXPORT_TOO_LARGE` past the limit), with refunded and net amounts,
   * currency and order type, dated in the business timezone. ACCOUNTANT may
   * download it (D3).
   */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(...PAYMENT_READ_ROLES)
  async exportPayments(
    @Param('businessId') businessId: string,
    @Query() query: PaymentExportQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { rows, timeZone, range } = await this.paymentService.exportPayments(
      businessId,
      {
        status: query.status,
        method: query.method,
        from: query.from ?? query.startDate,
        to: query.to ?? query.endDate,
      },
    );

    const headers = [
      'Payment #',
      'Order #',
      'Date',
      'Time',
      'Order type',
      'Customer',
      'Method',
      'Status',
      'Currency',
      'Amount',
      'Tip',
      'Refunded',
      'Net',
    ];
    const csvRows = rows.map((p) => [
      p.paymentNumber,
      p.orderNumber,
      formatDateOnlyInTz(p.createdAt, timeZone),
      formatTimeInTz(p.createdAt, timeZone),
      p.orderType ?? '',
      p.customerName,
      p.method,
      p.status,
      p.currency,
      p.amount.toFixed(2),
      p.tipAmount.toFixed(2),
      p.refundedAmount.toFixed(2),
      p.netAmount.toFixed(2),
    ]);

    const csv = generateCsv(headers, csvRows);
    // BE-FIN-30: who exported which range, never the rows themselves.
    await this.paymentService.recordExport({
      businessId,
      userId: session.user.id,
      kind: 'payments',
      from: range?.from ?? null,
      to: range?.to ?? null,
      format: 'csv',
      rows: rows.length,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : undefined,
    });
    const stamp = range
      ? `${range.from}_to_${range.to}`
      : formatDateOnlyInTz(new Date(), timeZone);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="payments-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }

  /**
   * Cash-basis summary for a labelled period (BE-FIN-10, D2). MANAGER+ and
   * ACCOUNTANT only (BE-FIN-04). Uncached: the page refetches it after a
   * refund and must see it.
   */
  @Get('summary')
  @ApiOkResponse({ type: PaymentSummaryResponseDto })
  @BusinessRoles(...PAYMENT_READ_ROLES)
  async getPaymentSummary(
    @Param('businessId') businessId: string,
    @Query() query: PaymentSummaryQueryDto,
  ) {
    return this.paymentService.getPaymentSummary(businessId, query);
  }

  /** Every member (the order page needs it); contact details for MANAGER+ / ACCOUNTANT only. */
  /**
   * Payments › UPI to verify (OFF-06, BE-OFF-11): UPI a till recorded
   * offline, to check against the bank or soundbox. MANAGER+.
   */
  @Get('upi-to-verify')
  @ApiOkResponse({ type: UpiVerificationListResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async listUpiToVerify(
    @Param('businessId') businessId: string,
    @Query() query: UpiVerificationQueryDto,
  ) {
    return this.paymentService.listUpiToVerify(businessId, query.status);
  }

  /** The UPI arrived (OFF-06): `unverified` → `verified`. MANAGER+. */
  @Post('upi-to-verify/:paymentId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: UpiVerificationResultDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 10000, limit: 20 },
  })
  async confirmUpiPayment(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Session() session: UserSession,
  ) {
    return this.paymentService.confirmUpiPayment(
      businessId,
      paymentId,
      session.user.id,
    );
  }

  /**
   * The UPI never arrived (OFF-06): `unverified` → `disputed`; the order's
   * balance is a receivable again (never a cancelled invoice). MANAGER+.
   */
  @Post('upi-to-verify/:paymentId/dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: UpiVerificationResultDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 10000, limit: 20 },
  })
  async disputeUpiPayment(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Body() dto: DisputeUpiPaymentDto,
    @Session() session: UserSession,
  ) {
    return this.paymentService.disputeUpiPayment(
      businessId,
      paymentId,
      session.user.id,
      dto.note,
    );
  }

  @Get('order/:orderId')
  async getPaymentsByOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Req() req: { businessUser?: { role?: string } },
  ) {
    return this.paymentService.getPaymentsByOrder(businessId, orderId, {
      revealContact: canSeeRevenue(req?.businessUser?.role),
    });
  }

  /** Every member (the payment sheet, the order page); contact details for MANAGER+ / ACCOUNTANT only. */
  @Get(':paymentId')
  async getPaymentById(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Req() req: { businessUser?: { role?: string } },
  ) {
    return this.paymentService.getPaymentById(businessId, paymentId, {
      revealContact: canSeeRevenue(req?.businessUser?.role),
    });
  }

  @Get(':paymentId/receipt')
  async generateReceipt(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Session() session: UserSession,
  ) {
    return this.paymentService.generateReceipt(businessId, paymentId);
  }

  @Post(':paymentId/refund')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RefundResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @Throttle({
    short: { ttl: 2000, limit: 1 },
    medium: { ttl: 10000, limit: 3 },
  })
  async processRefund(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Body() dto: ProcessRefundDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.processRefund(
      businessId,
      paymentId,
      session.user.id,
      dto,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }

  /**
   * Confirm a customer's self-reported payment (order-tracking page). Only
   * this settles the order; the customer's report alone never does.
   *
   * Lives under a static `self-reports/` segment on purpose: a bare
   * `:paymentId/confirm` would swallow `stripe/confirm` (StripeController),
   * because PaymentController is registered first in PaymentModule.
   */
  @Post('self-reports/:paymentId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ConfirmSelfReportResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @Throttle({
    short: { ttl: 2000, limit: 1 },
    medium: { ttl: 10000, limit: 5 },
  })
  async confirmSelfReportedPayment(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Body() dto: ConfirmSelfReportDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.confirmSelfReportedPayment(
      businessId,
      paymentId,
      session.user.id,
      dto.expectedUpdatedAt,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }

  /** Reject a customer's self-reported payment (no money arrived). */
  @Post('self-reports/:paymentId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RejectSelfReportResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @Throttle({
    short: { ttl: 2000, limit: 1 },
    medium: { ttl: 10000, limit: 5 },
  })
  async rejectSelfReportedPayment(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Body() dto: RejectSelfReportDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.rejectSelfReportedPayment(
      businessId,
      paymentId,
      session.user.id,
      dto.expectedUpdatedAt,
      dto.reason,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }

  @Get(':paymentId/refunds')
  @ApiOkResponse({ type: PaymentRefundListResponseDto })
  async getRefunds(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Query() query: FinancePageQueryDto,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    return this.paymentService.getRefunds(businessId, paymentId, {
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  @Delete(':paymentId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async softDeletePayment(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.softDelete(
      businessId,
      paymentId,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }
}
