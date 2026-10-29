import type { BusinessId } from '@ocopus/domain';
import { PayloadTooLargeException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  FINANCE_EXPORT_MAX_ROWS,
  RECEIVED_PAYMENT_STATUSES,
} from '@ocopus/domain';
import {
  businessFinanceContext,
  parseOptionalFinanceRange,
} from 'src/lib/common';
import { paymentTip } from 'src/lib/payments';
import { toMinorUnits } from '../payment-summary';
import type { RefundFigures } from '../refunds';
import { paymentFilterWhere, rangeWindow, withStatus } from './payment-filters';
import type {
  PaymentExportQuery,
  PaymentExportRow,
  PaymentQueryDeps,
} from './queries.types';

const PAGE = 1000;

/** The CSV's columns, as read from the payments table. */
interface ExportedPayment {
  id: string;
  paymentNumber: string;
  orderNumber: string;
  createdAt: Date;
  customerInfo: unknown;
  method: string;
  status: string;
  currency: string;
  amount: unknown;
  tipAmount: unknown;
  receipt: unknown;
  order: { orderType: string | null } | null;
}

/** 413 `EXPORT_TOO_LARGE` above what one file holds. */
async function assertExportFits(
  deps: PaymentQueryDeps,
  where: Prisma.PaymentWhereInput,
): Promise<void> {
  const rowCount = await deps.prisma.payment.count({ where });
  if (rowCount > FINANCE_EXPORT_MAX_ROWS) {
    throw new PayloadTooLargeException({
      code: 'EXPORT_TOO_LARGE',
      message: `This export has ${rowCount} payments, more than the ${FINANCE_EXPORT_MAX_ROWS} one file can hold. Narrow the range.`,
      details: { limit: FINANCE_EXPORT_MAX_ROWS, rows: rowCount },
    });
  }
}

/** One page of the export, newest first, after the cursor row. */
function readExportPage(
  deps: PaymentQueryDeps,
  where: Prisma.PaymentWhereInput,
  cursor: string | undefined,
): Promise<ExportedPayment[]> {
  return deps.prisma.payment.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE,
    ...(cursor && { skip: 1, cursor: { id: cursor } }),
    select: {
      id: true,
      paymentNumber: true,
      orderNumber: true,
      createdAt: true,
      customerInfo: true,
      method: true,
      status: true,
      currency: true,
      amount: true,
      tipAmount: true,
      receipt: true,
      order: { select: { orderType: true } },
    },
  });
}

/**
 * One CSV row. A failed attempt, a pending or cancelled self-report took
 * no money: its Net is 0 so a summed Net column is what was actually held.
 */
function toExportRow(
  p: ExportedPayment,
  figures: RefundFigures | undefined,
  currency: string,
): PaymentExportRow {
  const received = (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(
    p.status,
  );
  const amountMinor = toMinorUnits(p.amount);
  const refundedMinor = Math.round((figures?.refundedAmount ?? 0) * 100);
  const info = (p.customerInfo ?? {}) as { name?: unknown };
  return {
    paymentNumber: p.paymentNumber,
    orderNumber: p.orderNumber,
    orderType: p.order?.orderType ?? null,
    createdAt: p.createdAt,
    customerName: typeof info.name === 'string' ? info.name : '',
    method: p.method,
    status: p.status,
    currency: p.currency || currency,
    amount: amountMinor / 100,
    // QA P0-5: tips in their own column, outside Amount and Net.
    tipAmount: received ? paymentTip(p) : 0,
    refundedAmount: refundedMinor / 100,
    netAmount: received ? (amountMinor - refundedMinor) / 100 : 0,
  };
}

/** Every page's rows, each page's refunds read with it. */
async function collectExportRows(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  where: Prisma.PaymentWhereInput,
  currency: string,
): Promise<PaymentExportRow[]> {
  const rows: PaymentExportRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await readExportPage(deps, where, cursor);
    // Refunded = completed refunds, whatever the row's status now is.
    const figures = await deps.refundFigures(
      businessId,
      page.map((p) => ({ id: p.id, amount: p.amount, status: 'completed' })),
    );
    for (const p of page) {
      rows.push(toExportRow(p, figures.get(p.id), currency));
    }
    if (page.length < PAGE) break;
    cursor = page[page.length - 1].id;
  }
  return rows;
}

/**
 * Every payment matching an export's filters, read in pages (BE-FIN-16), up
 * to `FINANCE_EXPORT_MAX_ROWS`; above that 413 `EXPORT_TOO_LARGE` instead
 * of a silently cut file. Rows carry what the CSV needs and nothing more.
 */
export async function exportPayments(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  options: PaymentExportQuery,
) {
  const { timeZone, currency } = await businessFinanceContext(
    deps.prisma,
    businessId,
  );
  const range = parseOptionalFinanceRange(options.from, options.to, timeZone);
  const base = paymentFilterWhere({
    businessId,
    createdAt: rangeWindow(range),
    method: options.method,
  });
  const where = withStatus(base, options.status);
  await assertExportFits(deps, where);
  const rows = await collectExportRows(deps, businessId, where, currency);
  return { rows, timeZone, range };
}
