import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import { TaxService } from './tax.service';
import { loadCreditNotes, type CreditNoteSummary } from './utils/credit-notes';
import {
  buildGstReturn,
  type GstFigures,
  type GstReturn,
} from './utils/gst-return';
import {
  loadBuyers,
  loadReturnInvoices,
  type ReturnInvoice,
} from './utils/return-data';
import { orderTax, orderTaxableValue, money, dec } from './utils/tax-value';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import type { TaxSettings, TaxRegime } from './interfaces';

// ==================== EXPORT RESULT TYPES ====================

export interface TaxReportSummary {
  regime: string;
  regimeName: string;
  /** Inclusive `YYYY-MM-DD` dates in `timeZone` (BE-FIN-05, -31). */
  period: { from: string; to: string; timeZone: string };
  currency: string;
  businessInfo: {
    registrationNumber: string;
    legalName: string;
    regionCode: string;
    regionName: string;
  };
  totalInvoices: number;
  /** After discount, service charge included (BE-FIN-06). */
  totalTaxableValue: number;
  totalTaxCollected: number;
  totalGrossValue: number;
  componentTotals: Record<string, number>;
  rateSummary: Array<{
    rate: number;
    taxableValue: number;
    taxAmount: number;
    invoiceCount: number;
  }>;
  /** Completed refunds in the period, reported as credit notes. */
  creditNotes: CreditNoteSummary;
  /** Invoices minus credit notes. */
  net: GstFigures;
  /** Tax on invoices minus tax on credit notes (may be negative). */
  netTaxLiability: number;
  /** 'adjustment carried forward' when netTaxLiability is negative. */
  netTaxLiabilityLabel: 'payable' | 'adjustment carried forward';
}

interface GstrB2BEntry {
  customerTaxId: string;
  customerName: string;
  invoices: Array<{
    invoiceNumber: string;
    invoiceDate: string;
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    total: number;
  }>;
}

export interface GstReport extends TaxReportSummary {
  supplies: GstReturn['supplies'];
  b2b: GstrB2BEntry[];
  b2cLarge: Array<{
    invoiceNumber: string;
    invoiceDate: string;
    placeOfSupply: string;
    taxableValue: number;
    igst: number;
    total: number;
  }>;
  b2cSmall: {
    invoiceCount: number;
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
  };
  hsnSummary: GstReturn['hsnSummary'];
  /** AG-04: GSTR-1 Table 14(b) (app orders, tax paid by the operator). */
  table14b: GstReturn['ecoSupplies'];
}

export interface VatReport extends TaxReportSummary {
  domesticSales: Array<{
    invoiceNumber: string;
    invoiceDate: string;
    customerName: string;
    taxableValue: number;
    vatAmount: number;
    total: number;
  }>;
}

export interface SalesTaxReport extends TaxReportSummary {
  stateBreakdown: Array<{
    state: string;
    taxableValue: number;
    taxAmount: number;
    invoiceCount: number;
  }>;
}

type TaxExportResult =
  GstReport | VatReport | SalesTaxReport | TaxReportSummary;

export interface TaxExportActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * The tax-return export (finance-brief §5.5, BE-FIN-05/-06/-20/-21/-30/-31).
 * GST serialises the same `GstReturn` the GST summary shows, so the JSON and
 * CSV totals, credit notes and net liability equal `gst-summary` exactly.
 * Other regimes fold the same invoices and credit notes with the same
 * builder. Dates are business-timezone date keys; the filename is built from
 * the parsed range, never from raw input.
 */
@Injectable()
export class TaxExportService {
  private readonly logger = new Logger(TaxExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
  ) {}

  async exportTaxReport(
    businessId: string,
    from: string | undefined,
    to: string | undefined,
    format: 'json' | 'csv' = 'json',
    actor?: TaxExportActor,
  ): Promise<{ data: TaxExportResult; csv?: string; filename: string }> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = parseFinanceRange(from, to, timeZone);
    const settings = await this.taxService.getSettings(businessId);
    if (!settings.enabled) {
      throw new ConflictException({
        code: 'TAX_NOT_ENABLED',
        message:
          'Tax is turned off for this business, so there is no tax return to export.',
      });
    }

    let report: TaxExportResult;
    if (settings.regime === 'gst_india') {
      const ret = await this.taxService.loadGstReturn(
        businessId,
        range,
        settings,
        currency,
      );
      report = this.buildGstReport(ret, settings, range, currency);
    } else {
      const invoices = await loadReturnInvoices(
        this.prisma,
        businessId,
        range,
        currency,
      );
      const buyers = await loadBuyers(
        this.prisma,
        businessId,
        invoices.map((o) => o.customerId),
      );
      const creditNotes = await loadCreditNotes(this.prisma, businessId, {
        start: range.start,
        end: range.end,
        timeZone: range.timeZone,
        currency,
      });
      const ret = buildGstReturn({
        invoices,
        creditNotes,
        buyers,
        timeZone: range.timeZone,
        placeOfSupply: settings.regionCode || '',
      });
      const summary = this.buildSummary(ret, settings, range, currency);
      switch (settings.regime) {
        case 'vat_eu':
        case 'vat_uk':
          report = {
            ...summary,
            domesticSales: this.domesticSales(invoices, buyers, timeZone),
          };
          break;
        case 'sales_tax_us':
          report = {
            ...summary,
            stateBreakdown: [
              {
                state: settings.regionCode || 'Unknown',
                taxableValue: ret.invoices.taxableValue,
                taxAmount: ret.invoices.totalTax,
                invoiceCount: ret.invoices.invoiceCount,
              },
            ],
          };
          break;
        default:
          report = summary;
      }
    }

    const filename = `tax-return-${range.from}-to-${range.to}.csv`;
    const csv =
      format === 'csv' ? this.convertToCsv(report, settings.regime) : undefined;

    if (actor) {
      await recordExportAudit(this.prisma, {
        restaurantId: businessId,
        userId: actor.userId,
        kind: 'tax_return',
        from: range.from,
        to: range.to,
        format,
        rows: report.totalInvoices + report.creditNotes.count,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    }

    return { data: report, ...(csv !== undefined && { csv }), filename };
  }

  // ==================== GST INDIA ====================

  private buildGstReport(
    ret: GstReturn,
    settings: TaxSettings,
    range: FinanceRange,
    currency: string,
  ): GstReport {
    const b2b = new Map<string, GstrB2BEntry>();
    for (const inv of ret.b2bInvoices) {
      let entry = b2b.get(inv.buyerGstin);
      if (!entry) {
        entry = {
          customerTaxId: inv.buyerGstin,
          customerName: inv.buyerName,
          invoices: [],
        };
        b2b.set(inv.buyerGstin, entry);
      }
      entry.invoices.push({
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate,
        taxableValue: inv.taxableValue,
        cgst: inv.cgst,
        sgst: inv.sgst,
        igst: inv.igst,
        totalTax: inv.totalTax,
        total: inv.invoiceValue,
      });
    }
    const small = ret.supplies.b2cSmall;
    return {
      ...this.buildSummary(ret, settings, range, currency),
      supplies: ret.supplies,
      b2b: [...b2b.values()],
      b2cLarge: ret.b2cLargeInvoices.map((i) => ({
        invoiceNumber: i.invoiceNumber,
        invoiceDate: i.invoiceDate,
        placeOfSupply: i.placeOfSupply,
        taxableValue: i.taxableValue,
        igst: i.igst,
        total: i.invoiceValue,
      })),
      b2cSmall: {
        invoiceCount: small.invoiceCount,
        taxableValue: small.taxableValue,
        cgst: small.cgst,
        sgst: small.sgst,
        igst: small.igst,
        totalTax: small.totalTax,
      },
      hsnSummary: ret.hsnSummary,
      table14b: ret.ecoSupplies,
    };
  }

  // ==================== VAT ====================

  private domesticSales(
    invoices: readonly ReturnInvoice[],
    buyers: ReadonlyMap<string, { name: string }>,
    timeZone: string,
  ): VatReport['domesticSales'] {
    return invoices.map((o) => {
      const buyer = o.customerId ? buyers.get(o.customerId) : undefined;
      const tax = orderTax(o.pricing);
      return {
        invoiceNumber: o.invoiceNumber || o.orderNumber,
        invoiceDate: formatDateOnlyInTz(o.invoicedAt, timeZone),
        customerName: buyer?.name || o.customerName || 'Walk-in',
        taxableValue: money(orderTaxableValue(o.pricing)),
        vatAmount: money(tax.components.VAT ?? tax.total),
        total: money(dec((o.pricing as { total?: unknown } | null)?.total)),
      };
    });
  }

  // ==================== COMMON ====================

  private buildSummary(
    ret: GstReturn,
    settings: TaxSettings,
    range: FinanceRange,
    currency: string,
  ): TaxReportSummary {
    const regimeConfig = this.taxService.getRegimeConfig(settings.regime);
    return {
      regime: settings.regime,
      regimeName: regimeConfig.name,
      period: { from: range.from, to: range.to, timeZone: range.timeZone },
      currency,
      businessInfo: {
        registrationNumber: settings.registrationNumber,
        legalName: settings.legalName,
        regionCode: settings.regionCode,
        regionName: settings.regionName,
      },
      totalInvoices: ret.invoices.invoiceCount,
      totalTaxableValue: ret.invoices.taxableValue,
      totalTaxCollected: ret.invoices.totalTax,
      totalGrossValue: ret.invoices.invoiceValue,
      componentTotals: ret.componentTotals,
      rateSummary: ret.rateSummary.map((r) => ({
        rate: r.rate,
        taxableValue: r.taxableValue,
        taxAmount: r.totalTax,
        invoiceCount: r.invoiceCount,
      })),
      creditNotes: ret.creditNotes,
      net: ret.net,
      netTaxLiability: ret.netTaxLiability,
      netTaxLiabilityLabel: ret.netTaxLiabilityLabel,
    };
  }

  // ==================== CSV CONVERSION ====================

  private convertToCsv(report: TaxExportResult, regime: TaxRegime): string {
    const e = (v: string | null | undefined) => this.csvEscape(v);
    const lines: string[] = [];

    lines.push(`Tax Report - ${e(report.regimeName)}`);
    lines.push(`Period,${report.period.from},${report.period.to}`);
    lines.push(`Time zone,${e(report.period.timeZone)}`);
    lines.push(`Currency,${e(report.currency)}`);
    lines.push(`Registration,${e(report.businessInfo.registrationNumber)}`);
    lines.push(`Legal Name,${e(report.businessInfo.legalName)}`);
    lines.push(`Total Invoices,${report.totalInvoices}`);
    lines.push(`Total Taxable Value,${report.totalTaxableValue}`);
    lines.push(`Total Tax Collected,${report.totalTaxCollected}`);
    lines.push(`Total Gross Value,${report.totalGrossValue}`);
    lines.push(`Credit Notes,${report.creditNotes.count}`);
    lines.push(`Credit Notes Taxable Value,${report.creditNotes.taxableValue}`);
    lines.push(`Credit Notes Tax,${report.creditNotes.totalTax}`);
    lines.push(`Net Taxable Value,${report.net.taxableValue}`);
    lines.push(
      `Net Tax Liability,${report.netTaxLiability},${report.netTaxLiabilityLabel}`,
    );
    lines.push('');

    if (report.creditNotes.count > 0) {
      const componentNames = Object.keys(report.creditNotes.componentTotals);
      lines.push('Credit Notes (refunds)');
      lines.push(
        [
          'Credit Note Number',
          'Credit Note Date',
          'Original Invoice',
          'Refund ID',
          'Credit Note Value',
          'Taxable Value',
          'Tax',
          ...componentNames.map((c) => e(c)),
        ].join(','),
      );
      for (const n of report.creditNotes.notes) {
        lines.push(
          [
            e(n.creditNoteNumber),
            n.refundDate,
            e(n.invoiceNumber),
            e(n.refundId),
            n.value,
            n.taxableValue,
            n.totalTax,
            ...componentNames.map((c) => n.components[c] ?? 0),
          ].join(','),
        );
      }
      lines.push('');
    }

    lines.push('Tax Component Totals');
    lines.push('Component,Amount');
    for (const [name, amount] of Object.entries(report.componentTotals)) {
      lines.push(`${e(name)},${amount}`);
    }
    lines.push('');

    lines.push('Rate Summary');
    lines.push('Rate (%),Taxable Value,Tax Amount,Invoice Count');
    for (const rs of report.rateSummary) {
      lines.push(
        `${rs.rate},${rs.taxableValue},${rs.taxAmount},${rs.invoiceCount}`,
      );
    }
    lines.push('');

    if (regime === 'gst_india' && 'b2b' in report) {
      const gst = report;

      lines.push('B2B Invoices');
      lines.push(
        'Customer GSTIN,Customer Name,Invoice Number,Invoice Date,Taxable Value,CGST,SGST,IGST,Total Tax,Invoice Value',
      );
      for (const entry of gst.b2b) {
        for (const inv of entry.invoices) {
          lines.push(
            [
              e(entry.customerTaxId),
              e(entry.customerName),
              e(inv.invoiceNumber),
              inv.invoiceDate,
              inv.taxableValue,
              inv.cgst,
              inv.sgst,
              inv.igst,
              inv.totalTax,
              inv.total,
            ].join(','),
          );
        }
      }
      lines.push('');

      if (gst.b2cLarge.length > 0) {
        lines.push('B2C Large (inter-state, above the B2CL limit)');
        lines.push(
          'Invoice Number,Invoice Date,Place of Supply,Taxable Value,IGST,Invoice Value',
        );
        for (const inv of gst.b2cLarge) {
          lines.push(
            [
              e(inv.invoiceNumber),
              inv.invoiceDate,
              e(inv.placeOfSupply),
              inv.taxableValue,
              inv.igst,
              inv.total,
            ].join(','),
          );
        }
        lines.push('');
      }

      lines.push('B2C Small (aggregate)');
      lines.push('Invoices,Taxable Value,CGST,SGST,IGST,Total Tax');
      lines.push(
        [
          gst.b2cSmall.invoiceCount,
          gst.b2cSmall.taxableValue,
          gst.b2cSmall.cgst,
          gst.b2cSmall.sgst,
          gst.b2cSmall.igst,
          gst.b2cSmall.totalTax,
        ].join(','),
      );
      lines.push('');

      if (gst.table14b.rows.length > 0) {
        // AG-04, CA to confirm: s.9(5) supplies, value only (no tax columns).
        lines.push(
          'Table 14(b) - Supplies through e-commerce operators liable to pay tax u/s 9(5)',
        );
        lines.push(
          'Operator,Operator GSTIN,Orders,Value of Supplies,Returns,Net Value',
        );
        for (const r of gst.table14b.rows) {
          lines.push(
            [
              e(r.operator),
              e(r.operatorGstin ?? 'GSTIN missing (Settings > Online apps)'),
              r.orderCount,
              r.supplyValue,
              r.returnsValue,
              r.netValue,
            ].join(','),
          );
        }
        lines.push('');
      }

      if (gst.hsnSummary.length > 0) {
        lines.push('HSN Summary');
        lines.push(
          'HSN Code,Description,Quantity,Taxable Value,Rate (%),CGST,SGST,IGST,Total Tax',
        );
        for (const h of gst.hsnSummary) {
          lines.push(
            [
              e(h.hsnCode),
              e(h.description),
              h.quantity,
              h.taxableValue,
              h.rate,
              h.cgst,
              h.sgst,
              h.igst,
              h.totalTax,
            ].join(','),
          );
        }
      }
    } else if (
      (regime === 'vat_eu' || regime === 'vat_uk') &&
      'domesticSales' in report
    ) {
      lines.push('Domestic Sales');
      lines.push(
        'Invoice Number,Invoice Date,Customer Name,Taxable Value,VAT Amount,Total',
      );
      for (const sale of report.domesticSales) {
        lines.push(
          [
            e(sale.invoiceNumber),
            sale.invoiceDate,
            e(sale.customerName),
            sale.taxableValue,
            sale.vatAmount,
            sale.total,
          ].join(','),
        );
      }
    } else if (regime === 'sales_tax_us' && 'stateBreakdown' in report) {
      lines.push('State Breakdown');
      lines.push('State,Taxable Value,Tax Amount,Invoice Count');
      for (const entry of report.stateBreakdown) {
        lines.push(
          `${e(entry.state)},${entry.taxableValue},${entry.taxAmount},${entry.invoiceCount}`,
        );
      }
    }

    return lines.join('\n');
  }

  /**
   * One CSV cell. Quotes commas, quotes and newlines, and defuses a leading
   * `=`, `+`, `-`, `@`, tab or CR so a spreadsheet never runs a customer name
   * as a formula (the export is opened in Excel by accountants).
   */
  private csvEscape(value: string | null | undefined): string {
    let v = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
    if (/[",\n\r]/.test(v)) {
      return `"${v.replace(/"/g, '""')}"`;
    }
    return v;
  }
}
