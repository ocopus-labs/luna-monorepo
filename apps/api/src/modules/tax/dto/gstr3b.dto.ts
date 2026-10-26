import { ApiProperty } from '@nestjs/swagger';
import { Gstr1HeadsDto } from './gstr1.dto';

/**
 * RX-27: GSTR-3B per GSTIN (Finance › GST › GSTR-3B). Totals only: no
 * supplier, no buyer and no GSTIN but the business's own. Suppliers live
 * only in the ITC register CSV. The query is GSTR-1's (`Gstr1QueryDto`).
 */

export class Gstr3bTaxDto {
  igst: number;
  cgst: number;
  /** SGST or UTGST. */
  sgst: number;
  cess: number;
}

export class Gstr3bValueHeadsDto extends Gstr3bTaxDto {
  taxableValue: number;
}

export class Gstr3bValueDto {
  taxableValue: number;
}

export class Gstr3bTable31Dto {
  /** (a) outward taxable supplies (other than zero-rated, nil, exempt). */
  a: Gstr3bValueHeadsDto;
  /** (b) zero-rated (none recorded in Luna). */
  b: Gstr3bValueHeadsDto;
  /** (c) nil-rated and exempt: rate-0 rows of GSTR-1. */
  c: Gstr3bValueDto;
  /** (d) inward supplies liable to reverse charge (not tracked: 0). */
  d: Gstr3bValueHeadsDto;
  /** (e) non-GST outward supplies (none). */
  e: Gstr3bValueDto;
}

export class Gstr3bTable311Dto {
  /** (i) supplies on which the e-commerce operator pays tax as supplier (not us). */
  ecoPays: Gstr3bValueHeadsDto;
  /** (ii) our supplies through an operator under s.9(5): value only. */
  throughEco: Gstr3bValueDto;
}

export class Gstr3bPlaceRowDto {
  /** State code of the place of supply. */
  pos: string;
  taxableValue: number;
  igst: number;
}

export class Gstr3bTable32Dto {
  /** Inter-state supplies to unregistered persons, by place of supply. */
  unregistered: Gstr3bPlaceRowDto[];
}

export class Gstr3bItcAvailableDto {
  importGoods: Gstr3bTaxDto;
  importServices: Gstr3bTaxDto;
  reverseCharge: Gstr3bTaxDto;
  isd: Gstr3bTaxDto;
  /** 4A(5): bills (incl. blocked lines, reversed in 4B) + transfer invoices received. */
  allOther: Gstr3bTaxDto;
}

export class Gstr3bItcReversedDto {
  /** 4B(1): rules 38/42/43 and s.17(5). */
  rules: Gstr3bTaxDto;
  /** 4B(2): debit notes on purchase returns, other blocks. */
  others: Gstr3bTaxDto;
}

export class Gstr3bItcIneligibleDto {
  /** 4D(1): reclaimed (none tracked). */
  reclaimed: Gstr3bTaxDto;
  /** 4D(2): ineligible under s.16(4). */
  section16_4: Gstr3bTaxDto;
}

export class Gstr3bTable4Dto {
  available: Gstr3bItcAvailableDto;
  reversed: Gstr3bItcReversedDto;
  /** 4C = 4A − 4B (can be negative). */
  net: Gstr3bTaxDto;
  ineligible: Gstr3bItcIneligibleDto;
}

export class Gstr3bInterIntraDto {
  inter: number;
  intra: number;
}

export class Gstr3bTable5Dto {
  exemptNil: Gstr3bInterIntraDto;
  nonGst: Gstr3bInterIntraDto;
}

export class Gstr3bPaymentRowDto {
  @ApiProperty({ enum: ['igst', 'cgst', 'sgst', 'cess'] })
  head: 'igst' | 'cgst' | 'sgst' | 'cess';
  payable: number;
  /** Paid through each credit head. */
  paidByItc: Gstr3bTaxDto;
  paidInCash: number;
}

export class Gstr3bTable61Dto {
  rows: Gstr3bPaymentRowDto[];
  creditLeft: Gstr3bTaxDto;
  reverseChargeCash: Gstr3bTaxDto;
}

export class Gstr3bReconciliationDto {
  gstr1: Gstr1HeadsDto;
  gstr3b: Gstr1HeadsDto;
  matches: boolean;
}

export class Gstr3bProblemDto {
  @ApiProperty({
    enum: [
      'gstr1_blocking',
      'reconciliation_mismatch',
      'place_of_supply_unknown',
      'nil_rated_outward',
      'outward_negative',
      'net_itc_negative',
      'itc_blocked_other',
      'itc_lapsed',
      'rcm_not_tracked',
      'debit_note_reversal',
    ],
  })
  code:
    | 'gstr1_blocking'
    | 'reconciliation_mismatch'
    | 'place_of_supply_unknown'
    | 'nil_rated_outward'
    | 'outward_negative'
    | 'net_itc_negative'
    | 'itc_blocked_other'
    | 'itc_lapsed'
    | 'rcm_not_tracked'
    | 'debit_note_reversal';
  blocking: boolean;
  count: number;
  /** Up to five Luna references, GSTR-1 problem codes or heads. */
  examples: string[];
}

export class Gstr3bOutletDto {
  id: string;
  name: string;
  bills: number;
  debitNotes: number;
  transfersIn: number;
}

export class Gstr3bSummaryDto {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  /** `MMYYYY`. */
  fp: string;
  /** `luna-gstr3b-reference-v1`. */
  format: string;
  outlets: Gstr3bOutletDto[];
  outletsNotIncluded: number;
  table31: Gstr3bTable31Dto;
  table311: Gstr3bTable311Dto;
  table32: Gstr3bTable32Dto;
  table4: Gstr3bTable4Dto;
  table5: Gstr3bTable5Dto;
  table61: Gstr3bTable61Dto;
  reconciliation: Gstr3bReconciliationDto;
  problems: Gstr3bProblemDto[];
}

export class Gstr3bSummaryResponseDto {
  summary: Gstr3bSummaryDto;
}
