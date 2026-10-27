import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Matches, Max, Min } from 'class-validator';
import {
  GSTR2B_DIFF_FIELDS,
  GSTR2B_DOC_TYPES,
  GSTR2B_ITC_REASONS,
  GSTR2B_RECON_STATUSES,
  GSTR2B_SECTIONS,
  type Gstr2bDiffField,
  type Gstr2bDocType,
  type Gstr2bItcReason,
  type Gstr2bReconStatus,
  type Gstr2bSection,
} from '@ocopus/domain';

/**
 * RX-50: GSTR-2B import and ITC reconciliation (Finance › GST › GSTR-2B).
 * Supplier GSTINs and trade names are business data; no person data.
 */

export class Gstr2bQueryDto {
  /** The return month, `YYYY-MM`. */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period must be a YYYY-MM month',
  })
  period: string;

  /** Rupees each amount may differ by and still match (0–100, default 1). */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  tolerance?: number;
}

export class Gstr2bImportFormDto {
  /** The GSTR-2B JSON file(s) from the GST portal (a big month comes in parts). */
  @ApiProperty({ type: 'array', items: { type: 'string', format: 'binary' } })
  files: unknown[];

  /** Optional: the month picked on screen; the file must be for it. */
  @ApiProperty({ required: false, example: '2026-08' })
  period?: string;
}

export class Gstr2bSectionCountDto {
  @ApiProperty({ enum: GSTR2B_SECTIONS })
  section: Gstr2bSection;
  count: number;
}

export class Gstr2bImportResultDto {
  importId: string;
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  version: string | null;
  /** `YYYY-MM-DD`. */
  generatedOn: string | null;
  rowCount: number;
  skippedCount: number;
  fileCount: number;
  /** The same files were imported already (nothing rewritten). */
  unchanged: boolean;
  /** This outlet's earlier import of the month was replaced. */
  replaced: boolean;
  sections: Gstr2bSectionCountDto[];
}

export class Gstr2bImportInfoDto {
  id: string;
  /** The outlet that imported it. */
  outletId: string;
  outletName: string;
  period: string;
  version: string | null;
  generatedOn: string | null;
  importedAt: string;
  rowCount: number;
  skippedCount: number;
  fileCount: number;
}

export class Gstr2bImportListResponseDto {
  gstin: string;
  /** Newest import per month, newest month first. */
  imports: Gstr2bImportInfoDto[];
}

export class Gstr2bHeadsDto {
  taxable: number;
  igst: number;
  cgst: number;
  /** SGST or UTGST. */
  sgst: number;
  cess: number;
  /** IGST + CGST + SGST + cess. */
  tax: number;
}

export class Gstr2bDocumentRefDto {
  @ApiProperty({
    enum: ['bill', 'debit_note', 'transfer_invoice', 'transfer_credit_note'],
  })
  kind: 'bill' | 'debit_note' | 'transfer_invoice' | 'transfer_credit_note';
  /** The purchase bill, purchase return or stock transfer id. */
  id: string;
  outletId: string;
  outletName: string;
  /** Luna's reference (`PB-0007`, the debit note or transfer invoice number). */
  reference: string;
  docNumber: string;
  docDate: string;
  /** `YYYY-MM` it counts in on GSTR-3B. */
  claimPeriod: string | null;
}

export class Gstr2bReconRowDto {
  @ApiProperty({ enum: GSTR2B_RECON_STATUSES })
  status: Gstr2bReconStatus;
  @ApiProperty({ enum: ['gstr2b', 'books'] })
  source: 'gstr2b' | 'books';
  @ApiProperty({ enum: GSTR2B_SECTIONS, nullable: true })
  section: Gstr2bSection | null;
  supplierGstin: string | null;
  supplierName: string | null;
  @ApiProperty({ enum: GSTR2B_DOC_TYPES, nullable: true })
  docType: Gstr2bDocType | null;
  docNumber: string;
  docDate: string;
  /** Amendments: the document amended. */
  originalDocNumber: string | null;
  /** The supplier's return period (`MMYYYY`). */
  supplierPeriod: string | null;
  supplierFiledOn: string | null;
  gstr2b: Gstr2bHeadsDto | null;
  books: Gstr2bHeadsDto | null;
  /** GSTR-2B − Luna. */
  difference: Gstr2bHeadsDto | null;
  @ApiProperty({ enum: GSTR2B_DIFF_FIELDS, isArray: true })
  differences: Gstr2bDiffField[];
  itcAvailable: boolean | null;
  @ApiProperty({ enum: GSTR2B_ITC_REASONS, nullable: true })
  itcReason: Gstr2bItcReason | null;
  @ApiProperty({ enum: ['number', 'amended_number', 'amount'], nullable: true })
  matchedBy: 'number' | 'amended_number' | 'amount' | null;
  document: Gstr2bDocumentRefDto | null;
  /** Luna-only: another imported month's GSTR-2B has it. */
  otherPeriod: string | null;
}

export class Gstr2bStatusTotalDto {
  @ApiProperty({ enum: GSTR2B_RECON_STATUSES })
  status: Gstr2bReconStatus;
  count: number;
  gstr2b: Gstr2bHeadsDto;
  books: Gstr2bHeadsDto;
}

export class Gstr2bOutletDto {
  id: string;
  name: string;
}

export class Gstr2bSummaryDto {
  gstin: string;
  period: string;
  tolerance: number;
  /** A books query hit its cap: some Luna documents were not compared. */
  booksTruncated: boolean;
  imported: Gstr2bImportInfoDto | null;
  outlets: Gstr2bOutletDto[];
  outletsNotIncluded: number;
  rows: Gstr2bReconRowDto[];
  totals: Gstr2bStatusTotalDto[];
  /** ITC the statement's documents make available (taxable = 0). */
  statementItc: Gstr2bHeadsDto;
}

export class Gstr2bSummaryResponseDto {
  summary: Gstr2bSummaryDto;
}
