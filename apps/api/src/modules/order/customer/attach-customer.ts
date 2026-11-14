// CQ-26: put a customer on an existing, still unpaid bill (an online or QR
// order paid at the till, a ticket sent to the kitchen before the customer
// was known), so the bill earns loyalty points when it is settled
// (`PaymentService.earnOnSettlementTx` reads `order.customerId`). One
// transaction under the order's row lock (the lock every payment takes, so a
// payment can't settle between the check and the write); ids only, no
// contact details are read or written.
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import type { OrderAuditEntry } from '../interfaces';
import type { LockedOrderStep } from '../interfaces/order-facade.interface';
import type { OrderGateway } from '../order.gateway';
import { assertAppOrderEditable } from '../order-aggregator';

type Tx = Prisma.TransactionClient;
type LockedOrder = Prisma.OrderGetPayload<object>;

export interface AttachCustomerInput {
  actor: { businessId: BusinessId; userId: UserId };
  orderId: OrderId;
  customerId: string;
}

export interface AttachCustomerDeps {
  withLockedOrder: <T>(
    businessId: BusinessId,
    orderId: OrderId,
    fn: LockedOrderStep<T>,
  ) => Promise<T>;
  gateway: Pick<OrderGateway, 'emitOrderUpdated'>;
}

/** Statuses whose bill is over: no customer change. */
const CLOSED_STATUSES = new Set(['cancelled', 'refunded']);

/** Customers that can't be put on a bill (erased: a tombstone; merged: gone). */
const UNATTACHABLE_CUSTOMER_STATUSES = ['erased', 'merged'];

function lockedError(): ConflictException {
  return new ConflictException({
    code: 'ORDER_CUSTOMER_LOCKED',
    message: 'This order is paid or closed, so its customer can’t change.',
  });
}

/**
 * Unpaid (nothing taken yet) and not cancelled or refunded. App orders keep
 * the app's customer (`AGGREGATOR_ORDER_LOCKED`).
 */
export function assertCustomerAttachable(order: {
  status: string;
  paymentStatus: string;
  orderSource?: string | null;
}): void {
  assertAppOrderEditable(order);
  if (CLOSED_STATUSES.has(order.status)) throw lockedError();
  if (order.paymentStatus !== 'pending') throw lockedError();
}

/** The customer, in this business only (a foreign id is a plain 404). */
async function requireBusinessCustomer(
  tx: Tx,
  businessId: BusinessId,
  customerId: string,
): Promise<void> {
  const found = await tx.customer.findFirst({
    where: {
      id: customerId,
      businessId,
      status: { notIn: UNATTACHABLE_CUSTOMER_STATUSES },
    },
    select: { id: true },
  });
  if (!found) {
    throw new NotFoundException({
      code: 'CUSTOMER_NOT_FOUND',
      message: 'No such customer in this business.',
    });
  }
}

async function writeCustomer(
  tx: Tx,
  input: AttachCustomerInput,
  order: LockedOrder,
): Promise<LockedOrder> {
  const { actor, customerId } = input;
  const auditTrail = (order.auditTrail ?? []) as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: 'order.customer_attached',
    performedBy: actor.userId,
    performedAt: new Date().toISOString(),
    details: { customerId },
  });
  const updated = await tx.order.update({
    where: { id: order.id },
    data: { customerId, auditTrail: auditTrail as unknown as object[] },
  });
  await tx.auditLog.create({
    data: {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'order.customer_attach',
      resource: 'order',
      resourceId: order.id,
      // Ids only: the customer's name and phone never enter the audit log.
      details: { orderNumber: order.orderNumber, customerId } as object,
    },
  });
  return updated;
}

/** The attach under the order's lock; `changed: false` for a repeat. */
export async function attachCustomerInTx(
  tx: Tx,
  order: LockedOrder,
  input: AttachCustomerInput,
): Promise<{ order: LockedOrder; changed: boolean }> {
  if (order.customerId === input.customerId) return { order, changed: false };
  assertCustomerAttachable(order);
  if (order.customerId) {
    throw new ConflictException({
      code: 'ORDER_CUSTOMER_ALREADY_SET',
      message: 'This order already has a customer.',
    });
  }
  await requireBusinessCustomer(tx, input.actor.businessId, input.customerId);
  return { order: await writeCustomer(tx, input, order), changed: true };
}

/**
 * `PUT …/orders/:orderId/customer`: idempotent (the same customer again is a
 * no-op that writes nothing); a different customer on a bill that has one is
 * 409 `ORDER_CUSTOMER_ALREADY_SET`; paid / cancelled / refunded is 409
 * `ORDER_CUSTOMER_LOCKED`; a customer of another business is 404.
 */
export async function attachOrderCustomer(
  input: AttachCustomerInput,
  deps: AttachCustomerDeps,
): Promise<{ order: LockedOrder }> {
  const { businessId } = input.actor;
  const result = await deps.withLockedOrder(
    businessId,
    input.orderId,
    (tx, order) => attachCustomerInTx(tx, order, input),
  );
  if (result.changed) deps.gateway.emitOrderUpdated(businessId, result.order);
  return { order: result.order };
}
