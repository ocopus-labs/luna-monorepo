import type {
  Dec,
  TallyBook,
  TallyEntry,
  TallyLedger,
  TallyVoucher,
} from './tally-mapping';

/**
 * RX-32: the TallyPrime import file (XML "Import Data", one envelope with
 * the dependent masters first and then the vouchers, the shape TallyPrime's
 * own Data Interchange export writes with "include dependent masters").
 *
 *  - Masters carry no ACTION: TallyPrime's import option "behaviour if the
 *    master already exists" decides (we never send opening balances, so
 *    "Combine" is safe to re-import).
 *  - Vouchers are `ACTION="Create"` with `REMOTEID` and `GUID` = the journal
 *    entry id: re-importing alters the voucher Tally already has.
 *  - Amounts: a debit is negative with `ISDEEMEDPOSITIVE` Yes, a credit
 *    positive with No; always two decimals (from `Decimal`, never a float).
 *  - Dates `YYYYMMDD`. Accounting Voucher View (accounts only, no stock items).
 *
 * Tags are TallyPrime's (case-sensitive); see the vendored reference sample
 * `__fixtures__/tallyprime-reference.xml` the spec checks this against.
 */

export function escapeXml(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const tallyDate = (key: string) => key.replace(/-/g, '');

/** Tally amount text: debit negative, credit positive, two decimals. */
export function tallyAmount(signed: Dec): string {
  // Journal sign: positive = debit. Tally: debit = negative.
  return signed.negated().toFixed(2);
}

const yesNo = (b: boolean) => (b ? 'Yes' : 'No');

class Out {
  private readonly lines: string[] = [];
  constructor(private depth = 0) {}
  open(tag: string, attrs = '') {
    this.lines.push(`${'  '.repeat(this.depth)}<${tag}${attrs}>`);
    this.depth++;
  }
  close(tag: string) {
    this.depth--;
    this.lines.push(`${'  '.repeat(this.depth)}</${tag}>`);
  }
  el(tag: string, value: string | null | undefined) {
    if (value === null || value === undefined || value === '') return;
    this.lines.push(
      `${'  '.repeat(this.depth)}<${tag}>${escapeXml(value)}</${tag}>`,
    );
  }
  /** Tally's system-value marker `&#4;` (as its own exports write it). */
  sys(tag: string, value: string) {
    this.lines.push(
      `${'  '.repeat(this.depth)}<${tag}>&#4; ${escapeXml(value)}</${tag}>`,
    );
  }
  text() {
    return this.lines.join('\n');
  }
}

/** The GST rate split a sales/purchase line carries (RATEDETAILS). */
function rateDetails(o: Out, rate: string, interState: boolean) {
  const r = Number(rate);
  const half = String(Math.round((r / 2) * 1000) / 1000);
  const heads: Array<[string, string]> = interState
    ? [['IGST', rate]]
    : [
        ['CGST', half],
        ['SGST/UTGST', half],
      ];
  for (const [head, value] of heads) {
    o.open('RATEDETAILS.LIST');
    o.el('GSTRATEDUTYHEAD', head);
    o.el('GSTRATEVALUATIONTYPE', 'Based on Value');
    o.el('GSTRATE', value);
    o.close('RATEDETAILS.LIST');
  }
}

function ledgerMaster(o: Out, l: TallyLedger) {
  o.open('TALLYMESSAGE', ' xmlns:UDF="TallyUDF"');
  o.open('LEDGER', ` NAME="${escapeXml(l.name)}" RESERVEDNAME=""`);
  o.open('NAME.LIST', ' TYPE="String"');
  o.el('NAME', l.name);
  o.close('NAME.LIST');
  o.el('PARENT', l.parent);
  o.el('ISBILLWISEON', yesNo(l.billWise));
  o.el('AFFECTSSTOCK', 'No');
  if (l.party) {
    o.el('COUNTRYNAME', 'India');
    o.el('LEDSTATENAME', l.party.stateName);
    o.el('GSTREGISTRATIONTYPE', l.party.registrationType);
    o.el('PARTYGSTIN', l.party.gstin);
  }
  if (l.taxType) o.el('TAXTYPE', l.taxType);
  if (l.gst?.dutyHead) {
    o.el('GSTDUTYHEAD', l.gst.dutyHead);
    o.el('RATEOFTAXCALCULATION', l.gst.rate);
  }
  if (l.gst?.slabRate !== undefined) {
    o.sys('GSTAPPLICABLE', 'Applicable');
    o.el('GSTTYPEOFSUPPLY', l.gst.typeOfSupply);
    o.open('GSTDETAILS.LIST');
    o.el('APPLICABLEFROM', '20170701');
    o.el('HSNCODE', l.gst.hsn);
    o.el('TAXABILITY', l.gst.taxability);
    o.open('STATEWISEDETAILS.LIST');
    o.sys('STATENAME', 'Any');
    rateDetailsMaster(o, l.gst.slabRate);
    o.close('STATEWISEDETAILS.LIST');
    o.close('GSTDETAILS.LIST');
  }
  o.close('LEDGER');
  o.close('TALLYMESSAGE');
}

/** A slab head's master rates: IGST = slab, CGST = SGST = half. */
function rateDetailsMaster(o: Out, rate: string) {
  const r = Number(rate);
  const half = String(Math.round((r / 2) * 1000) / 1000);
  for (const [head, value] of [
    ['Central Tax', half],
    ['State Tax', half],
    ['Integrated Tax', rate],
  ] as const) {
    o.open('RATEDETAILS.LIST');
    o.el('GSTRATEDUTYHEAD', head);
    o.el('GSTRATEVALUATIONTYPE', 'Based on Value');
    o.el('GSTRATE', value);
    o.close('RATEDETAILS.LIST');
  }
}

function entry(o: Out, e: TallyEntry) {
  const amount = tallyAmount(e.amount);
  o.open('ALLLEDGERENTRIES.LIST');
  o.el('LEDGERNAME', e.ledger);
  o.el('ISDEEMEDPOSITIVE', yesNo(e.amount.isPositive()));
  o.el('ISPARTYLEDGER', yesNo(e.isParty));
  if (e.gstRate !== undefined) {
    o.el('GSTOVRDNTAXABILITY', Number(e.gstRate) > 0 ? 'Taxable' : 'Nil Rated');
    o.el('GSTHSNNAME', e.hsn ?? null);
  }
  o.el('AMOUNT', amount);
  if (e.bill) {
    o.open('BILLALLOCATIONS.LIST');
    if (e.bill.name) o.el('NAME', e.bill.name);
    o.el('BILLTYPE', e.bill.type);
    o.el('AMOUNT', amount);
    o.close('BILLALLOCATIONS.LIST');
  }
  if (e.gstRate !== undefined) rateDetails(o, e.gstRate, !!e.interState);
  o.close('ALLLEDGERENTRIES.LIST');
}

function voucher(o: Out, v: TallyVoucher, company: TallyBook['company']) {
  o.open('TALLYMESSAGE', ' xmlns:UDF="TallyUDF"');
  o.open(
    'VOUCHER',
    ` REMOTEID="${escapeXml(v.remoteId)}" VCHTYPE="${escapeXml(v.type)}" ACTION="Create" OBJVIEW="Accounting Voucher View"`,
  );
  o.el('DATE', tallyDate(v.date));
  o.el('GUID', v.remoteId);
  o.el('VOUCHERTYPENAME', v.type);
  o.el('VOUCHERNUMBER', v.number);
  if (v.gst) {
    o.el('GSTREGISTRATIONTYPE', v.gst.registrationType);
    o.el('STATENAME', v.gst.partyStateName);
    o.el('COUNTRYOFRESIDENCE', 'India');
    o.el('PARTYGSTIN', v.gst.partyGstin);
    o.el('PLACEOFSUPPLY', v.gst.placeOfSupply);
    o.el('CMPGSTIN', company.gstin);
    o.el('CMPGSTSTATE', company.stateName);
  }
  if (v.partyLedger) {
    o.el('PARTYNAME', v.partyLedger);
    o.el('PARTYLEDGERNAME', v.partyLedger);
  }
  o.el('NARRATION', v.narration);
  o.el('PERSISTEDVIEW', 'Accounting Voucher View');
  o.el('ISINVOICE', 'No');
  o.el('ISCANCELLED', yesNo(v.cancelled));
  for (const e of v.entries) entry(o, e);
  o.close('VOUCHER');
  o.close('TALLYMESSAGE');
}

/** The whole import file. `companyName` targets that company when set. */
export function renderTallyXml(
  book: TallyBook,
  companyName?: string | null,
): string {
  const o = new Out();
  o.open('ENVELOPE');
  o.open('HEADER');
  o.el('TALLYREQUEST', 'Import Data');
  o.close('HEADER');
  o.open('BODY');
  o.open('IMPORTDATA');
  o.open('REQUESTDESC');
  o.el('REPORTNAME', 'Vouchers');
  if (companyName) {
    o.open('STATICVARIABLES');
    o.el('SVCURRENTCOMPANY', companyName);
    o.close('STATICVARIABLES');
  }
  o.close('REQUESTDESC');
  o.open('REQUESTDATA');
  for (const l of book.ledgers) ledgerMaster(o, l);
  for (const v of book.vouchers) voucher(o, v, book.company);
  o.close('REQUESTDATA');
  o.close('IMPORTDATA');
  o.close('BODY');
  o.close('ENVELOPE');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${o.text()}\n`;
}
