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
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  ConfirmSelfReportResponseDto,
  CreatePaymentResponseDto,
  RefundResponseDto,
  RejectSelfReportResponseDto,
} from './dto/payment-response.dto';
import { PaymentService } from './payment.service';
import {
  CreatePaymentDto,
  CreateSplitPaymentDto,
  ProcessRefundDto,
  ConfirmSelfReportDto,
  RejectSelfReportDto,
} from './dto';
import {
  BusinessRoles,
  generateCsv,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { PaymentMethod } from './interfaces';

@Controller('business/:businessId/payments')
@UsePipes(new ValidationPipe({ transform: true }))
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
  @Throttle({
    short: { ttl: 2000, limit: 1 },
    medium: { ttl: 10000, limit: 5 },
  })
  async createPayment(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePaymentDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.paymentService.createPayment(businessId, session.user.id, dto, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('split')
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
      },
    );
  }

  @Get()
  async getPayments(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Query('method') method?: PaymentMethod,
    @Query('status') status?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    return this.paymentService.getPayments(businessId, {
      method,
      status,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  @Get('export')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async exportPayments(
    @Param('businessId') businessId: string,
    @Query('status') status?: string,
    @Query('method') method?: PaymentMethod,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Res() res?: Response,
  ) {
    const { payments } = await this.paymentService.getPayments(businessId, {
      status,
      method,
      fromDate: startDate ? new Date(startDate) : undefined,
      toDate: endDate ? new Date(endDate) : undefined,
      limit: 10000,
      offset: 0,
    });

    const headers = [
      'Payment #',
      'Order #',
      'Date',
      'Customer',
      'Method',
      'Amount',
      'Status',
    ];
    const rows = payments.map((p: any) => [
      p.paymentNumber || '',
      p.orderNumber || '',
      p.createdAt ? new Date(p.createdAt).toISOString().split('T')[0] : '',
      p.customerInfo?.name || '',
      p.method || '',
      p.amount ?? 0,
      p.status || '',
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="payments-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  @Get('summary')
  async getPaymentSummary(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Query('date') date?: string,
    @Query('period') period?: string,
  ) {
    return this.paymentService.getPaymentSummary(
      businessId,
      date ? new Date(date) : undefined,
      period,
    );
  }

  @Get('order/:orderId')
  async getPaymentsByOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    return this.paymentService.getPaymentsByOrder(businessId, orderId);
  }

  @Get(':paymentId')
  async getPaymentById(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Session() session: UserSession,
  ) {
    return this.paymentService.getPaymentById(businessId, paymentId);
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
  async getRefunds(
    @Param('businessId') businessId: string,
    @Param('paymentId') paymentId: string,
    @Session() session: UserSession,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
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
