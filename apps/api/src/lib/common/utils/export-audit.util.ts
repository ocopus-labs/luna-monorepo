import type { Prisma } from '@prisma/client';

/**
 * One audit row per finance export (BE-FIN-30): who exported what, for which
 * range, in which format and how many rows. Never the content: an export can
 * carry customer names and GSTINs, and the audit log is not where those go.
 */
export type FinanceExportKind =
  | 'payments'
  | 'expenses'
  | 'tax_return'
  | 'accounting'
  /** Sales register (orders/export, BE-ANA-16). */
  | 'sales'
  /** The reports hub as CSV (analytics/report/export). */
  | 'sales_report'
  /** A report-builder result as CSV. */
  | 'report_builder'
  /** RX-26: the GSTR-1 offline-tool JSON for one GSTIN and month. */
  | 'gstr1'
  /** RX-27: the GSTR-3B reference JSON for one GSTIN and month. */
  | 'gstr3b'
  /** RX-27: the month's purchase / ITC register CSV for one GSTIN. */
  | 'itc_register'
  /** RX-50: a GSTR-2B statement imported (`action: 'import'`). */
  | 'gstr2b'
  /** RX-50: the GSTR-2B reconciliation as CSV. */
  | 'gstr2b_reconciliation'
  /** RX-30: the books reports as CSV (day book, a ledger statement, TB, P&L). */
  | 'ledger_day_book'
  | 'ledger_statement'
  | 'ledger_trial_balance'
  | 'ledger_profit_and_loss'
  /** RX-45: the balance sheet as CSV. */
  | 'ledger_balance_sheet'
  /** RX-44: HQ's consolidated P&L as CSV (one row per outlet in it). */
  | 'hq_profit_and_loss'
  /** RX-46: a retail report (size curve, sell-through, ageing, ABC, valuation, GMROI) as CSV. */
  | 'retail_report'
  /** RX-45: HQ's consolidated balance sheet as CSV (one row per outlet in it). */
  | 'hq_balance_sheet';

export interface FinanceExportAudit {
  businessId: string;
  userId: string;
  kind: FinanceExportKind;
  /**
   * `export` builds a file; `download` serves one already built; `import`
   * reads one in (RX-50, a GSTR-2B statement).
   */
  action?: 'export' | 'download' | 'import';
  from?: string | null;
  to?: string | null;
  format: string;
  rows: number;
  provider?: string;
  /** Which slice was exported (currency, document type, account code); never rows. */
  filters?: Record<string, string>;
  exportId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export async function recordExportAudit(
  db: { auditLog: Pick<Prisma.TransactionClient['auditLog'], 'create'> },
  e: FinanceExportAudit,
): Promise<void> {
  await db.auditLog.create({
    data: {
      businessId: e.businessId,
      userId: e.userId,
      action: `finance.${e.kind}.${e.action ?? 'export'}`,
      resource: 'finance_export',
      resourceId: e.exportId ?? null,
      details: {
        kind: e.kind,
        from: e.from ?? null,
        to: e.to ?? null,
        format: e.format,
        rows: e.rows,
        ...(e.provider ? { provider: e.provider } : {}),
        ...(e.filters ? { filters: e.filters } : {}),
      },
      ...(e.ipAddress ? { ipAddress: e.ipAddress } : {}),
      ...(e.userAgent ? { userAgent: e.userAgent } : {}),
    },
  });
}
