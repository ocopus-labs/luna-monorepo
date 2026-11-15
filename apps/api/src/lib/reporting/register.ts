import { Prisma } from '@prisma/client';
import { ERASED_CUSTOMER_NAME } from 'src/lib/crypto/customer-pii';
import { decryptJsonField } from 'src/lib/crypto/field-encryption';
import type { ReportingClient } from './sales';
import { money } from './sales';
import {
  CREDIT_NOTE_TAX_SQL,
  CREDIT_NOTE_VALUE_SQL,
  INVOICE_TIME_SQL,
  ORDER_DISCOUNT_SQL,
  ORDER_SERVICE_CHARGE_SQL,
  ORDER_TAX_SQL,
  ORDER_TOTAL_SQL,
  creditNoteWindowSql,
  invoiceWindowSql,
  type InstantWindow,
} from './sql';

/**
 * The sales register (BE-ANA-16): the period's invoices and credit notes
 * as rows, on exactly the `salesFigures` definition, so Σ Net over an
 * export equals that period's Net sales (per currency) and Σ Tax its net
 * tax. Every currency is listed (each row carries its own); the business
 * currency is not assumed.
 *
 * Billed by / Salesperson (CQ-21 V-16): the bill's two people, by name, so a
 * retail shop can tell who rang the bill from who sold it. Per bill only;
 * a salesperson per line is PD-21. A credit note carries its bill's.
 *
 * Customer: the order's name snapshot only, never a phone, address or GSTIN
 * (an erased customer's snapshot already reads "Erased customer"; a bill
 * with no customer is "Walk-in").
 */

export interface SalesRegisterRow {
  document: 'Invoice' | 'Credit note';
  invoiceNumber: string | null;
  /** A credit note's own number (`INV2627/C000012`); null on invoices and older refunds. */
  creditNoteNumber: string | null;
  at: Date;
  orderNumber: string;
  source: string;
  orderType: string | null;
  status: string;
  gross: number | null;
  discount: number | null;
  serviceCharge: number | null;
  tax: number;
  refunded: number;
  net: number;
  currency: string;
  customer: string;
  /** CQ-21 (V-16): who took the bill (`staff_id`), '' when nobody. */
  billedBy: string;
  /** CQ-21 (V-16): the bill's salesperson (`sales_staff_id`), '' when none. */
  salesperson: string;
}

function registerSql(
  businessId: string,
  w: InstantWindow,
  limit: number,
): Prisma.Sql {
  return Prisma.sql`
    SELECT r.*, bu.name AS billed_by, su.name AS salesperson FROM (
      SELECT 'Invoice' AS document, o.invoice_number,
             NULL::text AS credit_note_number, ${INVOICE_TIME_SQL} AS at,
             o.order_number, COALESCE(o.order_source, 'pos') AS source,
             o.order_type, o.status,
             ${ORDER_TOTAL_SQL}::text AS gross,
             ${ORDER_DISCOUNT_SQL}::text AS discount,
             ${ORDER_SERVICE_CHARGE_SQL}::text AS service_charge,
             ${ORDER_TAX_SQL}::text AS tax,
             '0' AS refunded,
             ${ORDER_TOTAL_SQL}::text AS net,
             o.currency, o.customer_info AS customer, o.id AS row_id,
             o.staff_id, o.sales_staff_id
      FROM orders o
      WHERE ${invoiceWindowSql(businessId, w)}
      UNION ALL
      SELECT 'Credit note', o.invoice_number, rf.credit_note_number,
             rf.refunded_at,
             o.order_number, COALESCE(o.order_source, 'pos'),
             o.order_type, o.status,
             NULL, NULL, NULL,
             (-${CREDIT_NOTE_TAX_SQL})::text,
             ${CREDIT_NOTE_VALUE_SQL}::text,
             (-${CREDIT_NOTE_VALUE_SQL})::text,
             o.currency, o.customer_info, rf.id,
             o.staff_id, o.sales_staff_id
      FROM refunds rf
      JOIN payments p ON p.id = rf.payment_id
      JOIN orders o ON o.id = p.order_id
      WHERE ${creditNoteWindowSql(businessId, w)}
        AND ${CREDIT_NOTE_VALUE_SQL} > 0
    ) r
    LEFT JOIN users bu ON bu.id = r.staff_id
    LEFT JOIN users su ON su.id = r.sales_staff_id
    ORDER BY r.at ASC, r.row_id ASC
    LIMIT ${limit}`;
}

/** Rows the register would hold (for the 413 check before any row is read). */
export async function salesRegisterCount(
  prisma: ReportingClient,
  businessId: string,
  w: InstantWindow,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
    SELECT ((SELECT COUNT(*) FROM orders o WHERE ${invoiceWindowSql(businessId, w)})
          + (SELECT COUNT(*) FROM refunds rf
               JOIN payments p ON p.id = rf.payment_id
               JOIN orders o ON o.id = p.order_id
             WHERE ${creditNoteWindowSql(businessId, w)}
               AND ${CREDIT_NOTE_VALUE_SQL} > 0))::int AS n`);
  return Number(rows[0]?.n ?? 0);
}

/**
 * A customer label for the register: the snapshot's name only, never any
 * other field. The snapshot is read whole and through `decryptJsonField`,
 * so it keeps working when `customer_info` is stored encrypted (a JSON
 * string), and a snapshot that can't be read never prints ciphertext. An
 * erased customer (Customers A) reads "Erased customer"; no name, "Walk-in".
 */
export function registerCustomer(info: unknown): string {
  let snapshot: unknown;
  try {
    snapshot = decryptJsonField(info);
  } catch {
    return 'Name unavailable';
  }
  // Still a string after decrypting: ciphertext without its key, or junk.
  if (typeof snapshot === 'string' && snapshot.trim())
    return 'Name unavailable';
  const raw =
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      ? (snapshot as { name?: unknown }).name
      : undefined;
  const n = typeof raw === 'string' ? raw.trim() : '';
  if (!n) return 'Walk-in';
  if (n.toLowerCase() === ERASED_CUSTOMER_NAME.toLowerCase()) {
    return ERASED_CUSTOMER_NAME;
  }
  return n;
}

export async function salesRegister(
  prisma: ReportingClient,
  businessId: string,
  w: InstantWindow,
  limit: number,
): Promise<SalesRegisterRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      document: 'Invoice' | 'Credit note';
      invoice_number: string | null;
      credit_note_number: string | null;
      at: Date;
      order_number: string;
      source: string;
      order_type: string | null;
      status: string;
      gross: string | null;
      discount: string | null;
      service_charge: string | null;
      tax: string;
      refunded: string;
      net: string;
      currency: string;
      customer: unknown;
      billed_by: string | null;
      salesperson: string | null;
    }>
  >(registerSql(businessId, w, limit));
  return rows.map((r) => ({
    document: r.document,
    invoiceNumber: r.invoice_number,
    creditNoteNumber: r.credit_note_number ?? null,
    at: r.at instanceof Date ? r.at : new Date(r.at),
    orderNumber: r.order_number,
    source: r.source,
    orderType: r.order_type,
    status: r.status,
    gross: r.gross === null ? null : money(r.gross),
    discount: r.discount === null ? null : money(r.discount),
    serviceCharge: r.service_charge === null ? null : money(r.service_charge),
    tax: money(r.tax),
    refunded: money(r.refunded),
    net: money(r.net),
    currency: r.currency,
    customer: registerCustomer(r.customer),
    billedBy: r.billed_by?.trim() ?? '',
    salesperson: r.salesperson?.trim() ?? '',
  }));
}
