import type { BusinessId, OrderId, PaymentId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import {
  computeSplitShare,
  splitState,
  type SplitRefusal,
  type SplitShare,
  type SplitState,
} from '@ocopus/domain';
import { generateReceiptNumber } from 'src/lib/common';
import { netSettled } from 'src/lib/payments';
import type { PaymentMethod, Receipt } from '../interfaces';
import {
  splitOrderInput,
  splitPriorPayments,
  splitRequestOf,
} from '../tenders';
import type { ContactVisibility, PaymentQueryDeps } from './queries.types';

/** One payment of one business. */
export interface PaymentLookup {
  businessId: BusinessId;
  paymentId: PaymentId;
}

/** `POST …/payments/split/preview`: the order and the split asked about. */
export interface SplitPreviewRequest {
  orderId: OrderId;
  split?: SplitPreviewAsk;
}

/** The split a preview asks about (as the payment's own `split`). */
export interface SplitPreviewAsk {
  mode: string;
  parts?: number;
  lines?: SplitPreviewLine[];
}

/** One order line (and how much of it) in an itemised split. */
export interface SplitPreviewLine {
  lineId: string;
  quantity: number;
}

/** A rider's collection key (already namespaced by the delivery). */
export interface DeliveryCollectionKey {
  businessId: BusinessId;
  idempotencyKey: string;
}

/** An order's payments, as a member may see them. */
export interface OrderPaymentsQuery extends ContactVisibility {
  businessId: BusinessId;
  orderId: OrderId;
}

/** Where the split stands, and the next share or why it is refused. */
export interface SplitPreview {
  state: SplitState;
  share: SplitShare | null;
  refusal: SplitRefusal | null;
}

/** The order lines and totals a printed receipt reads. */
interface ReceiptOrder {
  items: unknown;
  pricing: unknown;
}

/**
 * `customerInfo` as a member may see it: the name only unless they can see
 * revenue (MANAGER+, ACCOUNTANT). Payment rows carry whatever the till
 * typed, phone and email included; STAFF reading a payment for the order
 * page don't need them (PII audit on finance phase A).
 */
export function withContact<T extends { customerInfo: unknown }>(
  payment: T,
  revealContact: boolean,
): T {
  if (revealContact) return payment;
  const info = (payment.customerInfo ?? {}) as { name?: unknown };
  return {
    ...payment,
    customerInfo: typeof info.name === 'string' ? { name: info.name } : {},
  };
}

/**
 * Where the order's split stands and, when a split is given, the share the
 * next payment would cover (the same computation the payment runs under
 * the lock). Reads only.
 */
export async function previewSplit(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  dto: SplitPreviewRequest,
): Promise<SplitPreview> {
  const order = await deps.prisma.order.findFirst({
    where: { id: dto.orderId, businessId, deletedAt: null },
    select: { items: true, pricing: true, balanceDue: true },
  });
  if (!order) throw new NotFoundException('Order not found');
  const input = splitOrderInput(order);
  const prior = await splitPriorPayments(deps.prisma, businessId, dto.orderId);
  const state = splitState(input, prior);
  if (!dto.split) return { state, share: null, refusal: null };
  const outcome = computeSplitShare(input, prior, splitRequestOf(dto.split));
  return 'code' in outcome
    ? { state, share: null, refusal: outcome.code }
    : { state, share: outcome.share, refusal: null };
}

/** QA-5: the payment a rider's collection key already recorded, if any. */
export function findDeliveryCollection(
  deps: PaymentQueryDeps,
  key: DeliveryCollectionKey,
) {
  return deps.prisma.payment.findFirst({
    where: {
      businessId: key.businessId,
      idempotencyKey: key.idempotencyKey,
      deletedAt: null,
    },
    select: { id: true, orderId: true, amount: true, method: true },
  });
}

/** An order's payments, newest first, and the money they hold. */
export async function getPaymentsByOrder(
  deps: PaymentQueryDeps,
  q: OrderPaymentsQuery,
) {
  const { businessId, orderId } = q;
  const payments = await deps.prisma.payment.findMany({
    where: { businessId, orderId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  // Only money actually held counts — a pending self-report is not paid.
  const totalPaid = netSettled(payments);
  const figures = await deps.refundFigures(businessId, payments);
  return {
    payments: payments.map((p) => ({
      ...withContact(p, q.revealContact ?? false),
      ...figures.get(p.id),
    })),
    totalPaid,
  };
}

/** One payment with its order and who took it. */
export async function getPaymentById(
  deps: PaymentQueryDeps,
  q: PaymentLookup & ContactVisibility,
) {
  const { businessId, paymentId } = q;
  const payment = await deps.prisma.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
    include: {
      order: {
        select: {
          id: true,
          orderNumber: true,
          items: true,
          pricing: true,
          status: true,
        },
      },
      processor: { select: { id: true, name: true } },
    },
  });
  if (!payment) {
    throw new NotFoundException('Payment not found');
  }
  const figures = await deps.refundFigures(businessId, [payment]);
  return {
    payment: {
      ...withContact(payment, q.revealContact ?? false),
      ...figures.get(payment.id),
    },
  };
}

/** The receipt's lines and totals from the order. */
function receiptLines(order: ReceiptOrder) {
  const orderItems = order.items as Array<{
    name: string;
    quantity: number;
    basePrice: number;
    totalPrice: number;
  }>;
  const pricing = order.pricing as {
    subtotal: number;
    taxAmount: number;
    discountAmount: number;
    total: number;
  };
  return {
    items: orderItems.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      price: item.basePrice,
      total: item.totalPrice,
    })),
    subtotal: pricing.subtotal,
    tax: pricing.taxAmount,
    discount: pricing.discountAmount,
    total: pricing.total,
  };
}

/** A payment's receipt, with the business's name and contact. */
export async function generateReceipt(
  deps: PaymentQueryDeps,
  q: PaymentLookup,
) {
  const { businessId, paymentId } = q;
  const payment = await deps.prisma.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
    include: {
      order: true,
      business: {
        select: { name: true, address: true, contact: true },
      },
    },
  });
  if (!payment) {
    throw new NotFoundException('Payment not found');
  }
  const stored = payment.receipt as { receiptNumber?: string; change?: number };
  const receiptNumber = stored?.receiptNumber || generateReceiptNumber();
  const generatedAt = new Date().toISOString();
  const receipt: Receipt = {
    receiptNumber,
    generatedAt,
    ...receiptLines(payment.order),
    paymentMethod: payment.method as PaymentMethod,
    amountPaid: Number(payment.amount),
    change: stored?.change,
  };
  return {
    receipt,
    business: payment.business,
    orderNumber: payment.orderNumber,
    paymentNumber: payment.paymentNumber,
  };
}
