import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import {
  defaultHsnFor,
  salespeopleOf,
  staffReturnLimitOf,
} from '@ocopus/domain';
import {
  lineHsnCodes,
  linesNeedHsnFallback,
  receiptCustomerOf,
  type OrderReceiptCustomer,
} from 'src/lib/orders/receipt-customer';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { commissionReversals } from 'src/lib/commission';
// From their files, not the 'src/lib/common' barrel (specs stub it).
import {
  assertSameRequest,
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
import {
  lockOrderForPayment,
  paymentBreakdown,
  roundMoney,
} from 'src/lib/payments';
import {
  NOTHING_RETURNED,
  RETURN_REFUNDS,
  orderLineValues,
  returnValueFor,
  type OrderLineValue,
  type ReturnRefundOutcome,
  type ReturnRefunds,
  type ReturnedSoFar,
} from 'src/lib/orders/returns';
import {
  readReturnCredit,
  returnCreditNotFound,
} from 'src/lib/orders/return-credit';
import type {
  ReturnCreditResponseDto,
  CreateReturnDto,
  CreateReturnResponseDto,
  ReturnableOrderResponseDto,
  ReturnQuoteResponseDto,
  QuoteReturnDto,
  SalesReturnDto,
} from './dto';

/** RX-19: roles whose returns are never capped at the staff limit. */
const UNCAPPED_RETURN_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  'business_owner',
  USER_ROLES.MANAGER,
]);
/** RX-19: the refund methods a capped (STAFF) return may use. */
const STAFF_REFUND_METHODS: ReadonlySet<string> = new Set([
  'original',
  'exchange_credit',
  // RX-48: the customer's own store credit, as exchange credit is.
  'store_credit',
]);

/** Order payment states a return can be made from (money was taken). */
const RETURNABLE_PAYMENT_STATUSES: readonly string[] = [
  'paid',
  'partially_refunded',
];

type ReturnRow = Prisma.SalesReturnGetPayload<{ include: { lines: true } }>;

/** A return as presented: a stored row, or the one just written (numbers). */
type PresentableReturn = Omit<
  ReturnRow,
  | 'taxableValue'
  | 'taxValue'
  | 'totalValue'
  | 'lines'
  | 'creditAmount'
  | 'creditBalance'
  | 'creditExpiresAt'
> & {
  taxableValue: unknown;
  taxValue: unknown;
  totalValue: unknown;
  creditAmount?: unknown;
  creditBalance?: unknown;
  creditExpiresAt?: Date | null;
  lines: Array<
    Omit<
      ReturnRow['lines'][number],
      'taxRate' | 'taxableValue' | 'taxValue' | 'totalValue'
    > & {
      taxRate: unknown;
      taxableValue: unknown;
      taxValue: unknown;
      totalValue: unknown;
    }
  >;
};

interface OrderForReturn {
  id: string;
  businessId: string;
  discountsApplied: unknown;
  orderNumber: string;
  invoiceNumber: string | null;
  invoicedAt: Date | null;
  status: string;
  paymentStatus: string;
  orderSource: string;
  currency: string;
  items: unknown;
  pricing: unknown;
  salesStaffId?: string | null;
  customerInfo?: unknown;
}

const ORDER_FOR_RETURN_SELECT = {
  id: true,
  businessId: true,
  discountsApplied: true,
  orderNumber: true,
  invoiceNumber: true,
  invoicedAt: true,
  status: true,
  paymentStatus: true,
  orderSource: true,
  currency: true,
  items: true,
  pricing: true,
  // RX-20: only a sale that named a salesperson can have commission to reverse.
  salesStaffId: true,
  // RX-48: a return to the store credit wallet needs the bill's customer.
  customerId: true,
  // CQ-16: the credit note prints the bill's customer and line HSNs. The
  // business type (the HSN fallback) is read only when a line needs it
  // (F-15: `returnDocumentFor`), never as a relation load here.
  customerInfo: true,
} as const;

const money = (v: unknown) => Number(v ?? 0).toFixed(2);

/**
 * ORD-4: line returns with server-computed amounts (foundations plan §4,
 * retail-plan §2.3).
 *
 * A return names order lines and quantities, never an amount. Under the order
 * lock it checks each line against what is left to return (Σ earlier
 * `sales_return_lines`, so two returns racing on one bill can never return a
 * unit twice), prices the units from the order's stored pricing
 * (`orderLineValues` / `returnValueFor`) and hands the total to the payment
 * module's `RETURN_REFUNDS` port, which refunds it over the bill's payments
 * (one refund per payment, one GST credit note for the whole return), cash
 * out of the drawer and stock back, in
 * the same transaction that writes the return. The invoice never changes.
 *
 * Online only: the offline sync path refuses returns and refunds
 * (`OFFLINE_RETURN_NOT_ALLOWED`).
 */
@Injectable()
export class ReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(RETURN_REFUNDS) private readonly refunds: ReturnRefunds,
  ) {}

  static fingerprint(dto: CreateReturnDto): string {
    return requestFingerprint({
      orderId: dto.orderId,
      lines: dto.lines
        .map((l) => `${l.orderLineId}:${l.qty}:${l.restock ? 1 : 0}`)
        .sort()
        .join(','),
      refundMethod: dto.refundMethod ?? 'original',
      reason: dto.reason ?? '',
    });
  }

  /**
   * ORD-5: `refund` (all money), `exchange_credit` (all credit) or `mixed`
   * (a bill partly paid with return credit, returned to its original
   * payments: the credit part comes back as credit, the rest as money).
   */
  static settlementOf(credit: number, total: number, wallet = 0): string {
    // RX-48: `store_credit` when all of it went to the wallet.
    if (wallet > 0 && !(credit > 0)) {
      return wallet + 0.001 >= total ? 'store_credit' : 'mixed';
    }
    if (!(credit > 0)) return 'refund';
    if (wallet > 0) return 'mixed';
    return credit + 0.001 >= total ? 'exchange_credit' : 'mixed';
  }

  /**
   * ORD-5: a return credit as the till sees it (balance, expiry, usable),
   * this business only. 404 `RETURN_CREDIT_NOT_FOUND` otherwise.
   */
  async getCredit(
    businessId: string,
    creditId: string,
    opts: { withRedemptions?: boolean } = { withRedemptions: true },
  ): Promise<ReturnCreditResponseDto> {
    const found = await readReturnCredit(this.prisma, businessId, creditId);
    if (!found) throw returnCreditNotFound();
    // CQ-14: whose credit it is (it pays only for that customer's sale).
    const bill = await this.prisma.order.findFirst({
      where: { id: found.orderId, businessId },
      select: { customerId: true },
    });
    const view = { ...found, customerId: bill?.customerId ?? null };
    if (!opts.withRedemptions) return { ...view, redemptions: [] };
    const redemptions = await this.prisma.returnCreditRedemption.findMany({
      // The resolved id: `creditId` may be the slip's short number.
      where: { businessId, returnId: view.creditId },
      orderBy: { createdAt: 'asc' },
      select: {
        paymentId: true,
        orderId: true,
        amount: true,
        balanceAfter: true,
        createdAt: true,
      },
    });
    return {
      ...view,
      redemptions: redemptions.map((r) => ({
        paymentId: r.paymentId,
        orderId: r.orderId,
        amount: Number(r.amount),
        balanceAfter: Number(r.balanceAfter),
        createdAt: r.createdAt,
      })),
    };
  }

  /**
   * RX-19: whether a caller's returns are capped at the staff limit. Fails
   * closed: only the roles that could always make returns (MANAGER+) are
   * uncapped; STAFF, a missing or an unknown role are capped.
   */
  static capsStaff(role: string | null | undefined): boolean {
    return !UNCAPPED_RETURN_ROLES.has(role ?? '');
  }

  /**
   * RX-19: 403 `RETAIL_TILL_STAFF_RETURN_LIMIT` when what this bill gives
   * back, counting earlier returns on it (`returnedBefore`, server values),
   * would pass `limit` (0 = STAFF make no returns). Per bill, so splitting a
   * big return into small ones can't get round it. Whole paise: exactly at
   * the limit is allowed.
   */
  static assertWithinStaffLimit(
    value: number,
    limit: number,
    returnedBefore = 0,
  ): void {
    const total = roundMoney(value + returnedBefore);
    if (limit > 0 && Math.round(total * 100) <= Math.round(limit * 100)) return;
    throw new ForbiddenException({
      code: 'RETAIL_TILL_STAFF_RETURN_LIMIT',
      message:
        limit > 0
          ? `Staff can give back up to ${limit.toFixed(2)} on one bill. Ask a manager to make this return.`
          : 'Returns are made by a manager here. Ask a manager to make this one.',
      details: {
        value: roundMoney(value),
        returnedBefore: roundMoney(returnedBefore),
        limit,
      },
    });
  }

  /**
   * RX-19: STAFF hand money back only the way it came (`original`) or as
   * exchange credit. Cash for a card or UPI bill, or "another way", needs a
   * manager: 403 `RETAIL_TILL_STAFF_REFUND_METHOD`.
   */
  static assertStaffRefundMethod(method: string): void {
    if (STAFF_REFUND_METHODS.has(method)) return;
    throw new ForbiddenException({
      code: 'RETAIL_TILL_STAFF_REFUND_METHOD',
      message:
        'Staff give money back to the original payment or as exchange credit. Ask a manager to refund another way.',
      details: { refundMethod: method },
    });
  }

  /** 409 when the order can't take a return at all. */
  static assertReturnable(order: OrderForReturn): void {
    if (!ReturnsService.isReturnable(order)) {
      throw new ConflictException({
        code: 'RETURN_ORDER_NOT_RETURNABLE',
        message:
          order.orderSource === 'aggregator'
            ? 'App orders are returned through the app.'
            : order.status === 'cancelled'
              ? 'This order was cancelled, so there is nothing to return.'
              : RETURNABLE_PAYMENT_STATUSES.includes(order.paymentStatus)
                ? 'Close the bill first: a return is made against a completed bill.'
                : 'Only a paid bill can take a return.',
        details: {
          status: order.status,
          paymentStatus: order.paymentStatus,
        },
      });
    }
  }

  /**
   * Paid (not fully refunded), not an app order, and completed: an open
   * order can still be re-priced (items, discount), which would move the
   * line values a return is priced from after the fact.
   */
  static isReturnable(order: OrderForReturn): boolean {
    return (
      order.status === 'completed' &&
      order.orderSource !== 'aggregator' &&
      RETURNABLE_PAYMENT_STATUSES.includes(order.paymentStatus)
    );
  }

  /**
   * Per order line, what has already gone back: Σ earlier returns (quantity,
   * taxable value, tax) plus units an amount refund put back on the shelf
   * (`POST payments/:id/refund` with `restock`, completed or pending), valued
   * pro-rata. Those units were refunded already, so a return can't refund
   * them a second time.
   */
  private static async returnedSoFar(
    db: Pick<Prisma.TransactionClient, 'salesReturnLine' | 'refund'>,
    businessId: string,
    orderId: string,
    values: Map<string, OrderLineValue>,
  ): Promise<Map<string, ReturnedSoFar>> {
    // One after the other: inside a transaction the client runs one
    // statement at a time anyway.
    const rows = await db.salesReturnLine.groupBy({
      by: ['orderLineId'],
      where: { businessId, orderId },
      _sum: { quantity: true, taxableValue: true, taxValue: true },
    });
    const restocked = await db.refund.findMany({
      where: {
        businessId,
        status: { in: ['completed', 'pending'] },
        restock: { not: Prisma.AnyNull },
        payment: { orderId, businessId },
      },
      select: { restock: true },
    });
    const out = new Map<string, ReturnedSoFar>(
      rows.map((r) => [
        r.orderLineId,
        {
          quantity: Number(r._sum.quantity ?? 0),
          taxable: Number(r._sum.taxableValue ?? 0),
          tax: Number(r._sum.taxValue ?? 0),
        },
      ]),
    );
    for (const r of restocked) {
      const lines = Array.isArray(r.restock)
        ? (r.restock as Array<{ orderLineId?: unknown; qty?: unknown }>)
        : [];
      for (const l of lines) {
        const line =
          typeof l.orderLineId === 'string'
            ? values.get(l.orderLineId)
            : undefined;
        const qty = Math.max(0, Math.floor(Number(l.qty) || 0));
        if (!line || qty === 0 || !(line.quantity > 0)) continue;
        const before = out.get(line.lineId) ?? NOTHING_RETURNED;
        out.set(line.lineId, {
          quantity: before.quantity + qty,
          taxable: roundMoney(
            before.taxable + (line.taxable * qty) / line.quantity,
          ),
          tax: roundMoney(before.tax + (line.tax * qty) / line.quantity),
        });
      }
    }
    return out;
  }

  /**
   * Price the requested lines, checking each against what is left to return.
   * Pure over the order and the earlier returns: called under the order lock.
   */
  static priceReturn(
    dto: Pick<CreateReturnDto, 'lines'>,
    values: Map<string, OrderLineValue>,
    prior: Map<string, ReturnedSoFar>,
  ): {
    lines: Array<{
      line: OrderLineValue;
      qty: number;
      restock: boolean;
      taxable: number;
      tax: number;
      total: number;
    }>;
    taxable: number;
    tax: number;
    total: number;
  } {
    const seen = new Set<string>();
    const lines = dto.lines.map((req) => {
      const line = values.get(req.orderLineId);
      const before = prior.get(req.orderLineId) ?? NOTHING_RETURNED;
      const returnable = line
        ? Math.max(0, line.quantity - before.quantity)
        : 0;
      if (!line || seen.has(req.orderLineId) || req.qty > returnable) {
        throw new UnprocessableEntityException({
          code: 'RETURN_LINE_INVALID',
          message: !line
            ? 'That item isn’t on this bill (or was cancelled).'
            : seen.has(req.orderLineId)
              ? 'The same item is in the return twice.'
              : returnable === 0
                ? `${line.name} has already been returned.`
                : `Only ${returnable} of ${line.name} can still be returned.`,
          details: { orderLineId: req.orderLineId, returnableQty: returnable },
        });
      }
      seen.add(req.orderLineId);
      return {
        line,
        qty: req.qty,
        restock: req.restock === true,
        ...returnValueFor(line, req.qty, before),
      };
    });
    const sum = (k: 'taxable' | 'tax' | 'total') =>
      roundMoney(lines.reduce((s, l) => s + l[k], 0));
    return {
      lines,
      taxable: sum('taxable'),
      tax: sum('tax'),
      total: sum('total'),
    };
  }

  /**
   * RX-20 (retail-erp-plan §8 Q10): reversal rows for the commission earned
   * on the returned lines (`commissionReversals`: pro rata to the units, the
   * last units take the rest), dated the return's time so they land in the
   * pay period the goods came back in. Called only for a sale that named a
   * salesperson (no read otherwise); one read, and a write only when someone
   * earned on those lines. Rows earned before RX-20 name no line and stay.
   */
  static async reverseCommissionsTx(
    tx: Pick<Prisma.TransactionClient, 'staffCommission'>,
    p: {
      businessId: string;
      orderId: string;
      returnId: string;
      createdAt: Date;
      lines: Parameters<typeof commissionReversals>[1];
    },
  ): Promise<number> {
    const lineIds = p.lines.map((l) => l.orderLineId);
    if (lineIds.length === 0) return 0;
    const rows = await tx.staffCommission.findMany({
      where: {
        businessId: p.businessId,
        orderId: p.orderId,
        orderLineId: { in: lineIds },
      },
      select: {
        businessUserId: true,
        orderLineId: true,
        menuItemId: true,
        itemName: true,
        basisAmount: true,
        rateType: true,
        rateValue: true,
        amount: true,
        currency: true,
        source: true,
        salesReturnId: true,
      },
    });
    if (rows.length === 0) return 0;
    const reversals = commissionReversals(
      rows.map((r) => ({
        ...r,
        basisAmount: Number(r.basisAmount),
        rateValue: Number(r.rateValue),
        amount: Number(r.amount),
      })),
      p.lines,
    );
    if (reversals.length === 0) return 0;
    await tx.staffCommission.createMany({
      data: reversals.map((r) => ({
        businessId: p.businessId,
        orderId: p.orderId,
        salesReturnId: p.returnId,
        businessUserId: r.businessUserId,
        orderLineId: r.orderLineId,
        menuItemId: r.menuItemId,
        itemName: r.itemName,
        basisAmount: r.basisAmount,
        rateType: r.rateType,
        rateValue: r.rateValue,
        amount: r.amount,
        currency: r.currency,
        source: r.source,
        earnedAt: p.createdAt,
      })),
    });
    return reversals.length;
  }

  async createReturn(
    businessId: string,
    staffId: string,
    dto: CreateReturnDto,
    context: { ipAddress?: string; userAgent?: string } | undefined,
    actor: { role: string | null | undefined },
  ): Promise<CreateReturnResponseDto> {
    const hash = ReturnsService.fingerprint(dto);
    const prior = await this.findByKey(businessId, dto.idempotencyKey);
    if (prior) return this.replay(businessId, prior, hash);

    const refundMethod = dto.refundMethod ?? 'original';
    const reason = dto.reason?.trim()
      ? scrubContactDetails(dto.reason.trim(), 500)
      : undefined;
    let outcome: CreatedReturn;
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        // The order lock serialises every return, refund and payment on the
        // bill: the returned quantities read next can't move under us.
        if (!(await lockOrderForPayment(tx, dto.orderId, businessId))) {
          throw new NotFoundException('Order not found');
        }
        const order = await tx.order.findFirst({
          where: { id: dto.orderId, businessId, deletedAt: null },
          select: ORDER_FOR_RETURN_SELECT,
        });
        if (!order) throw new NotFoundException('Order not found');
        ReturnsService.assertReturnable(order);

        const values = orderLineValues(order.items, order.pricing);
        const soFar = await ReturnsService.returnedSoFar(
          tx,
          businessId,
          order.id,
          values,
        );
        const priced = ReturnsService.priceReturn(dto, values, soFar);
        // RX-19: a STAFF member's return is capped at the business's limit
        // per bill (earlier returns on it included), on the values just
        // priced under the lock (never a client amount).
        if (ReturnsService.capsStaff(actor.role)) {
          ReturnsService.assertStaffRefundMethod(refundMethod);
          const business = await tx.business.findFirst({
            where: { id: businessId },
            select: { settings: true },
          });
          const before = [...soFar.values()].reduce(
            (sum, r) => sum + r.taxable + r.tax,
            0,
          );
          ReturnsService.assertWithinStaffLimit(
            priced.total,
            staffReturnLimitOf(business?.settings),
            before,
          );
        }
        const returnId = randomUUID();
        const refunds = await this.refunds.refundReturnTx(tx, {
          businessId,
          staffId,
          orderId: order.id,
          order,
          returnId,
          amount: priced.total,
          taxable: priced.taxable,
          tax: priced.tax,
          refundMethod,
          reason,
          restock: priced.lines
            .filter((l) => l.restock)
            .map((l) => ({ orderLineId: l.line.lineId, qty: l.qty })),
          context,
        });
        const createdAt = new Date();
        const lineRows = priced.lines.map((l) => ({
          id: randomUUID(),
          returnId,
          businessId,
          orderId: order.id,
          orderLineId: l.line.lineId,
          menuItemId: l.line.menuItemId,
          variantId: l.line.variantId ?? null,
          name: l.line.name,
          quantity: l.qty,
          lineQuantity: l.line.quantity,
          taxRate: l.line.taxRate,
          taxableValue: l.taxable,
          taxValue: l.tax,
          totalValue: l.total,
          restock: l.restock,
          createdAt,
        }));
        // ORD-5: the part given back as credit is held on the return (its
        // id is the credit id), spent by `return_credit` payments.
        const credit = roundMoney(refunds.creditAmount ?? 0);
        const head = await tx.salesReturn.create({
          data: {
            id: returnId,
            businessId,
            orderId: order.id,
            settlement: ReturnsService.settlementOf(
              credit,
              priced.total,
              refunds.walletAmount ?? 0,
            ),
            ...(credit > 0 && { creditAmount: credit, creditBalance: credit }),
            currency: order.currency,
            taxableValue: priced.taxable,
            taxValue: priced.tax,
            totalValue: priced.total,
            refundIds: refunds.refunds.map((r) => r.refundId),
            reason: reason ?? null,
            idempotencyKey: dto.idempotencyKey,
            idempotencyHash: hash,
            createdBy: staffId,
            createdAt,
          },
        });
        await tx.salesReturnLine.createMany({ data: lineRows });
        // RX-20: take back the commission earned on what came back, in
        // this transaction (a rolled-back return reverses nothing).
        if (
          salespeopleOf({
            salesStaffId: order.salesStaffId,
            items: Array.isArray(order.items)
              ? (order.items as { soldBy?: unknown; status?: unknown }[])
              : [],
          }).length > 0
        ) {
          await ReturnsService.reverseCommissionsTx(tx, {
            businessId,
            orderId: order.id,
            returnId,
            createdAt,
            lines: priced.lines.map((l) => ({
              orderLineId: l.line.lineId,
              lineQuantity: l.line.quantity,
              quantityBefore: soFar.get(l.line.lineId)?.quantity ?? 0,
              quantity: l.qty,
            })),
          });
        }
        const row: PresentableReturn = { ...head, lines: lineRows };
        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'sales_return.create',
            resource: 'order',
            resourceId: order.id,
            details: {
              salesReturnId: returnId,
              orderNumber: order.orderNumber,
              invoiceNumber: order.invoiceNumber,
              totalValue: priced.total,
              refundMethod,
              ...(credit > 0 && { creditAmount: credit }),
              lines: priced.lines.map((l) => ({
                orderLineId: l.line.lineId,
                qty: l.qty,
                restock: l.restock,
              })),
              creditNotes: refunds.refunds
                .map((r) => r.creditNoteNumber)
                .filter(Boolean),
            } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        return { row, refunds, bill: order };
      });
    } catch (error) {
      // A concurrent send of the same key committed first; everything this
      // one wrote rolled back. Answer with the winner's return.
      if (isUniqueViolation(error)) {
        const raced = await this.findByKey(businessId, dto.idempotencyKey);
        if (raced) return this.replay(businessId, raced, hash);
      }
      throw error;
    }

    const drawerWarning = await this.refunds.afterReturn(
      businessId,
      outcome.row.orderId,
      outcome.refunds,
    );
    const doc = await this.returnDocumentFor(businessId, outcome.bill);
    return ReturnsService.createdAnswer(outcome, doc, drawerWarning);
  }

  /**
   * CQ-16: the credit note's document fields from the bill read under the
   * lock. F-15: the business type is read (after the commit) only when a
   * line has no HSN/SAC of its own, the only use of it here.
   */
  private async returnDocumentFor(
    businessId: string,
    bill: OrderForReturn,
  ): Promise<ReturnOrderDocument> {
    if (!linesNeedHsnFallback(bill.pricing)) {
      return returnOrderDocument(bill, null);
    }
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    return returnOrderDocument(bill, business?.type);
  }

  /** The answer to a new return: the credit note (CQ-16 with its document fields) and warnings. */
  private static createdAnswer(
    outcome: CreatedReturn,
    doc: ReturnOrderDocument,
    drawerWarning: Awaited<ReturnType<ReturnRefunds['afterReturn']>>,
  ): CreateReturnResponseDto {
    return {
      salesReturn: ReturnsService.withDocument(
        ReturnsService.present(outcome.row, outcome.refunds.refunds),
        doc,
      ),
      orderPaymentStatus: outcome.refunds.orderPaymentStatus,
      ...(outcome.refunds.drawerRecorded !== undefined && {
        drawerRecorded: outcome.refunds.drawerRecorded,
      }),
      ...(drawerWarning && { drawerWarning }),
      ...(outcome.refunds.cashForNonCash && {
        refundWarning: {
          code: 'REFUND_CASH_FOR_NON_CASH' as const,
          message:
            'Part of this bill was not paid in cash, but it was refunded in cash. It is taken out of the drawer count.',
          paidBy: outcome.refunds.cashForNonCash,
        },
      }),
      ...ReturnsService.walletFields(outcome.refunds),
    };
  }

  /**
   * RX-48 / CH-FX3: the return's wallet figures for its answer: everything
   * that went to a wallet, and (when the return credited the bill's
   * customer) what it credited beside that wallet's balance after.
   */
  private static walletFields(refunds: ReturnRefundOutcome) {
    return {
      ...((refunds.walletAmount ?? 0) > 0 && {
        walletAmount: refunds.walletAmount,
      }),
      ...(refunds.walletBalanceAfter !== undefined && {
        walletCreditedAmount: refunds.walletCreditedAmount,
        walletBalanceAfter: refunds.walletBalanceAfter,
      }),
    };
  }

  /**
   * The id of the order carrying this tax invoice number in this business
   * (exact; `@@unique([businessId, invoiceNumber])`), for
   * `GET …/orders/by-invoice`. 404 when none does.
   */
  async orderIdByInvoice(
    businessId: string,
    invoiceNumber: string,
  ): Promise<string> {
    const order = await this.prisma.order.findFirst({
      where: { businessId, invoiceNumber, deletedAt: null },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('No bill with that invoice number');
    return order.id;
  }

  /** What an order can still return, valued by the server, for the return sheet. */
  async getReturnable(
    businessId: string,
    orderId: string,
  ): Promise<ReturnableOrderResponseDto> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: ORDER_FOR_RETURN_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    const values = orderLineValues(order.items, order.pricing);
    const [prior, payments] = await Promise.all([
      ReturnsService.returnedSoFar(this.prisma, businessId, order.id, values),
      this.prisma.payment.findMany({
        where: { orderId: order.id, businessId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const lines = [...values.values()].map((line) => {
      const before = prior.get(line.lineId) ?? NOTHING_RETURNED;
      const returnableQty = Math.max(0, line.quantity - before.quantity);
      return {
        orderLineId: line.lineId,
        name: line.name,
        menuItemId: line.menuItemId,
        ...(line.variantId && { variantId: line.variantId }),
        ...(line.variantLabel && { variantLabel: line.variantLabel }),
        quantity: line.quantity,
        returnedQty: before.quantity,
        returnableQty,
        taxRate: line.taxRate,
        taxableValue: line.taxable,
        taxValue: line.tax,
        totalValue: line.total,
        returnableValue: returnValueFor(line, returnableQty, before).total,
      };
    });
    const held = payments
      .map((p) => ({
        paymentId: p.id,
        method: p.method,
        refundable: paymentBreakdown(p).held,
      }))
      .filter((p) => p.refundable > 0);
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      invoiceNumber: order.invoiceNumber,
      invoicedAt: order.invoicedAt,
      paymentStatus: order.paymentStatus,
      currency: order.currency,
      returnable: ReturnsService.isReturnable(order),
      hasCustomer: !!order.customerId,
      lines,
      payments: held,
      refundable: roundMoney(held.reduce((s, p) => s + p.refundable, 0)),
    };
  }

  /**
   * `POST …/returns/quote`: what these lines are worth if returned now,
   * priced exactly as `createReturn` prices them (stored pricing, the same
   * cumulative cap), with nothing written and no lock taken. The return
   * itself is priced again under the order lock, so a preview can only be
   * stale, never trusted.
   */
  async quoteReturn(
    businessId: string,
    dto: QuoteReturnDto,
  ): Promise<ReturnQuoteResponseDto> {
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
      select: ORDER_FOR_RETURN_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    ReturnsService.assertReturnable(order);
    const values = orderLineValues(order.items, order.pricing);
    const priced = ReturnsService.priceReturn(
      dto,
      values,
      await ReturnsService.returnedSoFar(
        this.prisma,
        businessId,
        order.id,
        values,
      ),
    );
    return {
      orderId: order.id,
      currency: order.currency,
      lines: priced.lines.map((l) => ({
        orderLineId: l.line.lineId,
        name: l.line.name,
        qty: l.qty,
        taxableValue: l.taxable,
        taxValue: l.tax,
        totalValue: l.total,
      })),
      taxableValue: priced.taxable,
      taxValue: priced.tax,
      totalValue: priced.total,
    };
  }

  async listReturns(
    businessId: string,
    q: { orderId?: string; settlement?: string; limit?: number },
  ): Promise<{ returns: SalesReturnDto[] }> {
    const rows = await this.prisma.salesReturn.findMany({
      where: {
        businessId,
        ...(q.orderId && { orderId: q.orderId }),
        ...(q.settlement && { settlement: q.settlement }),
      },
      include: { lines: true },
      orderBy: { createdAt: 'desc' },
      take: Math.min(100, Math.max(1, q.limit ?? 50)),
    });
    const [refunds, orders] = await Promise.all([
      this.refundRecords(
        businessId,
        rows.flatMap((r) => r.refundIds),
      ),
      this.orderDocuments(
        businessId,
        rows.map((r) => r.orderId),
      ),
    ]);
    return {
      returns: rows.map((r) =>
        ReturnsService.withDocument(
          ReturnsService.present(
            r,
            r.refundIds.map((id) => refunds.get(id)).filter((x) => !!x),
          ),
          orders.get(r.orderId),
        ),
      ),
    };
  }

  async getReturn(businessId: string, id: string): Promise<SalesReturnDto> {
    const row = await this.prisma.salesReturn.findFirst({
      where: { id, businessId },
      include: { lines: true },
    });
    if (!row) throw new NotFoundException('Return not found');
    const [refunds, orders] = await Promise.all([
      this.refundRecords(businessId, row.refundIds),
      this.orderDocuments(businessId, [row.orderId]),
    ]);
    return ReturnsService.withDocument(
      ReturnsService.present(
        row,
        row.refundIds.map((rid) => refunds.get(rid)).filter((x) => !!x),
      ),
      orders.get(row.orderId),
    );
  }

  /**
   * The bills' order and invoice numbers, and (CQ-16) what the credit note
   * prints from them: the customer (name, last four phone digits) and each
   * line's HSN/SAC. This business only.
   */
  private async orderDocuments(businessId: string, ids: readonly string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<string, ReturnOrderDocument>();
    const rows = await this.prisma.order.findMany({
      where: { businessId, id: { in: unique } },
      select: {
        id: true,
        orderNumber: true,
        invoiceNumber: true,
        customerInfo: true,
        pricing: true,
        business: { select: { type: true } },
      },
    });
    return new Map(
      rows.map((o) => [o.id, returnOrderDocument(o, o.business?.type)]),
    );
  }

  /** CQ-16: the return with its bill's numbers, customer and line HSNs. */
  private static withDocument(
    dto: SalesReturnDto,
    doc: ReturnOrderDocument | undefined,
  ): SalesReturnDto {
    return {
      ...dto,
      orderNumber: doc?.orderNumber ?? null,
      invoiceNumber: doc?.invoiceNumber ?? null,
      ...(doc?.customer && { customer: doc.customer }),
      lines: dto.lines.map((l) => {
        const hsn = doc?.hsnByLine.get(l.orderLineId);
        return hsn ? { ...l, hsn } : l;
      }),
    };
  }

  private findByKey(businessId: string, key: string) {
    return this.prisma.salesReturn.findUnique({
      where: { businessId_idempotencyKey: { businessId, idempotencyKey: key } },
      include: { lines: true },
    });
  }

  private async replay(
    businessId: string,
    prior: ReturnRow,
    hash: string,
  ): Promise<CreateReturnResponseDto> {
    assertSameRequest(prior.idempotencyHash, hash);
    const [refunds, order] = await Promise.all([
      this.refundRecords(businessId, prior.refundIds),
      this.prisma.order.findFirst({
        where: { id: prior.orderId, businessId },
        select: {
          paymentStatus: true,
          orderNumber: true,
          invoiceNumber: true,
          customerInfo: true,
          pricing: true,
          business: { select: { type: true } },
        },
      }),
    ]);
    return {
      salesReturn: ReturnsService.withDocument(
        ReturnsService.present(
          prior,
          prior.refundIds.map((id) => refunds.get(id)).filter((x) => !!x),
        ),
        order?.orderNumber
          ? returnOrderDocument(order, order.business?.type)
          : undefined,
      ),
      orderPaymentStatus: order?.paymentStatus ?? 'partially_refunded',
      idempotentReplay: true,
    };
  }

  private async refundRecords(businessId: string, ids: readonly string[]) {
    if (!ids.length) return new Map<string, RefundRecordView>();
    const rows = await this.prisma.refund.findMany({
      where: { businessId, id: { in: [...ids] } },
      select: {
        id: true,
        paymentId: true,
        amount: true,
        method: true,
        creditNoteNumber: true,
        creditNoteFinancialYear: true,
      },
    });
    return new Map<string, RefundRecordView>(
      rows.map((r) => [
        r.id,
        {
          refundId: r.id,
          paymentId: r.paymentId,
          amount: Number(r.amount),
          method: r.method,
          creditNoteNumber: r.creditNoteNumber,
          creditNoteFinancialYear: r.creditNoteFinancialYear,
        },
      ]),
    );
  }

  static present(
    row: PresentableReturn,
    refunds: readonly RefundRecordView[],
  ): SalesReturnDto {
    return {
      id: row.id,
      businessId: row.businessId,
      orderId: row.orderId,
      settlement: row.settlement,
      currency: row.currency,
      taxableValue: money(row.taxableValue),
      taxValue: money(row.taxValue),
      totalValue: money(row.totalValue),
      refundIds: row.refundIds,
      creditAmount:
        row.creditAmount === null || row.creditAmount === undefined
          ? null
          : money(row.creditAmount),
      creditBalance:
        row.creditBalance === null || row.creditBalance === undefined
          ? null
          : money(row.creditBalance),
      creditExpiresAt: row.creditExpiresAt ?? null,
      reason: row.reason,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      lines: row.lines.map((l) => ({
        id: l.id,
        orderLineId: l.orderLineId,
        menuItemId: l.menuItemId,
        ...(l.variantId && { variantId: l.variantId }),
        name: l.name,
        quantity: l.quantity,
        lineQuantity: l.lineQuantity,
        taxRate: money(l.taxRate),
        taxableValue: money(l.taxableValue),
        taxValue: money(l.taxValue),
        totalValue: money(l.totalValue),
        restock: l.restock,
      })),
      refunds: [...refunds],
    };
  }
}

interface RefundRecordView {
  refundId: string;
  paymentId: string;
  amount: number;
  method: string;
  creditNoteNumber: string | null;
  creditNoteFinancialYear: string | null;
}

/** A return just written, its refunds and (CQ-16) the bill it was read from. */
interface CreatedReturn {
  row: PresentableReturn;
  refunds: ReturnRefundOutcome;
  bill: OrderForReturn;
}

/** CQ-16: what a credit note prints from its bill. */
interface ReturnOrderDocument {
  orderNumber: string;
  invoiceNumber: string | null;
  customer: OrderReceiptCustomer | null;
  /** Order line id → HSN/SAC (the line's own code, else the type's default). */
  hsnByLine: Map<string, string>;
}

function returnOrderDocument(
  o: {
    orderNumber: string;
    invoiceNumber: string | null;
    customerInfo?: unknown;
    pricing: unknown;
  },
  businessType: string | null | undefined,
): ReturnOrderDocument {
  return {
    orderNumber: o.orderNumber,
    invoiceNumber: o.invoiceNumber,
    customer: receiptCustomerOf(o.customerInfo),
    hsnByLine: lineHsnCodes(o.pricing, defaultHsnFor(businessType)),
  };
}
