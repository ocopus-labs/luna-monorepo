import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

/**
 * RX-26: GSTR-1 per GSTIN (Finance › GST › GSTR-1). The summary carries no
 * buyer and no buyer GSTIN; those are only in the downloaded file.
 */

export class Gstr1QueryDto {
  /** The return month, `YYYY-MM`. */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period must be a YYYY-MM month',
  })
  period: string;
}

export class Gstr1HeadsDto {
  taxableValue: number;
  igst: number;
  cgst: number;
  /** SGST or UTGST. */
  sgst: number;
  cess: number;
  totalTax: number;
}

export class Gstr1CountedHeadsDto extends Gstr1HeadsDto {
  count: number;
}

export class Gstr1SectionDto extends Gstr1HeadsDto {
  @ApiProperty({
    enum: ['b2b', 'b2cl', 'b2cs', 'cdnr', 'cdnur', 'hsn_b2b', 'hsn_b2c'],
  })
  section: 'b2b' | 'b2cl' | 'b2cs' | 'cdnr' | 'cdnur' | 'hsn_b2b' | 'hsn_b2c';
  /** Invoices or notes (B2CS and HSN: rows). */
  count: number;
}

export class Gstr1DocumentRowDto {
  /** GSTR-1 Table 13 nature code (1 invoices, 4 debit notes, 5 credit notes, 12 challans). */
  docNum: number;
  docTyp: string;
  series: string[];
  from: string;
  to: string;
  total: number;
  cancelled: number;
  /** Numbers in the range never found (counted in `cancelled`). */
  missing: number;
  netIssued: number;
}

export class Gstr1ProblemDto {
  @ApiProperty({
    enum: [
      'hsn_missing',
      'hsn_too_short',
      'number_missing',
      'number_too_long',
      'place_of_supply_unknown',
      'igst_same_state',
      'operator_gstin_missing',
      'number_duplicate',
      'invoice_date_outside_period',
      'tax_split_derived',
      'reconciliation_mismatch',
    ],
  })
  code:
    | 'hsn_missing'
    | 'hsn_too_short'
    | 'number_missing'
    | 'number_too_long'
    | 'place_of_supply_unknown'
    | 'igst_same_state'
    | 'operator_gstin_missing'
    | 'number_duplicate'
    | 'invoice_date_outside_period'
    | 'tax_split_derived'
    | 'reconciliation_mismatch';
  /** The portal would refuse the file: fix before filing. */
  blocking: boolean;
  /** Distinct documents, items, codes or apps affected. */
  count: number;
  /** Up to five document numbers, HSN codes or item names. */
  examples: string[];
}

export class Gstr1OutletDto {
  id: string;
  name: string;
  invoiceCount: number;
  creditNoteCount: number;
}

export class Gstr1ReconciliationDto {
  summary: Gstr1HeadsDto;
  gstr1: Gstr1HeadsDto;
  matches: boolean;
}

export class Gstr1SummaryDto {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  /** `MMYYYY`. */
  fp: string;
  /** GSTN save schema the file follows (`v4.1`). */
  schemaVersion: string;
  /** The file's `version` header (`GST3.2.4`, the offline tool's). */
  fileVersion: string;
  outlets: Gstr1OutletDto[];
  /** Outlets on this GSTIN the caller can't read, left out of the file. */
  outletsNotIncluded: number;
  @ApiProperty({ enum: [4, 6] })
  hsnMinDigits: 4 | 6;
  sections: Gstr1SectionDto[];
  invoices: Gstr1CountedHeadsDto;
  creditNotes: Gstr1CountedHeadsDto;
  net: Gstr1HeadsDto;
  /** Table 14(b): app orders whose GST the operator pays, net value. */
  ecoNetValue: number;
  documents: Gstr1DocumentRowDto[];
  problems: Gstr1ProblemDto[];
  reconciliation: Gstr1ReconciliationDto;
}

export class Gstr1SummaryResponseDto {
  summary: Gstr1SummaryDto;
}
