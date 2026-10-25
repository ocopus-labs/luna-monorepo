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
  | 'gstr1';

export interface FinanceExportAudit {
  businessId: string;
  userId: string;
  kind: FinanceExportKind;
  /** `export` builds a file; `download` serves one already built. */
  action?: 'export' | 'download';
  from?: string | null;
  to?: string | null;
  format: string;
  rows: number;
  provider?: string;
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
      },
      ...(e.ipAddress ? { ipAddress: e.ipAddress } : {}),
      ...(e.userAgent ? { userAgent: e.userAgent } : {}),
    },
  });
}
