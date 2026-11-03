import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { decryptField } from 'src/lib/crypto/field-encryption';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  offsetPage,
  offsetResult,
  snapshotAt,
  type OffsetResult,
} from 'src/lib/admin-list';
import type { AdminBusinessTabQueryDto } from './dto/admin-list-queries.dto';
import { maskedOrderCustomer, redactWebhookPayload } from './admin-redaction';
import {
  adminAudit,
  asRecord,
  auditRead,
  type AdminContext,
  type AdminDeps,
} from './admin-shared';

/** An order's total from its pricing snapshot, as a 2-decimal string. */
function orderTotal(pricing: unknown): string | null {
  const t = asRecord(pricing).total;
  return typeof t === 'number' || typeof t === 'string'
    ? Number(t).toFixed(2)
    : null;
}

/** A stored (encrypted) customer field, opened for one response. */
function openField(v: unknown): string | null {
  return typeof v === 'string' && v ? decryptField(v) || null : null;
}

/** Which customer fields an order holds (the reveal audit lists them). */
function revealedFields(
  info: Record<string, unknown>,
  deliveryAddress: string | null,
): string[] {
  return ['name', 'phone', 'email', 'deliveryAddress'].filter((f) =>
    f === 'deliveryAddress' ? !!deliveryAddress : !!info[f],
  );
}

/** One audit log row for the business tab: details scrubbed, email masked. */
function businessAuditRow<
  T extends {
    details: Prisma.JsonValue;
    user: { id: string; name: string | null; email: string } | null;
  },
>(l: T) {
  return {
    ...l,
    // Order flows put the customer's name in `details`: scrubbed (D19).
    details: redactWebhookPayload(l.details) as Record<string, unknown> | null,
    user: l.user
      ? { id: l.user.id, name: l.user.name, email: maskEmail(l.user.email) }
      : null,
  };
}

/** The business drawer's tabs (pa03) and the order customer reveal (D19). */
export class AdminBusinessRecordsService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  async adminGetBusinessOrders(
    businessId: string,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.OrderWhereInput = {
      businessId,
      deletedAt: null,
      createdAt: { lte: asOf },
      ...(q.status ? { status: q.status } : {}),
    };

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
        // Explicit select (BE-PA-21): no customerInfo/address, no tracking
        // token; the customer is an initial and a masked phone (D19).
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          orderType: true,
          orderChannel: true,
          currency: true,
          pricing: true,
          createdAt: true,
          customerInfo: true,
          deliveryAddress: true,
          payments: {
            select: { id: true, amount: true, method: true, status: true },
          },
          staff: { select: { id: true, name: true } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    await auditRead(this.prisma, ctx, 'orders', businessId);

    return offsetResult(
      orders.map(({ customerInfo, deliveryAddress, pricing, ...o }) => ({
        ...o,
        total: orderTotal(pricing),
        customer: maskedOrderCustomer(customerInfo, deliveryAddress),
      })),
      total,
      p,
      asOf,
    );
  }

  async adminGetBusinessPayments(
    businessId: string,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.PaymentWhereInput = {
      businessId,
      deletedAt: null,
      createdAt: { lte: asOf },
    };

    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
        // Explicit select (BE-PA-21): never gatewayResponse, customerInfo or
        // the billing address.
        select: {
          id: true,
          paymentNumber: true,
          orderNumber: true,
          amount: true,
          currency: true,
          method: true,
          status: true,
          gatewayType: true,
          processedAt: true,
          createdAt: true,
          order: { select: { orderNumber: true, status: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);
    await auditRead(this.prisma, ctx, 'payments', businessId);

    return offsetResult(payments, total, p, asOf);
  }

  async adminGetBusinessAuditLogs(
    businessId: string,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit, 50);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.AuditLogWhereInput = {
      businessId,
      createdAt: { lte: asOf },
    };

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
        // The DTO's fields only: the hash-chain columns (`chain_seq` is a
        // BigInt) never leave, and JSON can't carry a BigInt anyway.
        select: {
          id: true,
          action: true,
          resource: true,
          resourceId: true,
          createdAt: true,
          ipAddress: true,
          details: true,
          user: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    await auditRead(this.prisma, ctx, 'audit_logs', businessId);

    return offsetResult(logs.map(businessAuditRow), total, p, asOf);
  }

  /**
   * Reveal one order's customer details (D19): decrypted server-side for
   * this response only, refused without a reason, audited per reveal. The
   * tracking token and payment method never leave.
   */
  async revealOrderCustomer(
    businessId: string,
    orderId: string,
    reason: string,
    ctx: AdminContext,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId },
      select: { id: true, customerInfo: true, deliveryAddress: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    const info = asRecord(order.customerInfo);
    await adminAudit(this.prisma, ctx, {
      action: 'admin.reveal.order_customer',
      targetType: 'order',
      targetId: orderId,
      businessId,
      reason,
      after: { fields: revealedFields(info, order.deliveryAddress) },
    });
    return {
      orderId: order.id,
      name: openField(info.name),
      phone: openField(info.phone),
      email: openField(info.email),
      deliveryAddress: openField(order.deliveryAddress),
    };
  }
}
