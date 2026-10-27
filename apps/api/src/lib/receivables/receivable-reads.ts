import { Prisma } from '@prisma/client';
import { RECEIVED_PAYMENT_STATUSES } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import {
  RECEIVABLE_OPENING_ID,
  RECEIVABLE_OPENING_LABEL,
  type ReceivableInvoice,
} from './receivable-core';

/**
 * RX-31: the rows a customer's receivable is computed from, read with any
 * client (the caller's transaction when it writes, after the customer's row
 * lock). Every statement is scoped by `business_id`; ids and amounts only
 * (no customer contact details are read here).
 */

type RawDb = {
  $queryRaw: <T = unknown>(
    query: Prisma.Sql,
  ) => Prisma.PrismaPromise<T> | Promise<T>;
};

interface InvoiceRow {
  customer_id: string;
  order_id: string;
  label: string;
  due_date: Date | null;
  first_at: Date;
  charged: Prisma.Decimal;
  refunded: Prisma.Decimal;
  allocated: Prisma.Decimal;
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

const customerFilter = (customerIds: readonly string[] | null) =>
  customerIds === null
    ? Prisma.empty
    : Prisma.sql`AND o.customer_id IN (${Prisma.join([...customerIds])})`;

/**
 * Every invoice with an on-account charge, per customer: the charge (Σ the
 * bill's live `on_account` payments), the refunds back onto the account for
 * it and what receipts allocated to it. `customerIds` null = the whole
 * business (the ageing list).
 */
export async function loadReceivableInvoices(
  db: RawDb,
  businessId: string,
  customerIds: readonly string[] | null,
  timeZone: string,
  /** The business currency: a bill in another (before a currency change) is left out. */
  currency: string,
): Promise<Map<string, ReceivableInvoice[]>> {
  if (customerIds !== null && customerIds.length === 0) return new Map();
  const rows = await db.$queryRaw<InvoiceRow[]>(Prisma.sql`
    WITH ch AS (
      SELECT o.customer_id, o.id AS order_id,
             coalesce(o.invoice_number, o.order_number) AS label,
             o.due_date,
             min(coalesce(p.client_captured_at, p.created_at)) AS first_at,
             sum(p.amount) AS charged
        FROM payments p
        JOIN orders o ON o.id = p.order_id AND o.business_id = p.business_id
       WHERE p.business_id = ${businessId}
         AND p.method = 'on_account'
         AND p.deleted_at IS NULL
         AND p.status IN (${Prisma.join([...RECEIVED_PAYMENT_STATUSES])})
         AND o.deleted_at IS NULL
         AND o.currency = ${currency}
         AND o.customer_id IS NOT NULL
         ${customerFilter(customerIds)}
       GROUP BY o.customer_id, o.id, o.invoice_number, o.order_number, o.due_date
    ), rf AS (
      SELECT p.order_id, sum(r.amount) AS refunded
        FROM refunds r
        JOIN payments p ON p.id = r.payment_id AND p.business_id = r.business_id
       WHERE r.business_id = ${businessId}
         AND r.status = 'completed'
         AND p.method = 'on_account'
         AND p.deleted_at IS NULL
         AND p.order_id IN (SELECT order_id FROM ch)
       GROUP BY p.order_id
    ), al AS (
      -- RX-31b: a voided receipt's allocations stay as history only.
      SELECT a.order_id, sum(a.amount) AS allocated
        FROM customer_receipt_allocations a
        JOIN customer_receipts cr
          ON cr.id = a.receipt_id AND cr.business_id = a.business_id
       WHERE a.business_id = ${businessId}
         AND cr.voided_at IS NULL
         AND a.order_id IN (SELECT order_id FROM ch)
       GROUP BY a.order_id
    )
    SELECT ch.customer_id, ch.order_id, ch.label, ch.due_date, ch.first_at,
           ch.charged, coalesce(rf.refunded, 0) AS refunded,
           coalesce(al.allocated, 0) AS allocated
      FROM ch
      LEFT JOIN rf ON rf.order_id = ch.order_id
      LEFT JOIN al ON al.order_id = ch.order_id
     ORDER BY ch.customer_id, ch.order_id`);
  const out = new Map<string, ReceivableInvoice[]>();
  // RX-45: a customer's opening balance from the old system reads as one
  // more "invoice" (due on the go-live date), paid by receipts like any
  // other (`paid` = what receipts allocated to it).
  const openings = await db.$queryRaw<
    Array<{
      customer_id: string;
      amount: Prisma.Decimal;
      paid: Prisma.Decimal;
      as_of: Date;
    }>
  >(Prisma.sql`
    SELECT b.customer_id, b.amount, b.paid, b.as_of
      FROM customer_opening_balances b
     WHERE b.business_id = ${businessId}
       AND b.currency = ${currency}
       ${customerIds === null ? Prisma.empty : Prisma.sql`AND b.customer_id IN (${Prisma.join([...customerIds])})`}`);
  for (const o of openings ?? []) {
    const day = dateKey(o.as_of);
    out.set(o.customer_id, [
      {
        orderId: RECEIVABLE_OPENING_ID,
        kind: 'opening',
        label: RECEIVABLE_OPENING_LABEL,
        docDate: day,
        dueDate: day,
        charged: dec(o.amount),
        refunded: ZERO,
        allocated: dec(o.paid),
      },
    ]);
  }
  for (const r of rows) {
    const docDate = formatDateOnlyInTz(r.first_at, timeZone);
    const list = out.get(r.customer_id) ?? [];
    list.push({
      orderId: r.order_id,
      label: r.label,
      docDate,
      dueDate: r.due_date ? dateKey(r.due_date) : docDate,
      charged: dec(r.charged),
      refunded: dec(r.refunded),
      allocated: dec(r.allocated),
    });
    out.set(r.customer_id, list);
  }
  return out;
}

export interface ReceiptTotals {
  received: Decimal;
  advances: Decimal;
}

/** Σ receipts and Σ what they left unallocated, per customer (voided ones never count, RX-31b). */
export async function loadReceiptTotals(
  db: RawDb,
  businessId: string,
  customerIds: readonly string[] | null,
  currency: string,
): Promise<Map<string, ReceiptTotals>> {
  if (customerIds !== null && customerIds.length === 0) return new Map();
  const rows = await db.$queryRaw<
    Array<{
      customer_id: string;
      received: Prisma.Decimal;
      advances: Prisma.Decimal;
    }>
  >(Prisma.sql`
    SELECT r.customer_id, sum(r.amount) AS received,
           sum(r.amount - r.allocated_amount) AS advances
      FROM customer_receipts r
     WHERE r.business_id = ${businessId}
       AND r.currency = ${currency}
       AND r.voided_at IS NULL
       ${customerIds === null ? Prisma.empty : Prisma.sql`AND r.customer_id IN (${Prisma.join([...customerIds])})`}
     GROUP BY r.customer_id`);
  return new Map(
    rows.map((r) => [
      r.customer_id,
      { received: dec(r.received), advances: dec(r.advances) },
    ]),
  );
}

export const NO_RECEIPTS: ReceiptTotals = { received: ZERO, advances: ZERO };
