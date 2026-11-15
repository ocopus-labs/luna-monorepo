import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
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
  BadRequestException,
  ParseUUIDPipe,
  UseInterceptors,
  Inject,
} from '@nestjs/common';
// Direct path: route specs mock the 'src/lib/common' barrel.
import { AllowClosingBusiness } from 'src/lib/common/decorators/allow-inactive-business.decorator';
import { GuestContactInterceptor } from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import type { Request, Response } from 'express';
import { ORDER_SOURCE_LABELS, reportedOrderType } from '@ocopus/domain';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import {
  formatDateOnlyInTz,
  formatTimeInTz,
} from 'src/lib/common/utils/date.util';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { SalesExportQueryDto } from './dto/sales-export.dto';
import {
  CreateOrderResponseDto,
  KotPrintResponseDto,
  OrderDetailResponseDto,
  SalespeopleResponseDto,
  OrderCountsResponseDto,
  OrderListResponseDto,
  OrderSummaryResponseDto,
  OrderActivityResponseDto,
  OrderStatsResponseDto,
  RejectOrderResponseDto,
  OrderQuoteResponseDto,
  OrderReceiptResponseDto,
  OrderPromotionResponseDto,
} from './dto/order-response.dto';
import { OrderService } from './order.service';
import { activityHoursGranted } from './queries';
import { OrderRejectionService } from './order-rejection.service';
import {
  ORDER_INVOICE_LOOKUP,
  type OrderInvoiceLookup,
} from 'src/lib/orders/returns';
import {
  CreateOrderDto,
  UpdateOrderStatusDto,
  AddItemsToOrderDto,
  UpdateItemQuantityDto,
  ApplyDiscountDto,
  SetLoyaltyRedemptionDto,
  SetOrderCouponDto,
  AttachOrderCustomerDto,
  CancelItemDto,
  TransferOrderDto,
  MergeOrderDto,
  SplitOrderDto,
  SetItemStatusDto,
  BulkSetItemStatusDto,
  QuoteOrderDto,
  RejectOrderDto,
  AcceptOrderDto,
  RecallOrderDto,
  ListOrdersQueryDto,
  OrderFiltersQueryDto,
  OrderByInvoiceQueryDto,
  ActiveOrdersQueryDto,
  OrderStatsQueryDto,
  OrderActivityQueryDto,
} from './dto';
import {
  ActorThrottle,
  BusinessRoles,
  generateCsv,
  INSTANT_SALE_THROTTLE,
  Sanitize,
  clampPagination,
  UserSession,
  RequireBusinessFeature,
} from 'src/lib/common';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';

/** The acting member's role, set on the request by BusinessAccessGuard. */
/** `?days=` → 1..366, else 400 (reporting windows are bounded). */
const parseDays = (raw: string | undefined, fallback: number): number => {
  if (raw === undefined || raw === '') return fallback;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    throw new BadRequestException('days must be an integer between 1 and 366');
  }
  return days;
};

/** ISO query value → Date (already validated as ISO 8601 by the DTO). */
const toDate = (raw?: string): Date | undefined =>
  raw ? new Date(raw) : undefined;

const filtersOf = (q: OrderFiltersQueryDto) => ({
  status: q.status,
  paymentStatus: q.paymentStatus,
  orderType: q.orderType,
  fromDate: toDate(q.fromDate),
  toDate: toDate(q.toDate),
  completedFrom: toDate(q.completedFrom),
  completedTo: toDate(q.completedTo),
  salesStaffId: q.salesStaffId,
});

const actorOf = (req: {
  businessUser?: { role?: string };
  user?: { id?: string };
}) => ({
  role: req?.businessUser?.role,
  userId: req?.user?.id,
});

/** Who may open Orders › Offline review (`GET …/sync/reviews`). */
const OFFLINE_REVIEW_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
]);

@UseInterceptors(GuestContactInterceptor)
@Controller('business/:businessId/orders')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class OrderController {
  constructor(
    private readonly orderService: OrderService,
    private readonly rejection: OrderRejectionService,
    @Inject(ORDER_INVOICE_LOOKUP)
    private readonly invoices: OrderInvoiceLookup,
  ) {}

  @Post()
  @ApiCreatedResponse({ type: CreateOrderResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  // ORD-3b: with `settle` (an instant sale) it records payments: limited per
  // cashier in the payments bucket. A plain create isn't counted.
  @ActorThrottle(INSTANT_SALE_THROTTLE)
  async createOrder(
    @Param('businessId') businessId: string,
    @Body() dto: CreateOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.createOrder(
      businessId,
      session.user.id,
      session.user.name || 'Staff',
      dto,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        actorRole: req.businessUser?.role,
        // The plan limit from the cached access state the guard loaded.
        quota: req.businessUser?.business?.orderQuota ?? null,
      },
    );
  }

  /**
   * Price a cart for the POS preview. No writes. Called (debounced) on every
   * cart edit, so it gets a looser limit than the global 15/1s, 100/10s.
   */
  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: OrderQuoteResponseDto })
  @Throttle({
    short: { ttl: 1000, limit: 20 },
    medium: { ttl: 10000, limit: 150 },
  })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async quoteOrder(
    @Param('businessId') businessId: string,
    @Body() dto: QuoteOrderDto,
    @Req() req: any,
  ) {
    return this.orderService.quoteOrder(businessId, dto, actorOf(req));
  }

  /**
   * Orders, newest first (newest-completed first when a completion window is
   * given). Filters: status, paymentStatus (BE-47), orderType, created
   * `fromDate`/`toDate` (inclusive), completed `completedFrom` (inclusive)
   * / `completedTo` (exclusive) (BE-ORD-02). ISO instants; the caller turns
   * business-timezone days into instants.
   */
  @Get()
  @ApiOkResponse({ type: OrderListResponseDto })
  async getOrders(
    @Param('businessId') businessId: string,
    @Query() query: ListOrdersQueryDto,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    return this.orderService.getOrders(businessId, {
      ...filtersOf(query),
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  /**
   * BE-ORD-01: count, gross, refunds and net over every order matching the
   * same filters as `GET …/orders` (not one page). Uncached.
   */
  @Get('summary')
  @ApiOkResponse({ type: OrderSummaryResponseDto })
  async getOrdersSummary(
    @Param('businessId') businessId: string,
    @Query() query: OrderFiltersQueryDto,
    @Req() req: any,
  ) {
    const result = await this.orderService.getOrdersSummary(
      businessId,
      filtersOf(query),
    );
    // Q33 / BE-ORD-09: revenue only for MANAGER+ and ACCOUNTANT.
    if (canSeeRevenue(actorOf(req).role)) return result;
    const { gross: _g, refunds: _r, net: _n, ...counts } = result.summary;
    return { summary: counts };
  }

  /**
   * UI-4d: orders placed per business day (the history calendar: every
   * orders reader, the list already shows these orders) and, on plans with
   * `full-analytics` only, per hour of the business's clock (the same counts
   * as `analytics/peak-hours`, so the same plan gate; else `hours: null`).
   * Over `from`..`to`, at most a year. Counts only, no money.
   */
  @Get('activity')
  @ApiOkResponse({ type: OrderActivityResponseDto })
  async getOrderActivity(
    @Param('businessId') businessId: string,
    @Query() query: OrderActivityQueryDto,
    @Req() req: any,
  ): Promise<OrderActivityResponseDto> {
    const result = await this.orderService.getOrderActivity(
      businessId,
      query.from,
      query.to,
    );
    return {
      ...result,
      hours: activityHoursGranted(req?.businessUser?.business)
        ? result.hours
        : null,
    };
  }

  /**
   * Open orders. Kitchen screens pass `excludePendingApproval=true` (or a
   * `stationId`, which implies it) so unaccepted orders never reach the
   * kitchen (BE-ORD-05); the POS and approval prompt omit it.
   */
  @Get('active')
  async getActiveOrders(
    @Param('businessId') businessId: string,
    @Query() query: ActiveOrdersQueryDto,
  ) {
    return this.orderService.getActiveOrders(businessId, query.stationId, {
      excludePendingApproval: query.excludePendingApproval,
    });
  }

  /**
   * Perf PR 2: the Orders badges (approvals to accept, kitchen work, offline
   * review) in one statement. Counts only; the offline review count only
   * for the roles that can open that queue.
   */
  @Get('counts')
  @ApiOkResponse({ type: OrderCountsResponseDto })
  async getOrderCounts(
    @Param('businessId') businessId: string,
    @Req() req: any,
  ): Promise<OrderCountsResponseDto> {
    // The same gate as GET …/sync/reviews: MANAGER+ and the `pos` feature.
    const features: unknown = req?.businessUser?.business?.enabledFeatures;
    return this.orderService.getOrderCounts(businessId, {
      offlineReview:
        OFFLINE_REVIEW_ROLES.has(actorOf(req).role ?? '') &&
        Array.isArray(features) &&
        features.includes('pos'),
    });
  }

  /**
   * Uncached (BE-46): the overview refetches it right after an order or
   * payment write and must see that write.
   */
  @Get('stats')
  @ApiOkResponse({ type: OrderStatsResponseDto })
  async getOrderStats(
    @Param('businessId') businessId: string,
    @Query() query: OrderStatsQueryDto,
    @Req() req: any,
  ) {
    const result = await this.orderService.getOrderStats(
      businessId,
      query.date,
      query.period,
    );
    // Q33 / BE-ORD-09: STAFF get operational counts only.
    if (canSeeRevenue(actorOf(req).role)) return result;
    const {
      totalRevenue: _rev,
      averageOrderValue: _aov,
      ...counts
    } = result.stats;
    return { stats: counts };
  }

  /**
   * Top items. `revenue` per item only for MANAGER+ and ACCOUNTANT (Q33).
   */
  @Get('analytics/top-items')
  // Full analytics (plans v2): GROWTH and above.
  @RequireBusinessFeature('full-analytics')
  // Uncached: the same sales definition as the home, which a refund moves at once.
  async getTopSellingItems(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('days') days?: string,
  ) {
    const result = await this.orderService.getTopSellingItems(
      businessId,
      limit ? parseInt(limit, 10) : 5,
      parseDays(days, 7),
    );
    if (canSeeRevenue(actorOf(req).role)) return result;
    return { items: result.items.map(({ revenue: _r, ...rest }) => rest) };
  }

  /** Orders by hour, all 24; `revenue` per hour only for MANAGER+ and ACCOUNTANT. */
  @Get('analytics/peak-hours')
  // Full analytics (plans v2): GROWTH and above.
  @RequireBusinessFeature('full-analytics')
  // Uncached: the same sales definition as the home, which a refund moves at once.
  async getPeakHours(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: any,
    @Query('days') days?: string,
  ) {
    const result = await this.orderService.getPeakHours(
      businessId,
      parseDays(days, 7),
    );
    if (canSeeRevenue(actorOf(req).role)) return result;
    return {
      hours: result.hours.map(({ revenue: _r, ...rest }) => rest),
      busiest: result.busiest,
    };
  }

  /** Daily net revenue: MANAGER+ and ACCOUNTANT only (Q33, BE-ORD-09). */
  @Get('analytics/revenue-trends')
  // Full analytics (plans v2): GROWTH and above.
  @RequireBusinessFeature('full-analytics')
  // Uncached: the same sales definition as the home, which a refund moves at once.
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  async getRevenueTrends(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Query('days') days?: string,
  ) {
    return this.orderService.getRevenueTrends(businessId, parseDays(days, 30));
  }

  /**
   * The sales register as CSV (BE-ANA-16, analytics-brief §11): the
   * period's invoices and credit notes on the one definition of sales, so Σ
   * Net is the period's Net sales per currency. Business-timezone dates and
   * filename; every row (413 `EXPORT_TOO_LARGE` above 50,000, never a silent
   * cap); customer by name only. ACCOUNTANT may download it (D9). Audited.
   */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  @ApiProduces('text/csv')
  async exportOrders(
    @Param('businessId') businessId: string,
    @Query() query: SalesExportQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { rows, timeZone, range } = await this.orderService.exportSales(
      businessId,
      query.from ?? query.startDate,
      query.to ?? query.endDate,
    );
    const headers = [
      'Document',
      'Invoice no',
      'Credit note no',
      'Date',
      'Time',
      'Order no',
      'Source',
      'Type',
      'Status',
      'Gross',
      'Discount',
      'Service charge',
      'Tax',
      'Refunded',
      'Net',
      'Currency',
      'Customer',
      'Billed by',
      'Salesperson',
    ];
    const amount = (v: number | null) => (v === null ? '' : v.toFixed(2));
    const csvRows = rows.map((r) => [
      r.document,
      r.invoiceNumber ?? '',
      r.creditNoteNumber ?? '',
      formatDateOnlyInTz(r.at, timeZone),
      formatTimeInTz(r.at, timeZone),
      r.orderNumber,
      ORDER_SOURCE_LABELS[r.source] ?? r.source,
      // ORD-1: an appointment checkout filed as `dine_in` reads `service`.
      reportedOrderType({ orderType: r.orderType, orderSource: r.source }) ??
        '',
      r.status,
      amount(r.gross),
      amount(r.discount),
      amount(r.serviceCharge),
      amount(r.tax),
      amount(r.refunded),
      amount(r.net),
      r.currency,
      r.customer,
      r.billedBy,
      r.salesperson,
    ]);
    const csv = generateCsv(headers, csvRows);
    await this.orderService.recordSalesExport({
      businessId,
      userId: session.user.id,
      kind: 'sales',
      from: range.from,
      to: range.to,
      format: 'csv',
      rows: rows.length,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : undefined,
    });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sales-${range.from}-to-${range.to}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }

  /**
   * ORD-4: find a bill by its tax invoice number (exact match within the
   * business, e.g. `INV2627/000123`), to start a return. MANAGER+, like
   * returns and refunds; RX-19: STAFF too, who may make returns up to the
   * business's staff limit (the same order detail `by-number` gives them).
   * 404 when no order of this business has it.
   */
  @Get('by-invoice')
  @ApiOkResponse({ type: OrderDetailResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getOrderByInvoice(
    @Param('businessId') businessId: string,
    @Query() q: OrderByInvoiceQueryDto,
  ) {
    const orderId = await this.invoices.orderIdByInvoice(businessId, q.number);
    return this.orderService.getOrderById(businessId, orderId);
  }

  /**
   * RX-20: who the till can name as the salesperson: this business's active
   * team, as user ids and first names only (no email, role or rate). STAFF
   * too (the cashier picks one on the sale), and ACCOUNTANT (the orders list
   * filters by salesperson).
   */
  @Get('salespeople')
  @ApiOkResponse({ type: SalespeopleResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
    USER_ROLES.ACCOUNTANT,
  )
  getSalespeople(
    @Param('businessId') businessId: string,
  ): Promise<SalespeopleResponseDto> {
    return this.orderService.getSalespeople(businessId);
  }

  @Get('by-number/:orderNumber')
  @ApiOkResponse({ type: OrderDetailResponseDto })
  async getOrderByNumber(
    @Param('businessId') businessId: string,
    @Param('orderNumber') orderNumber: string,
    @Session() session: UserSession,
  ) {
    return this.orderService.getOrderByNumber(businessId, orderNumber);
  }

  @Get('by-table/:tableId')
  async getOrdersByTable(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Session() session: UserSession,
  ) {
    return this.orderService.getOrdersByTable(businessId, tableId);
  }

  @Get(':orderId/thermal-receipt')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getThermalReceipt(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Res() res: Response,
  ) {
    const receiptData = await this.orderService.getThermalReceiptData(
      businessId,
      orderId,
    );
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="receipt-${orderId}.bin"`,
    );
    res.send(receiptData);
  }

  /**
   * The per-order receipt (BE-POS-07): every line, the server's tax lines and
   * every payment on the order (a split lists each). No customer contact
   * data; a B2B invoice's `einvoice.signedQrCode` carries the buyer GSTIN as
   * the IRP signed it (printed on the invoice, RX-24). ACCOUNTANT reads it
   * too (QA-F3 ACC-4: the invoice they report); no print or send for them.
   */
  @Get(':orderId/receipt')
  @ApiOkResponse({ type: OrderReceiptResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
    USER_ROLES.ACCOUNTANT,
  )
  async getOrderReceipt(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    return this.orderService.getOrderReceipt(businessId, orderId);
  }

  @Get(':orderId')
  @ApiOkResponse({ type: OrderDetailResponseDto })
  async getOrderById(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    return this.orderService.getOrderById(businessId, orderId);
  }

  @Patch(':orderId/status')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async updateOrderStatus(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: UpdateOrderStatusDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.updateOrderStatus(
      businessId,
      orderId,
      session.user.id,
      dto,
      actorOf(req),
    );
  }

  @Post(':orderId/items')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async addItemsToOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: AddItemsToOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.addItemsToOrder(
      businessId,
      orderId,
      session.user.id,
      dto,
      actorOf(req),
    );
  }

  @Patch(':orderId/items/quantity')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async updateItemQuantity(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: UpdateItemQuantityDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.updateItemQuantity(
      businessId,
      orderId,
      session.user.id,
      dto,
      actorOf(req),
    );
  }

  @Patch(':orderId/items/bulk-status')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async bulkUpdateItemStatuses(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: BulkSetItemStatusDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.bulkUpdateItemStatuses(
      businessId,
      orderId,
      session.user.id,
      dto.itemIds,
      dto.status,
    );
  }

  @Patch(':orderId/items/:itemId/status')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async updateItemStatus(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Param('itemId') itemId: string,
    @Body() dto: SetItemStatusDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.updateItemStatus(
      businessId,
      orderId,
      session.user.id,
      itemId,
      dto.status,
    );
  }

  @Delete(':orderId/items/:itemId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async removeItemFromOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.removeItemFromOrder(
      businessId,
      orderId,
      session.user.id,
      itemId,
      actorOf(req),
    );
  }

  @Patch(':orderId/items/:itemId/cancel')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async cancelItem(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Param('itemId') itemId: string,
    @Body() dto: CancelItemDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.cancelItem(
      businessId,
      orderId,
      session.user.id,
      itemId,
      dto,
      actorOf(req),
    );
  }

  @Post(':orderId/transfer')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async transferOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: TransferOrderDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.transferOrder(
      businessId,
      orderId,
      session.user.id,
      dto,
    );
  }

  @Post(':orderId/merge')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async mergeOrders(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: MergeOrderDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.mergeOrders(
      businessId,
      orderId,
      session.user.id,
      dto,
    );
  }

  @Post(':orderId/split')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async splitOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: SplitOrderDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.splitOrder(
      businessId,
      orderId,
      session.user.id,
      session.user.name || 'Staff',
      dto,
    );
  }

  /**
   * KOT print (BE-POS-04): the kitchen lines not printed yet, as the next
   * round (CQ-2), audited as `order.kot_printed`. With nothing new it
   * answers as a reprint of every line (`isReprint: true`).
   */
  @Post(':orderId/print-kot')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: KotPrintResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async printKot(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    return this.orderService.printKot(businessId, orderId, session.user.id);
  }

  @Post(':orderId/reprint-kot')
  @ApiOkResponse({ type: KotPrintResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async reprintKot(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    return this.orderService.reprintKot(businessId, orderId, session.user.id);
  }

  /**
   * Accept a `pending_approval` order (BE-29, BE-QR-04): STAFF+ for a table-QR
   * dine-in order, MANAGER+ for an online one (403
   * `ORDER_APPROVAL_REQUIRES_MANAGER`). Payment never gates it. 409
   * `ORDER_ALREADY_DECIDED` when it was already accepted or rejected.
   */
  @Post(':orderId/accept')
  @ApiBody({ type: AcceptOrderDto, required: false })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async acceptQrOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: AcceptOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.acceptQrOrder(
      businessId,
      orderId,
      session.user.id,
      { ...actorOf(req), name: session.user.name || null },
      dto?.estimatedMinutes,
    );
  }

  /**
   * Reject a `pending_approval` order (BE-29, BE-QR-04): STAFF+ for a
   * table-QR dine-in order, MANAGER+ for an online one (403
   * `ORDER_APPROVAL_REQUIRES_MANAGER`). Reason `spam` blocks the phone and
   * device (BE-OO-29). 409 `ORDER_ALREADY_DECIDED` when someone else got
   * there first. A prepaid
   * order is refunded through its gateway first, idempotently (BE-44):
   * `refunds` lists them. 503 `GATEWAY_REFUND_PENDING` = the gateway hasn't
   * confirmed yet (order stays waiting; reject again later), 422
   * `GATEWAY_REFUND_FAILED` = nothing refunded, 400 `REFUND_REQUIRED` = money
   * held outside the gateway (`details.payments`) must be refunded by hand.
   */
  @Post(':orderId/reject')
  @ApiBody({ type: RejectOrderDto, required: false })
  @ApiOkResponse({ type: RejectOrderResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async rejectQrOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: RejectOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.rejection.reject(
      businessId,
      orderId,
      session.user.id,
      dto?.reason,
      actorOf(req),
    );
  }

  /**
   * BE-ORD-08 Recall: an order completed within the last 10 minutes back to
   * `ready`. MANAGER+, or STAFF from the kitchen display (`source: 'kds'`, on
   * a business with the KDS on). 409 `ORDER_RECALL_WINDOW_PASSED` /
   * `ORDER_RECALL_NOT_ALLOWED`, or a plain 409 when it changed meanwhile.
   */
  @Post(':orderId/recall')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: RecallOrderDto, required: false })
  @ApiOkResponse({ type: OrderDetailResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async recallOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: RecallOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.recallOrder(
      businessId,
      orderId,
      session.user.id,
      { source: dto?.source, reason: dto?.reason },
      actorOf(req),
    );
  }

  @Post(':orderId/discount')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async applyDiscount(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: ApplyDiscountDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.applyDiscount(
      businessId,
      orderId,
      session.user.id,
      dto,
      actorOf(req),
    );
  }

  /**
   * Pay part of an unpaid bill with points, or remove them (`points: 0`)
   * (customers-brief §5.3, BE-CUS-01). The server prices and caps it and
   * spends the points in the order transaction. Errors: LOYALTY_DISABLED,
   * LOYALTY_CUSTOMER_REQUIRED, LOYALTY_INSUFFICIENT_POINTS,
   * LOYALTY_BELOW_MINIMUM_REDEMPTION, LOYALTY_REDEMPTION_CAP,
   * LOYALTY_ONCE_PER_DAY, LOYALTY_REDEMPTION_LOCKED, ORDER_CHANGED.
   */
  // No @RequireBusinessFeature on purpose (here and on …/coupon): applying is
  // refused in the service when the feature is off, but REMOVING must still
  // work so points and coupon uses can always be given back (D17).
  @Patch(':orderId/loyalty-redemption')
  @ApiOkResponse({ type: OrderPromotionResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async setLoyaltyRedemption(
    @Param('businessId') businessId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: SetLoyaltyRedemptionDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.setLoyaltyRedemption(
      businessId,
      orderId,
      session.user.id,
      dto,
    );
  }

  /**
   * CQ-26: put a customer of this business on an unpaid bill (an online
   * order paid at the till) so it earns points when settled. Idempotent.
   * Errors: CUSTOMER_NOT_FOUND (404, incl. another business's customer),
   * ORDER_CUSTOMER_LOCKED (paid, cancelled or refunded),
   * ORDER_CUSTOMER_ALREADY_SET, AGGREGATOR_ORDER_LOCKED.
   */
  @Put(':orderId/customer')
  @ApiOkResponse({ type: OrderPromotionResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async attachCustomer(
    @Param('businessId') businessId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: AttachOrderCustomerDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.attachCustomer(
      businessId,
      orderId,
      session.user.id,
      dto.customerId,
    );
  }

  /**
   * Apply a coupon to an unpaid order, or remove it (`code: null`)
   * (BE-CUS-27). Errors: FEATURE_DISABLED, COUPON_* (the specific reason, for
   * staff), COUPON_DISCOUNT_LOCKED, COUPON_NOT_APPLICABLE, ORDER_CHANGED.
   */
  @Patch(':orderId/coupon')
  @ApiOkResponse({ type: OrderPromotionResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async setOrderCoupon(
    @Param('businessId') businessId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: SetOrderCouponDto,
    @Session() session: UserSession,
  ) {
    return this.orderService.setOrderCoupon(
      businessId,
      orderId,
      session.user.id,
      dto,
    );
  }

  @Delete(':orderId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async softDeleteOrder(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.orderService.softDelete(businessId, orderId, session.user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}
