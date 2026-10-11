import { INDIAN_STATES } from '@ocopus/domain';
import { financialYearFor } from 'src/modules/tax/utils/invoice-number';
import { deriveStateCodeFromGstin } from 'src/modules/tax/utils/place-of-supply';
import { validateRegistrationNumber } from 'src/modules/tax/utils/tax-validators';
import { zonedWallClockToUtc } from 'src/lib/common/utils/date.util';
import { PLATFORM_TIME_ZONE } from './period';

/**
 * Our own GST invoices to the businesses we bill (Razorpay brief §8,
 * BE-INV-03/04/05/07). Pure functions only: the service composes them inside
 * the payment transaction. Money is integer paise throughout and every
 * rounding is exact integer arithmetic (BigInt), never a float.
 *
 * These are NOT the restaurant rules in `modules/tax`: a restaurant service
 * is supplied where it is performed, while our B2B SaaS is supplied where
 * the buyer is registered (IGST Act s.12(2)).
 */

// ── Place of supply (BE-INV-03) ─────────────────────────────────────────

export type PlatformSupplyType = 'intra' | 'inter';

export interface PlatformPlaceOfSupply {
  /** GST state code of the place of supply, two digits. */
  stateCode: string;
  stateName: string;
  supplyType: PlatformSupplyType;
  /** The buyer has a GSTIN (B2B). */
  b2b: boolean;
  /** Where the state came from (printed nowhere; for tests and audit). */
  basis: 'gstin' | 'billing_state' | 'seller';
}

/** Why a place of supply could not be resolved. `field` names the input. */
export class PlaceOfSupplyError extends Error {
  constructor(
    message: string,
    readonly field: 'gstin' | 'stateCode',
  ) {
    super(message);
    this.name = 'PlaceOfSupplyError';
  }
}

export function gstStateName(code: string | null | undefined): string | null {
  if (!code) return null;
  return INDIAN_STATES.find((s) => s.gstCode === code)?.name ?? null;
}

/**
 * Union territories without a legislature charge UTGST instead of SGST
 * (UTGST Act 2017 s.2(8)). Delhi, Puducherry and J&K have legislatures and
 * charge SGST, even though `INDIAN_STATES` lists Delhi and Puducherry as UTs.
 */
const UTGST_CODES = new Set(['04', '25', '26', '31', '35', '38', '97']);

/** "SGST" or "UTGST" for the state half of an intra-state supply. */
export function stateTaxHead(stateCode: string): 'SGST' | 'UTGST' {
  return UTGST_CODES.has(stateCode) ? 'UTGST' : 'SGST';
}

export function normaliseGstin(
  gstin: string | null | undefined,
): string | null {
  const v = (gstin ?? '').replace(/\s+/g, '').toUpperCase();
  return v || null;
}

/**
 * The place of supply of our subscription to a buyer in India:
 * - B2B (a valid GSTIN): the GSTIN's state. A billing state that disagrees
 *   with it is refused, never silently overridden.
 * - B2C: the billing state on record.
 * - Neither: our own state (s.12(2)(b) proviso: no address on record).
 *
 * Intra-state (= our state) means CGST + SGST/UTGST; otherwise IGST.
 */
export function platformPlaceOfSupply(input: {
  buyerGstin?: string | null;
  buyerStateCode?: string | null;
  sellerStateCode: string;
}): PlatformPlaceOfSupply {
  const seller = input.sellerStateCode;
  if (!gstStateName(seller)) {
    throw new PlaceOfSupplyError(
      `Seller state code ${seller} is not a GST state code`,
      'stateCode',
    );
  }
  const gstin = normaliseGstin(input.buyerGstin);
  const billingState = input.buyerStateCode || null;
  if (billingState && !gstStateName(billingState)) {
    throw new PlaceOfSupplyError(
      'Choose the state the business is registered in.',
      'stateCode',
    );
  }

  let stateCode: string;
  let basis: PlatformPlaceOfSupply['basis'];
  if (gstin) {
    const check = validateRegistrationNumber('gst_india', gstin);
    const fromGstin = deriveStateCodeFromGstin(gstin);
    if (!check.valid || !fromGstin || !gstStateName(fromGstin)) {
      throw new PlaceOfSupplyError(
        check.error || 'That GSTIN is not valid.',
        'gstin',
      );
    }
    if (billingState && billingState !== fromGstin) {
      throw new PlaceOfSupplyError(
        gstinStateMismatchMessage(fromGstin),
        'stateCode',
      );
    }
    stateCode = fromGstin;
    basis = 'gstin';
  } else if (billingState) {
    stateCode = billingState;
    basis = 'billing_state';
  } else {
    stateCode = seller;
    basis = 'seller';
  }
  return {
    stateCode,
    stateName: gstStateName(stateCode),
    supplyType: stateCode === seller ? 'intra' : 'inter',
    b2b: !!gstin,
    basis,
  };
}

/** "Your GSTIN is registered in Karnataka; choose Karnataka." */
export function gstinStateMismatchMessage(gstinStateCode: string): string {
  const name = gstStateName(gstinStateCode) ?? `state ${gstinStateCode}`;
  return `Your GSTIN is registered in ${name}; choose ${name}.`;
}

// ── Amounts (BE-INV-04) ─────────────────────────────────────────────────

/** Integer division rounding half up, for non-negative operands. */
function divRound(n: bigint, d: bigint): bigint {
  return (2n * n + d) / (2n * d);
}

function assertPaise(name: string, v: number): void {
  if (!Number.isSafeInteger(v) || v < 0) {
    throw new RangeError(`${name} must be a non-negative integer of paise`);
  }
}

/** A GST rate in basis points (18% = 1800). */
export function rateBpOf(percent: number): number {
  const bp = Math.round(percent * 100);
  if (!Number.isFinite(percent) || bp < 0 || bp > 10_000) {
    throw new RangeError('GST rate must be between 0 and 100 percent');
  }
  return bp;
}

/**
 * What we charge for a tax-exclusive price (D2): `round(price × (1 + rate))`.
 * ₹699.00 at 18% = 82482 paise.
 */
export function chargeForPrice(pricePaise: number, rateBp: number): number {
  assertPaise('pricePaise', pricePaise);
  return Number(
    divRound(BigInt(pricePaise) * BigInt(10_000 + rateBp), 10_000n),
  );
}

export interface PlatformTaxSplit {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

/**
 * Split a charged amount (the source of truth, §8.4) into the taxable value
 * and the tax heads, so the invoice adds up to exactly what was collected:
 * `taxable = round(charged / (1 + rate))`, `tax = charged − taxable`;
 * intra-state `CGST = round(tax / 2)`, `SGST = tax − CGST` (the odd paisa
 * goes to CGST); inter-state `IGST = tax`.
 */
export function splitPlatformTax(
  chargedPaise: number,
  rateBp: number,
  supplyType: PlatformSupplyType,
): PlatformTaxSplit {
  assertPaise('chargedPaise', chargedPaise);
  const taxable = Number(
    divRound(BigInt(chargedPaise) * 10_000n, BigInt(10_000 + rateBp)),
  );
  return headsFor(chargedPaise, taxable, supplyType);
}

function headsFor(
  total: number,
  taxable: number,
  supplyType: PlatformSupplyType,
): PlatformTaxSplit {
  const tax = total - taxable;
  if (supplyType === 'inter') {
    return {
      taxablePaise: taxable,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: tax,
      totalPaise: total,
    };
  }
  const cgst = Number(divRound(BigInt(tax), 2n));
  return {
    taxablePaise: taxable,
    cgstPaise: cgst,
    sgstPaise: tax - cgst,
    igstPaise: 0,
    totalPaise: total,
  };
}

// ── Numbering (BE-INV-05) ───────────────────────────────────────────────

/** CGST Rule 46(b): at most 16 characters, letters, digits, `-` and `/`. */
export const MAX_DOCUMENT_NUMBER_LENGTH = 16;
const NUMBER_CHARS = /^[A-Z0-9/-]+$/;

/** The Indian financial year of `at` in IST, e.g. `2026-27`. */
export function platformFinancialYear(at: Date): string {
  return financialYearFor(4, at, PLATFORM_TIME_ZONE);
}

/**
 * The sequence width for a prefix: 6 digits where it fits in 16 characters
 * (`OC/26-27/000123`, 15), fewer for a longer prefix (`OCCN/26-27/00012`,
 * 16). Throws when fewer than 4 digits would fit.
 */
export function sequenceWidth(prefix: string): number {
  const head = `${prefix}/00-00/`.length;
  const width = Math.min(6, MAX_DOCUMENT_NUMBER_LENGTH - head);
  if (width < 4) {
    throw new RangeError(
      `Prefix "${prefix}" is too long for a 16-character document number`,
    );
  }
  return width;
}

/** `OC/26-27/000123`. Refuses anything over 16 characters (Rule 46). */
export function formatPlatformNumber(
  prefix: string,
  financialYear: string,
  seq: number,
): string {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RangeError('Sequence must be a positive integer');
  }
  const short = /^\d{4}-\d{2}$/.test(financialYear)
    ? financialYear.slice(2)
    : financialYear;
  const number = `${prefix}/${short}/${String(seq).padStart(sequenceWidth(prefix), '0')}`;
  if (
    number.length > MAX_DOCUMENT_NUMBER_LENGTH ||
    !NUMBER_CHARS.test(number)
  ) {
    throw new RangeError(
      `Document number ${number} breaks the 16-character series rule`,
    );
  }
  return number;
}

/** A prefix we can number with: upper-case letters, digits and `-`, fits 16. */
export function isValidDocumentPrefix(prefix: string): boolean {
  if (!/^[A-Z0-9-]{1,8}$/.test(prefix)) return false;
  try {
    sequenceWidth(prefix);
    return true;
  } catch {
    return false;
  }
}

// ── Credit notes (BE-INV-07) ────────────────────────────────────────────

/**
 * The last moment a credit note may be issued against an invoice (CGST
 * s.34(2), D11): 30 November after the end of the invoice's financial year,
 * end of day IST. s.34(2) also ends it on the annual-return filing date if
 * that is earlier; we don't know it, so the CA handles that edge (D11). An invoice of FY 2026-27 can be credited until
 * 30 Nov 2027 23:59:59.999 IST.
 */
export function creditNoteDeadline(invoiceIssuedAt: Date): Date {
  const fy = platformFinancialYear(invoiceIssuedAt);
  const endYear = Number(fy.slice(0, 4)) + 1;
  // 1 Dec 00:00 IST of the year the FY ends, minus 1 ms.
  return new Date(
    zonedWallClockToUtc(endYear, 12, 1, PLATFORM_TIME_ZONE).getTime() - 1,
  );
}

export function creditNoteWindowOpen(
  invoiceIssuedAt: Date,
  now: Date,
): boolean {
  return now.getTime() <= creditNoteDeadline(invoiceIssuedAt).getTime();
}

export type CreditNoteRefusal =
  'NOT_POSITIVE' | 'EXCEEDS_INVOICE' | 'WINDOW_CLOSED';

export class CreditNoteError extends Error {
  constructor(
    readonly reason: CreditNoteRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'CreditNoteError';
  }
}

/**
 * The heads of a credit note for `refundPaise` against an invoice, pro-rata
 * to the invoice (taxable and each tax head), never crediting any head past
 * what the invoice charged once earlier credit notes are counted. The last
 * credit note that empties the invoice takes exactly the remaining heads.
 */
export function proRataCreditNote(input: {
  invoice: PlatformTaxSplit;
  /** Sum of the credit notes already issued against the invoice. */
  credited: PlatformTaxSplit;
  refundPaise: number;
  supplyType: PlatformSupplyType;
  invoiceIssuedAt: Date;
  now: Date;
}): PlatformTaxSplit {
  const { invoice, credited, refundPaise, supplyType } = input;
  if (!Number.isSafeInteger(refundPaise) || refundPaise <= 0) {
    throw new CreditNoteError(
      'NOT_POSITIVE',
      'A credit note needs a positive amount.',
    );
  }
  if (!creditNoteWindowOpen(input.invoiceIssuedAt, input.now)) {
    throw new CreditNoteError(
      'WINDOW_CLOSED',
      'The GST credit-note window for this invoice closed on 30 November after its financial year. Book the refund without a credit note and tell the CA.',
    );
  }
  const remaining: PlatformTaxSplit = {
    taxablePaise: invoice.taxablePaise - credited.taxablePaise,
    cgstPaise: invoice.cgstPaise - credited.cgstPaise,
    sgstPaise: invoice.sgstPaise - credited.sgstPaise,
    igstPaise: invoice.igstPaise - credited.igstPaise,
    totalPaise: invoice.totalPaise - credited.totalPaise,
  };
  if (refundPaise > remaining.totalPaise) {
    throw new CreditNoteError(
      'EXCEEDS_INVOICE',
      'The credit would exceed what is left on the invoice.',
    );
  }
  if (refundPaise === remaining.totalPaise) return remaining;

  const taxable = Math.min(
    remaining.taxablePaise,
    Number(
      divRound(
        BigInt(refundPaise) * BigInt(invoice.taxablePaise),
        BigInt(invoice.totalPaise),
      ),
    ),
  );
  const split = headsFor(refundPaise, taxable, supplyType);
  // A rounding can't push one head past the invoice: move the paisa back.
  if (split.cgstPaise > remaining.cgstPaise) {
    split.sgstPaise += split.cgstPaise - remaining.cgstPaise;
    split.cgstPaise = remaining.cgstPaise;
  }
  if (split.sgstPaise > remaining.sgstPaise) {
    split.taxablePaise += split.sgstPaise - remaining.sgstPaise;
    split.sgstPaise = remaining.sgstPaise;
  }
  if (split.igstPaise > remaining.igstPaise) {
    split.taxablePaise += split.igstPaise - remaining.igstPaise;
    split.igstPaise = remaining.igstPaise;
  }
  return split;
}

// ── Amount in words (BE-INV-08) ─────────────────────────────────────────

const ONES = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
}

function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} hundred` : '', r ? belowHundred(r) : '']
    .filter(Boolean)
    .join(' ');
}

/** Indian numbering in words: 1,23,45,678 → "one crore twenty-three lakh …". */
function integerInWords(n: number): string {
  if (n === 0) return 'zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${integerInWords(crore)} crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

/** "Rupees eight hundred twenty-four and paise eighty-two only". */
export function amountInWordsInr(paise: number): string {
  assertPaise('paise', paise);
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  const words = `Rupees ${integerInWords(rupees)}${p ? ` and paise ${belowHundred(p)}` : ''} only`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `824.82` (en-IN grouping, two decimals, no currency glyph: PDF fonts lack ₹). */
export function formatPaiseInr(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toLocaleString('en-IN');
  return `${sign}${rupees}.${String(abs % 100).padStart(2, '0')}`;
}
