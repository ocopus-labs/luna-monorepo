import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { TAX_EXPORT_FORMATS, type TaxExportFormat } from '@ocopus/domain';

/**
 * GST summary and tax-return export (finance-brief §5.4–5.5, BE-FIN-05,
 * -21, -22, -31). Dates are calendar dates (`YYYY-MM-DD`) in the business
 * timezone, both inclusive; the server resolves them with
 * `parseFinanceRange` (≤ 366 days, else 400 `FINANCE_RANGE_INVALID`).
 */

// The regex is written inline in each @Matches (not a shared constant) so the
// OpenAPI plugin documents it as the param's `pattern`.

export class GstSummaryQueryDto {
  /** First day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to: string;
}

export class TaxExportQueryDto {
  /** First day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to: string;

  /** `json` (preview) or `csv` (download). Default `json`. */
  @IsOptional()
  @IsIn(TAX_EXPORT_FORMATS)
  format?: TaxExportFormat;
}

export class GstPeriodDto {
  /** Legacy name of `from`. */
  startDate: string;
  /** Legacy name of `to`. */
  endDate: string;
  from: string;
  to: string;
  timeZone: string;
}

/** Taxable value and tax, split by component. */
export class GstFiguresDto {
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** Components other than CGST/SGST/IGST (cess), summed. */
  otherTax: number;
  totalTax: number;
}

export class GstSupplyBucketDto extends GstFiguresDto {
  invoiceCount: number;
  invoiceValue: number;
}

export class GstSuppliesDto {
  /** Invoices to buyers with a GSTIN (GSTR-1 B2B). */
  b2b: GstSupplyBucketDto;
  /** Inter-state invoices to unregistered buyers above the B2CL limit. */
  b2cLarge: GstSupplyBucketDto;
  /** Everything else to unregistered buyers, in aggregate. */
  b2cSmall: GstSupplyBucketDto;
}

export class GstRateSlabDto extends GstFiguresDto {
  rate: number;
  /** Invoices with at least one line at this rate. */
  invoiceCount: number;
  /** Legacy name of `invoiceCount`. */
  orderCount: number;
}

export class GstHsnRowDto extends GstFiguresDto {
  hsnCode: string;
  description: string;
  rate: number;
  /** Sum of line quantities. */
  quantity: number;
}

export class GstCreditNoteRowDto {
  refundId: string;
  refundedAt: string;
  /** `YYYY-MM-DD`, business timezone. */
  refundDate: string;
  orderId: string;
  /** The invoice the credit note is against. */
  invoiceNumber: string;
  /** The credit note's own number (`INV2627/C000012`); null on older refunds. */
  creditNoteNumber: string | null;
  /** AG-04: set on a refund of an app order. */
  channel?: string;
  /** Credit-note value, tax inclusive. */
  value: number;
  taxableValue: number;
  totalTax: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  components: Record<string, number>;
}

export class GstCreditNotesDto {
  count: number;
  value: number;
  taxableValue: number;
  totalTax: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  componentTotals: Record<string, number>;
  notes: GstCreditNoteRowDto[];
}

/** One GSTR-1 Table 14(b) row: an operator liable under s.9(5) (AG-04). */
export class GstEcoSupplyRowDto {
  channel: string;
  operator: string;
  /** Settings › Online apps; null until filled in. */
  operatorGstin: string | null;
  orderCount: number;
  supplyValue: number;
  returnsValue: number;
  /** What Table 14(b) reports. */
  netValue: number;
}

export class GstEcoSuppliesDto {
  rows: GstEcoSupplyRowDto[];
  orderCount: number;
  netValue: number;
  missingOperatorGstin: boolean;
}

export class GstSummaryDto {
  period: GstPeriodDto;
  currency: string;
  asOf: string;
  /** Invoices: settled orders dated by when they were fully paid (D10). */
  orderCount: number;
  invoiceValue: number;
  /** After discount, service charge included (BE-FIN-06). */
  totalTaxableValue: number;
  cgstCollected: number;
  sgstCollected: number;
  igstCollected: number;
  otherTaxCollected: number;
  totalTaxCollected: number;
  rateSummary: GstRateSlabDto[];
  hsnSummary: GstHsnRowDto[];
  supplies: GstSuppliesDto;
  creditNotes: GstCreditNotesDto;
  /**
   * AG-04: GSTR-1 Table 14(b), app orders whose GST the operator pays
   * (s.9(5)); not in any bucket above. CA to confirm.
   */
  ecoSupplies: GstEcoSuppliesDto;
  /** Invoices minus credit notes. */
  net: GstFiguresDto;
  /** Tax on invoices minus tax on credit notes; negative is carried forward. */
  netTaxLiability: number;
  @ApiProperty({ enum: ['payable', 'adjustment carried forward'] })
  netTaxLiabilityLabel: 'payable' | 'adjustment carried forward';
}

export class GstSummaryResponseDto {
  summary: GstSummaryDto;
}

/**
 * The JSON tax return (`format=json`). Its totals, credit notes and net
 * liability equal `gst-summary` for the same range; the regime-specific
 * sections (`b2b`, `b2cLarge`, `b2cSmall`, `hsnSummary`, `domesticSales`,
 * `stateBreakdown`) are untyped here.
 */
export class TaxReportBusinessInfoDto {
  registrationNumber: string;
  legalName: string;
  regionCode: string;
  regionName: string;
}

/** A rate row of the tax return (tax not split by component). */
export class TaxReportRateDto {
  rate: number;
  taxableValue: number;
  taxAmount: number;
  invoiceCount: number;
}

export class TaxReportPeriodDto {
  from: string;
  to: string;
  timeZone: string;
}

export class TaxReportDto {
  regime: string;
  regimeName: string;
  period: TaxReportPeriodDto;
  currency: string;
  businessInfo: TaxReportBusinessInfoDto;
  totalInvoices: number;
  totalTaxableValue: number;
  totalTaxCollected: number;
  totalGrossValue: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  componentTotals: Record<string, number>;
  rateSummary: TaxReportRateDto[];
  creditNotes: GstCreditNotesDto;
  net: GstFiguresDto;
  netTaxLiability: number;
  @ApiProperty({ enum: ['payable', 'adjustment carried forward'] })
  netTaxLiabilityLabel: 'payable' | 'adjustment carried forward';
  /** GST only: the GSTR-1 split. Read totals here, not from `b2cLarge`/`b2cSmall`. */
  supplies?: GstSuppliesDto;
  /** GST only. */
  hsnSummary?: GstHsnRowDto[];
  /** GST only, AG-04: GSTR-1 Table 14(b). */
  table14b?: GstEcoSuppliesDto;
}

export class TaxReportResponseDto {
  report: TaxReportDto;
}
