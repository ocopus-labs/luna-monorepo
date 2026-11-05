import { receivableSummary, type ReceivableSummary } from './receivable-core';
import {
  loadReceiptTotals,
  loadReceivableInvoices,
  NO_RECEIPTS,
} from './receivable-reads';

type RawDb = Parameters<typeof loadReceivableInvoices>[0];

/**
 * Every customer's receivable summary (balance, open, overdue, ageing),
 * computed exactly as Finance › Receivables shows it: the same reads and the
 * same arithmetic, so a reminder and its statement link never quote another
 * figure. `customerIds` null = everyone with an on-account bill or a
 * receipt; listed ids with nothing on account get an all-zero summary.
 */
export interface ReceivableSummaryQuery {
  businessId: string;
  customerIds: readonly string[] | null;
  timeZone: string;
  currency: string;
  /** The business day the summaries are read on (YYYY-MM-DD). */
  today: string;
}

export async function loadReceivableSummaries(
  db: RawDb,
  q: ReceivableSummaryQuery,
): Promise<Map<string, ReceivableSummary>> {
  const { businessId, customerIds, timeZone, currency, today } = q;
  const [invoices, receipts] = await Promise.all([
    loadReceivableInvoices(db, businessId, customerIds, timeZone, currency),
    loadReceiptTotals(db, businessId, customerIds, currency),
  ]);
  const ids = customerIds ?? [
    ...new Set([...invoices.keys(), ...receipts.keys()]),
  ];
  return new Map(
    ids.map((id) => [
      id,
      receivableSummary({
        invoices: invoices.get(id) ?? [],
        ...(receipts.get(id) ?? NO_RECEIPTS),
        today,
      }),
    ]),
  );
}
