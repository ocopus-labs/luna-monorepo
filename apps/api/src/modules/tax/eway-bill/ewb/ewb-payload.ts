import { Prisma } from '@prisma/client';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  EWAY_BILL_MAX_ITEMS,
  EWAY_BILL_SCHEMA_VERSION,
  EWAY_BILL_VEHICLE_SCHEMA_VERSION,
  ewayBillHasPartB,
  ewayBillTransportProblems,
  isEwayBillDocNumber,
  isServiceCode,
  normalizeVehicleNumber,
  type EwayBillDocType,
  type EwayBillPartBReason,
  type EwayBillProblem,
  type EwayBillTransport,
  type EwayBillValueLine,
} from '@ocopus/domain';
import { ZERO, type Dec } from '../../utils/tax-value';
import {
  irpDate,
  irpHsn,
  irpPin,
  type IrpLine,
} from '../../einvoice/irp/irp-payload';

/**
 * RX-25: one Luna document as an entry of the e-way bill portal's bulk
 * generation file (NIC "EWB JSON attributes" v1.0.0621,
 * `EWAY_BILL_SCHEMA_VERSION`, vendored in `./schema/`), the bulk
 * vehicle-update (Part-B) entry, and the e-invoice's `EwbDtls` for a
 * supplier on e-invoicing. Pure: nothing here reads a clock, the database
 * or the network, and nothing here logs (the entry carries the buyer's
 * name and address, the vehicle and the transporter).
 *
 * Money mapping (the entry equals the document to the paisa):
 *  - one item per tax breakdown line (TAX-1/TAX-2, the same lines as the
 *    e-invoice): `taxableAmount` is the line's taxable value, the rates are
 *    the line's own (CGST + SGST halves, or IGST);
 *  - `totalValue` and each head (`cgstValue`, ...) are the sums of the
 *    lines; `OthValue` carries the untaxed delivery fee plus the paisa
 *    rounding, so `totInvValue` is always the document's own value (NIC:
 *    the parts must not exceed it by more than ₹2; Luna makes them equal);
 *    a rounding gap over ₹1 is `totals_mismatch` and holds the bill back.
 */

export interface EwbParty {
  gstin: string;
  legalName: string;
  address1: string | null;
  address2?: string | null;
  place: string | null;
  pin: string | null;
  /** GST state code (`27`). */
  stateCode: string;
}

export interface EwbBillInput {
  docType: EwayBillDocType;
  /** `EWAY_BILL_SUB_SUPPLY`: 1 supply, 5 own use (a branch challan). */
  subSupplyType: number;
  docNumber: string;
  /** `YYYY-MM-DD`, business calendar. */
  docDate: string;
  seller: EwbParty;
  buyer: EwbParty;
  lines: IrpLine[];
  /** Charges outside the taxable value (an untaxed delivery fee). */
  otherCharges: Dec;
  /** The document's value (the invoice total). */
  value: Dec;
  distanceKm: number | null;
  transport: EwayBillTransport | null;
}

/** One `billLists` entry, in the attribute sheet's field order. */
export type EwbBill = Record<string, string | number | EwbItem[]>;
export type EwbItem = Record<string, string | number>;

export interface EwbBuildResult {
  /** Null when `problems` is not empty. */
  bill: EwbBill | null;
  problems: EwayBillProblem[];
}

/** The whole bulk-generation file. */
export type EwbBulkFile = {
  version: typeof EWAY_BILL_SCHEMA_VERSION;
  billLists: EwbBill[];
};

const r2 = (d: Dec): number =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * The portal's free-text rule (letters, digits, space and `@ # - / , & .`):
 * anything else becomes a space; trimmed and capped.
 */
export function ewbText(value: string | null | undefined, max: number): string {
  return String(value ?? '')
    .replace(/[^A-Za-z0-9@#\-/,&. ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const stateNo = (code: string) => Number(String(code ?? '').trim()) || 0;

/**
 * Each line's value with every tax head, for the threshold: a line with no
 * GST at all is nil-rated/exempt (never counted); the delivery fee line is
 * incidental to the goods (counted though coded as a service).
 */
export function ewbValueLines(lines: IrpLine[]): EwayBillValueLine[] {
  return lines.map((l) => {
    const tax = l.cgst.plus(l.sgst).plus(l.igst).plus(l.cess);
    const flag: Pick<EwayBillValueLine, 'exempt' | 'incidental'> =
      l.itemId === DELIVERY_FEE_TAX_LINE_ID
        ? { incidental: true }
        : tax.isZero() && !(Number(l.rate) > 0)
          ? { exempt: true }
          : {};
    return { hsn: l.hsn, value: r2(l.taxableValue.plus(tax)), ...flag };
  });
}

/** What the threshold adds beyond the lines: untaxed charges and rounding. */
export function ewbExtraValue(lines: IrpLine[], value: Dec): number {
  const sum = lines.reduce(
    (acc, l) =>
      acc
        .plus(l.taxableValue)
        .plus(l.cgst)
        .plus(l.sgst)
        .plus(l.igst)
        .plus(l.cess),
    ZERO(),
  );
  return r2(value.minus(sum));
}

/** `EwayBillTransport` fields as the bulk entry writes them. */
function transportFields(
  distanceKm: number | null,
  t: EwayBillTransport | null,
): EwbBill {
  const partB = ewayBillHasPartB(t);
  const vehicle = normalizeVehicleNumber(t?.vehicleNo);
  return {
    // NIC's own sample writes 0 / "" when Part-B is left for later.
    transMode: partB && t ? Number(t.mode) : 0,
    transDistance: distanceKm ?? 0,
    transporterName: ewbText(t?.transporterName, 100),
    transporterId: String(t?.transporterId ?? '')
      .trim()
      .toUpperCase(),
    transDocNo: partB ? ewbText(t?.transDocNo, 15) : '',
    transDocDate:
      partB && t?.transDocDate && t?.transDocNo ? irpDate(t.transDocDate) : '',
    vehicleNo: partB ? vehicle : '',
    vehicleType: partB && vehicle ? (t?.vehicleType ?? 'R') : '',
  };
}

/**
 * Build one bulk-generation entry. The buyer's phone and email are never
 * written (the format has no place for them).
 */
export function buildEwbBill(input: EwbBillInput): EwbBuildResult {
  const problems = new Set<EwayBillProblem>();
  if (!isEwayBillDocNumber(input.docNumber)) problems.add('doc_number_format');
  const fromPin = irpPin(input.seller.pin);
  const toPin = irpPin(input.buyer.pin);
  if (fromPin == null) problems.add('seller_pin');
  if (toPin == null) problems.add('buyer_pin');
  if (input.lines.length > EWAY_BILL_MAX_ITEMS) problems.add('too_many_items');
  for (const p of ewayBillTransportProblems(
    input.distanceKm,
    input.transport,
  )) {
    problems.add(p);
  }

  let total = ZERO();
  let cgst = ZERO();
  let sgst = ZERO();
  let igst = ZERO();
  let cess = ZERO();
  let goods = 0;
  let mainHsn: { hsn: string; value: Dec } | null = null;
  const items: EwbItem[] = input.lines.map((l, i) => {
    const hsn = irpHsn(l.hsn);
    if (!hsn) problems.add('hsn_missing');
    const service = hsn ? isServiceCode(hsn) : false;
    if (hsn && !service) {
      goods += 1;
      if (!mainHsn || l.taxableValue.greaterThan(mainHsn.value)) {
        mainHsn = { hsn, value: l.taxableValue };
      }
    }
    total = total.plus(l.taxableValue);
    cgst = cgst.plus(l.cgst);
    sgst = sgst.plus(l.sgst);
    igst = igst.plus(l.igst);
    cess = cess.plus(l.cess);
    const rate = Number(l.rate) || 0;
    const inter = l.igst.greaterThan(0);
    const intra = !inter && (l.cgst.greaterThan(0) || l.sgst.greaterThan(0));
    const name = ewbText(l.name, 100) || 'Item';
    return {
      itemNo: i + 1,
      productName: name,
      productDesc: name,
      hsnCode: hsn ?? '',
      quantity: r3(l.quantity > 0 ? l.quantity : 1),
      // UQC: `NOS` (numbers) for goods until the catalog carries a unit;
      // `OTH` for a service line.
      qtyUnit: service ? 'OTH' : 'NOS',
      taxableAmount: r2(l.taxableValue),
      sgstRate: intra ? rate / 2 : 0,
      cgstRate: intra ? rate / 2 : 0,
      igstRate: inter ? rate : 0,
      cessRate: 0,
      cessNonAdvol: 0,
    };
  });
  if (goods === 0 && input.lines.length > 0 && !problems.has('hsn_missing')) {
    problems.add('no_goods');
  }
  if (input.lines.length === 0) problems.add('no_goods');
  // CGST + SGST only within one state: a buyer registered elsewhere means
  // the invoice's tax and the bill's states can't agree on the portal.
  const charged = input.lines.some(
    (l) => l.cgst.greaterThan(0) || l.sgst.greaterThan(0),
  );
  if (
    charged &&
    stateNo(input.buyer.stateCode) !== stateNo(input.seller.stateCode)
  ) {
    problems.add('state_mismatch');
  }

  const other = input.otherCharges.isNegative() ? ZERO() : input.otherCharges;
  const sum = total.plus(cgst).plus(sgst).plus(igst).plus(cess);
  const roundOff = input.value.minus(sum).minus(other);
  if (roundOff.abs().greaterThan(1)) problems.add('totals_mismatch');

  const s = input.seller;
  const b = input.buyer;
  const bill: EwbBill = {
    userGstin: s.gstin,
    supplyType: 'O',
    subSupplyType: input.subSupplyType,
    subSupplyDesc: '',
    docType: input.docType,
    docNo: input.docNumber,
    docDate: irpDate(input.docDate),
    // 1 = regular (no bill-to/ship-to split yet).
    transType: 1,
    fromGstin: s.gstin,
    fromTrdName: ewbText(s.legalName, 100),
    fromAddr1: ewbText(s.address1, 120),
    fromAddr2: ewbText(s.address2, 120),
    fromPlace: ewbText(s.place, 50),
    fromPincode: fromPin ?? 0,
    fromStateCode: stateNo(s.stateCode),
    actualFromStateCode: stateNo(s.stateCode),
    toGstin: b.gstin,
    toTrdName: ewbText(b.legalName, 100),
    toAddr1: ewbText(b.address1, 120),
    toAddr2: ewbText(b.address2, 120),
    toPlace: ewbText(b.place, 50),
    toPincode: toPin ?? 0,
    toStateCode: stateNo(b.stateCode),
    actualToStateCode: stateNo(b.stateCode),
    totalValue: r2(total),
    cgstValue: r2(cgst),
    sgstValue: r2(sgst),
    igstValue: r2(igst),
    cessValue: r2(cess),
    TotNonAdvolVal: 0,
    // Untaxed charges and the paisa rounding: the parts add up to the value.
    OthValue: r2(input.value.minus(sum)),
    totInvValue: r2(input.value),
    ...transportFields(input.distanceKm, input.transport),
    mainHsnCode: (mainHsn as { hsn: string } | null)?.hsn ?? '',
    itemList: items,
  };
  const list = [...problems];
  return list.length ? { bill: null, problems: list } : { bill, problems: [] };
}

/** The bulk-generation file for some entries. */
export function ewbBulkFile(bills: EwbBill[]): EwbBulkFile {
  return { version: EWAY_BILL_SCHEMA_VERSION, billLists: bills };
}

// ── Part-B (vehicle update) ──────────────────────────────────────────────

export interface EwbVehicleUpdateInput {
  ewbNo: string;
  transport: EwayBillTransport;
  /** Where the vehicle starts (the consignor's place and state). */
  fromPlace: string | null;
  fromStateCode: string;
  reason: EwayBillPartBReason;
  remark?: string | null;
}

export type EwbVehicleUpdate = Record<string, string | number>;

export type EwbVehicleFile = {
  version: typeof EWAY_BILL_VEHICLE_SCHEMA_VERSION;
  userGstin: string;
  vehicleUpdts: EwbVehicleUpdate[];
};

/** One `vehicleUpdts` entry (Part-B of a bill that has its number). */
export function buildEwbVehicleUpdate(
  input: EwbVehicleUpdateInput,
): EwbVehicleUpdate {
  const t = input.transport;
  const vehicle = normalizeVehicleNumber(t.vehicleNo);
  return {
    ewbno: Number(input.ewbNo),
    transMode: Number(t.mode),
    vehicleType: vehicle ? (t.vehicleType ?? 'R') : '',
    vehicleNo: vehicle,
    docNo: ewbText(t.transDocNo, 16),
    docDate: t.transDocNo && t.transDocDate ? irpDate(t.transDocDate) : '',
    fromPlace: ewbText(input.fromPlace, 50) || 'NA',
    fromState: stateNo(input.fromStateCode),
    reason: Number(input.reason),
    // NIC: a remark is needed only for "others"; 25 characters.
    remark: ewbText(input.remark, 25),
  };
}

export function ewbVehicleFile(
  userGstin: string,
  updates: EwbVehicleUpdate[],
): EwbVehicleFile {
  return {
    version: EWAY_BILL_VEHICLE_SCHEMA_VERSION,
    userGstin,
    vehicleUpdts: updates,
  };
}

// ── The e-invoice's EwbDtls (irp channel) ────────────────────────────────

/**
 * The INV-01 `EwbDtls` for a supplier on e-invoicing: the IRP makes the
 * e-way bill with the IRN. Only what is set is written (the schema forbids
 * empty strings).
 */
export function irpEwbDetails(
  distanceKm: number,
  t: EwayBillTransport | null,
): Record<string, string | number> {
  const out: Record<string, string | number> = { Distance: distanceKm };
  if (!t) return out;
  const transporter = String(t.transporterId ?? '')
    .trim()
    .toUpperCase();
  if (transporter) out.TransId = transporter;
  const name = String(t.transporterName ?? '')
    .replace(/"/g, "'")
    .trim()
    .slice(0, 100);
  if (name.length >= 3) out.TransName = name;
  if (ewayBillHasPartB(t)) {
    out.TransMode = t.mode;
    const vehicle = normalizeVehicleNumber(t.vehicleNo);
    if (vehicle) {
      out.VehNo = vehicle;
      out.VehType = t.vehicleType ?? 'R';
    }
    const doc = ewbText(t.transDocNo, 15).replace(/[^A-Za-z0-9/-]/g, '');
    if (doc && t.transDocDate) {
      out.TransDocNo = doc;
      out.TransDocDt = irpDate(t.transDocDate);
    }
  }
  return out;
}
