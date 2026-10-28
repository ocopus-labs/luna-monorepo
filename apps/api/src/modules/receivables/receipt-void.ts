import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canVoidCustomerReceipt,
  CUSTOMER_RECEIPT_VOID_REASON_MAX,
  redactFreeText,
} from '@ocopus/domain';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import { lockCustomerForCredit } from 'src/lib/receivables';
import type { ReceivableActor } from './receivables.service';

/**
 * RX-31b: the steps of voiding a customer's receipt, in the order
 * `ReceivablesService.voidReceipt` runs them inside its transaction (see
 * there for the lock order and what a void undoes).
 */

type Tx = Prisma.TransactionClient;

/** Which receipt is voided, by whom and why. */
export interface ReceiptVoid {
  businessId: string;
  receiptId: string;
  /** The reason, trimmed and scrubbed of contact details. */
  why: string;
  actor: ReceivableActor;
}

/** The receipt row as read under its own lock. */
export interface LockedReceipt {
  number: number;
  customer_id: string;
  amount: Prisma.Decimal;
  received_into: string | null;
  drawer_session_id: string | null;
  voided_at: Date | null;
}

/** What a receipt's allocations gave out (see `receiptReleaseOf`). */
export interface ReceiptRelease {
  invoices: number;
  opening: Decimal;
  total: Decimal;
}

/** Voiding is MANAGER+ (a role-less internal caller may too). */
export function assertCanVoidReceipt(role: string | null): void {
  if (role == null || canVoidCustomerReceipt(role)) return;
  throw new ForbiddenException({
    code: 'ROLE_REQUIRED',
    message: 'Only a manager can void a customer’s receipt.',
    details: { required: 'manager' },
  });
}

/** The reason as stored (scrubbed, capped); refused when there is none. */
export function voidReasonOf(reason: string | undefined): string {
  const trimmed = reason?.trim();
  const why = trimmed
    ? redactFreeText(trimmed).slice(0, CUSTOMER_RECEIPT_VOID_REASON_MAX).trim()
    : '';
  if (why) return why;
  throw new UnprocessableEntityException({
    code: 'CUSTOMER_RECEIPT_VOID_REASON_REQUIRED',
    message: 'Say why this receipt is being voided.',
    details: { field: 'reason' },
  });
}

/**
 * Locks the customer, then the receipt row; a merge may have moved the
 * receipt meanwhile, so its owner is re-checked (and locked) under the
 * receipt's own lock. Refuses a receipt already voided.
 */
export async function lockReceiptForVoid(
  tx: Tx,
  v: ReceiptVoid,
  ownerRead: string,
): Promise<{ r: LockedReceipt; customerId: string }> {
  const { businessId, receiptId } = v;
  await lockCustomerForCredit(tx, businessId, ownerRead);
  const [r] = await tx.$queryRaw<
    LockedReceipt[]
  >`SELECT "number", "customer_id", "amount", "received_into",
               "drawer_session_id", "voided_at"
          FROM "customer_receipts"
         WHERE "business_id" = ${businessId} AND "id" = ${receiptId} FOR UPDATE`;
  if (!r) throw receiptNotFound();
  if (r.customer_id !== ownerRead) {
    await lockCustomerForCredit(tx, businessId, r.customer_id);
  }
  if (r.voided_at) throw alreadyVoided(r.voided_at);
  return { r, customerId: r.customer_id };
}

/** Gives the opening balance back exactly what the receipt paid on it. */
export async function releaseOpeningPaid(
  tx: Tx,
  v: ReceiptVoid & { customerId: string },
  opening: Decimal,
): Promise<void> {
  if (!opening.gt(0)) return;
  const { businessId, customerId } = v;
  const x = opening.toFixed(2);
  const n = await tx.$executeRaw`UPDATE "customer_opening_balances" SET
            "paid" = "paid" - ${x}::numeric, "updated_at" = now()
          WHERE "business_id" = ${businessId} AND "customer_id" = ${customerId}
            AND "paid" >= ${x}::numeric`;
  if (n !== 1) throw voidInvariant(v.receiptId);
}

/** Drawer cash comes back out of the same session, which must still be open. */
export async function assertVoidDrawerOpen(
  tx: Tx,
  businessId: string,
  sessionId: string | null,
): Promise<void> {
  const open = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "cash_drawer_sessions"
           WHERE "business_id" = ${businessId} AND "status" = 'open'
           ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
  if (!open[0] || open[0].id !== sessionId) throw voidDrawerClosed();
}

/** Marks the receipt voided (who, when, why); the row stays. */
export async function markReceiptVoided(tx: Tx, v: ReceiptVoid): Promise<void> {
  const marked = await tx.customerReceipt.updateMany({
    where: { id: v.receiptId, businessId: v.businessId, voidedAt: null },
    data: {
      voidedAt: new Date(),
      voidedBy: v.actor.userId,
      voidReason: v.why,
    },
  });
  if (marked.count !== 1) throw voidInvariant(v.receiptId);
}

/** The void's audit row: ids and amounts (the reason stays on the receipt). */
export function voidAuditData(
  v: ReceiptVoid,
  done: {
    number: string;
    customerId: string;
    amount: Decimal;
    release: ReceiptRelease;
    drawerSessionId: string | null;
  },
) {
  const { release } = done;
  return {
    businessId: v.businessId,
    userId: v.actor.userId,
    action: 'customer_receipt.void',
    resource: 'customer_receipt',
    resourceId: v.receiptId,
    details: {
      receiptNumber: done.number,
      customerId: done.customerId,
      amount: done.amount.toFixed(2),
      released: release.total.toFixed(2),
      invoices: release.invoices,
      opening: release.opening.toFixed(2),
      ...(done.drawerSessionId && { drawerSessionId: done.drawerSessionId }),
    },
    ipAddress: v.actor.context?.ipAddress,
    userAgent: v.actor.context?.userAgent,
  };
}

/**
 * RX-31b: what a receipt's stored allocations put on invoices and on the
 * customer's opening balance (what a void gives back).
 */
export function receiptReleaseOf(
  allocations: ReadonlyArray<{
    target: string;
    orderId: string | null;
    amount: Decimal | string | number;
  }>,
): ReceiptRelease {
  const orders = new Set<string>();
  let opening: Decimal = ZERO;
  let total: Decimal = ZERO;
  for (const a of allocations) {
    const x = dec(a.amount);
    total = total.add(x);
    if (a.target === 'opening' || !a.orderId) opening = opening.add(x);
    else orders.add(a.orderId);
  }
  return { invoices: orders.size, opening, total };
}

export function receiptNotFound() {
  return new NotFoundException({
    code: 'CUSTOMER_RECEIPT_NOT_FOUND',
    message: 'That receipt isn’t on this business.',
  });
}

export function alreadyVoided(at: Date) {
  return new ConflictException({
    code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED',
    message: 'This receipt is already voided.',
    details: { voidedAt: at.toISOString() },
  });
}

export function voidDrawerClosed() {
  return new ConflictException({
    code: 'CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED',
    message:
      'This cash went into a drawer session that has since closed, so the receipt can’t be voided. Record the cash going back instead.',
  });
}

/** A counter can't give back what it never got: a bug, never clamped. */
function voidInvariant(receiptId: string) {
  return new Error(
    `CUSTOMER_RECEIPT_VOID_INVARIANT: receipt ${receiptId} allocations don't match the counters`,
  );
}
