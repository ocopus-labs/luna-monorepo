/**
 * RX-25: e-way bill by manual bulk upload (retail-erp-plan, approved
 * 2026-10-25: no GSP for now).
 *
 * Luna writes the e-way bill portal's bulk-generation JSON (NIC "EWB JSON
 * attributes", version pinned below) for one GSTIN's documents that move
 * goods above the state's threshold; the owner uploads it on
 * ewaybillgst.gov.in › e-Waybill › Generate Bulk; the portal hands back the
 * e-way bill number, date and validity per document, and the owner imports
 * that result into Luna, which prints the number on the invoice. A vehicle
 * change (Part-B) goes back the same way: Luna writes the portal's bulk
 * vehicle-update JSON.
 *
 * A supplier on e-invoicing can't make an e-way bill for a B2B tax invoice
 * on the e-way bill portal (NIC: those go "along with the IRN generation or
 * with reference to the IRN"). For them the transport details ride in the
 * e-invoice bulk file (`EwbDtls`, RX-24), and the e-way bill number comes
 * back with the IRN: the `irp` channel.
 *
 * Shared names: the API builds and reads the files, the web screen shows
 * the statuses.
 */

/**
 * The NIC e-way bill bulk-generation JSON version Luna writes (`version` of
 * the file). Pinned: the schema vendored with the API
 * (`apps/api/src/modules/tax/eway-bill/ewb/schema/`) is this version, and a
 * payload test validates every file against it. Change both together.
 */
export const EWAY_BILL_SCHEMA_VERSION = "1.0.0621" as const;

/** The portal's bulk vehicle-update (Part-B) JSON version, pinned the same way. */
export const EWAY_BILL_VEHICLE_SCHEMA_VERSION = "1.0.0621" as const;

/** E-way bill document types (`docType`). */
export const EWAY_BILL_DOC_TYPES = ["INV", "BIL", "CHL", "OTH"] as const;
export type EwayBillDocType = (typeof EWAY_BILL_DOC_TYPES)[number];

/**
 * What a Luna document is. `order` (a tax invoice) exists today. `transfer`
 * (a branch transfer's delivery challan, or an inter-GSTIN transfer
 * invoice; lane S, RX-09/RX-11) plugs into the same table and file when
 * transfers ship.
 */
export const EWAY_BILL_SOURCE_KINDS = ["order", "transfer"] as const;
export type EwayBillSourceKind = (typeof EWAY_BILL_SOURCE_KINDS)[number];

/** NIC sub-supply types Luna writes (`subSupplyType`, outward). */
export const EWAY_BILL_SUB_SUPPLY = {
  supply: 1,
  /** A same-GSTIN branch transfer on a delivery challan. */
  ownUse: 5,
} as const;

/**
 * `eway_bill_documents.status` (a document with no row is "pending"):
 * - `draft`: its transport details are saved, not in a file yet;
 * - `exported`: in a bulk file the owner downloaded, no number yet;
 * - `generated`: the portal issued the e-way bill number;
 * - `failed`: the portal refused it (its reason is kept);
 * - `cancel_requested`: the owner asked to cancel it (within 24 h);
 * - `cancelled`: the portal's cancellation was imported or confirmed.
 */
export const EWAY_BILL_DOCUMENT_STATUSES = [
  "draft",
  "exported",
  "generated",
  "failed",
  "cancel_requested",
  "cancelled",
] as const;
export type EwayBillDocumentStatus =
  (typeof EWAY_BILL_DOCUMENT_STATUSES)[number];

/**
 * Where Part-A goes: `ewb_portal` (the bulk JSON on ewaybillgst.gov.in) or
 * `irp` (with the IRN, for a supplier on e-invoicing).
 */
export const EWAY_BILL_CHANNELS = ["ewb_portal", "irp"] as const;
export type EwayBillChannel = (typeof EWAY_BILL_CHANNELS)[number];

/** How the e-way bill number reached Luna. */
export const EWAY_BILL_ORIGINS = ["bulk_import", "irp_import", "manual", "gsp"] as const;
export type EwayBillOrigin = (typeof EWAY_BILL_ORIGINS)[number];

/** NIC transport modes (`transMode`). */
export const EWAY_BILL_TRANSPORT_MODES = {
  "1": "road",
  "2": "rail",
  "3": "air",
  "4": "ship",
} as const;
export type EwayBillTransportMode = keyof typeof EWAY_BILL_TRANSPORT_MODES;

/** `R` regular, `O` over-dimensional cargo. */
export const EWAY_BILL_VEHICLE_TYPES = ["R", "O"] as const;
export type EwayBillVehicleType = (typeof EWAY_BILL_VEHICLE_TYPES)[number];

/** Reasons for a Part-B (vehicle) update (`reason` in the vehicle-update file). */
export const EWAY_BILL_PART_B_REASONS = {
  "1": "break_down",
  "2": "transhipment",
  "3": "others",
  "4": "first_time",
} as const;
export type EwayBillPartBReason = keyof typeof EWAY_BILL_PART_B_REASONS;

/** E-way bill cancellation reasons (`cancelRsnCode`). */
export const EWAY_BILL_CANCEL_REASONS = {
  "1": "duplicate",
  "2": "order_cancelled",
  "3": "data_entry_mistake",
  "4": "others",
} as const;
export type EwayBillCancelReasonCode = keyof typeof EWAY_BILL_CANCEL_REASONS;

/** The portal cancels an e-way bill only within 24 hours of its generation. */
export const EWAY_BILL_CANCEL_WINDOW_HOURS = 24;

/** NIC: the distance can't exceed 4,000 km. */
export const EWAY_BILL_MAX_DISTANCE_KM = 4000;

/** NIC: at most 250 items on one e-way bill. */
export const EWAY_BILL_MAX_ITEMS = 250;

/** Documents per bulk file (the export takes the oldest first). */
export const EWAY_BILL_BULK_FILE_MAX_DOCS = 100;

/** Days one list or export may span. */
export const EWAY_BILL_RANGE_MAX_DAYS = 92;

/** The import file size cap. */
export const EWAY_BILL_IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/** Rule 138(1): an inter-state movement needs an e-way bill above ₹50,000. */
export const EWAY_BILL_INTER_STATE_THRESHOLD = 50_000;

/**
 * One state's own rule for intra-state movement (Rule 138(14)(d) lets each
 * state set it). `limit` null = no e-way bill within the state. `scope`
 * `notified_goods`: only for goods the state notified, which Luna can't
 * tell, so Luna doesn't require one and says to check.
 * `exemptHsnChapters`: goods of these HSN chapters never count.
 */
export interface EwayBillIntraStateRule {
  limit: number | null;
  scope: "all" | "notified_goods";
  exemptHsnChapters?: readonly string[];
  note?: string;
}

/** Textiles, yarn, fabric and garments (HSN chapters 50–63). */
const TEXTILE_CHAPTERS = [
  "50", "51", "52", "53", "54", "55", "56", "57", "58", "59", "60", "61", "62", "63",
] as const;

/**
 * State-wise intra-state thresholds by GST state code, as published on
 * 2026-10-25 (https://cleartax.in/s/state-wise-threshold-limits-e-way-bills ,
 * https://busy.in/gst/state-wise-threshold-limits-for-e-way-bills/). A state
 * or UT not listed follows the central ₹50,000. Review when a state
 * notifies a change; the screen shows the rule it applied.
 */
export const EWAY_BILL_INTRA_STATE_RULES: Readonly<
  Record<string, EwayBillIntraStateRule>
> = {
  "01": { limit: null, scope: "all", note: "Jammu and Kashmir: not required within the UT" },
  "07": { limit: 100_000, scope: "all", note: "Delhi: above ₹1,00,000" },
  "08": {
    limit: 100_000,
    scope: "all",
    note: "Rajasthan: above ₹1,00,000 (₹2,00,000 within one city)",
  },
  "03": { limit: 100_000, scope: "all", note: "Punjab: above ₹1,00,000" },
  "10": { limit: 100_000, scope: "all", note: "Bihar: above ₹1,00,000" },
  "20": { limit: 100_000, scope: "all", note: "Jharkhand: above ₹1,00,000" },
  "22": {
    limit: 50_000,
    scope: "notified_goods",
    note: "Chhattisgarh: only for 15 notified goods",
  },
  "23": { limit: 100_000, scope: "all", note: "Madhya Pradesh: above ₹1,00,000" },
  "24": {
    limit: 50_000,
    scope: "all",
    exemptHsnChapters: TEXTILE_CHAPTERS,
    note: "Gujarat: textiles and garments (HSN 50–63) exempt within the state",
  },
  "27": { limit: 100_000, scope: "all", note: "Maharashtra: above ₹1,00,000" },
  "30": { limit: 50_000, scope: "notified_goods", note: "Goa: only for 22 listed goods" },
  "32": { limit: null, scope: "all", note: "Kerala: not required within the state (except gold)" },
  "33": { limit: 100_000, scope: "all", note: "Tamil Nadu: above ₹1,00,000" },
};

/** The central default for a state or UT without its own rule. */
const DEFAULT_INTRA: EwayBillIntraStateRule = { limit: 50_000, scope: "all" };

const pad2 = (code: string | number) =>
  String(code ?? "").trim().padStart(2, "0");

/** The intra-state rule of state `code` (`27`, `7` or `07`). */
export function ewayBillIntraStateRule(code: string | number): EwayBillIntraStateRule {
  return EWAY_BILL_INTRA_STATE_RULES[pad2(code)] ?? DEFAULT_INTRA;
}

/** One invoice line as the threshold sees it. */
export interface EwayBillValueLine {
  hsn: string | null;
  /** Taxable value plus every tax head, rupees. */
  value: number;
  /** Nil-rated or exempt goods (no GST on the line): never counted (Rule 138). */
  exempt?: boolean;
  /**
   * A charge that is part of the goods' value though coded as a service
   * (the delivery fee the supplier bills: incidental, s.15(2)(c)): counted.
   */
  incidental?: boolean;
}

export interface EwayBillRequirement {
  required: boolean;
  interState: boolean;
  /** The threshold applied (null: none within this state). */
  threshold: number | null;
  /**
   * The consignment value that counted: goods with tax, incidental charges
   * and rounding; exempt goods, services and exempt chapters out.
   */
  consignmentValue: number;
  /** The state allows it only for notified goods: worth checking. */
  checkNotifiedGoods: boolean;
  note: string | null;
}

/** SAC (chapter 99) is a service: not goods, never moved. */
export const isServiceCode = (hsn: string | null | undefined): boolean =>
  String(hsn ?? "").trim().startsWith("99");

/**
 * Does moving these lines from state `from` to state `to` need an e-way
 * bill? Rule 138: the consignment value (the s.15 value of the goods with
 * tax, without exempt supplies) must *exceed* the threshold. Services don't
 * count; incidental charges the supplier bills (a delivery fee, untaxed
 * `extra` charges, the invoice rounding) do, once the invoice moves any
 * goods. Inter-state: ₹50,000. Intra-state: the state's own rule.
 */
export function ewayBillRequirement(
  lines: readonly EwayBillValueLine[],
  from: string | number,
  to: string | number,
  extra = 0,
): EwayBillRequirement {
  const interState = pad2(from) !== pad2(to);
  const rule = interState
    ? { limit: EWAY_BILL_INTER_STATE_THRESHOLD, scope: "all" as const }
    : ewayBillIntraStateRule(from);
  const exempt = new Set(
    interState ? [] : ((rule as EwayBillIntraStateRule).exemptHsnChapters ?? []),
  );
  let paise = 0;
  let goods = false;
  for (const l of lines) {
    const hsn = String(l.hsn ?? "").trim();
    const p = Math.round((Number(l.value) || 0) * 100);
    if (l.incidental) {
      paise += p;
      continue;
    }
    if (isServiceCode(hsn) || l.exempt) continue;
    if (exempt.has(hsn.slice(0, 2))) continue;
    goods = true;
    paise += p;
  }
  if (!goods) paise = 0;
  else paise += Math.round((Number(extra) || 0) * 100);
  const value = paise / 100;
  const limit = rule.limit;
  const notified = rule.scope === "notified_goods";
  return {
    required: limit != null && !notified && paise > limit * 100,
    interState,
    threshold: limit,
    consignmentValue: value,
    checkNotifiedGoods: notified && limit != null && paise > limit * 100,
    note: interState ? null : ((rule as EwayBillIntraStateRule).note ?? null),
  };
}

/**
 * Days an e-way bill is valid (Rule 138(10)): regular cargo one day for
 * every 200 km or part of it; over-dimensional cargo one day for every
 * 20 km or part of it. At least one day.
 */
export function ewayBillValidityDays(
  distanceKm: number,
  vehicleType: EwayBillVehicleType = "R",
): number {
  const km = Math.max(0, Math.ceil(Number(distanceKm) || 0));
  const per = vehicleType === "O" ? 20 : 200;
  return Math.max(1, Math.ceil(km / per));
}

/**
 * When an e-way bill generated at `generatedAt` expires: the validity
 * counts from generation and each day ends at midnight of the day after
 * (Rule 138(10), as amended), so the last instant is 23:59:59 India time
 * `days` calendar days after the day it was generated.
 */
export function ewayBillValidUntil(
  generatedAt: Date,
  distanceKm: number,
  vehicleType: EwayBillVehicleType = "R",
): Date {
  const days = ewayBillValidityDays(distanceKm, vehicleType);
  const ist = new Date(generatedAt.getTime() + 330 * 60_000);
  const end = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate() + days,
    23,
    59,
    59,
  );
  return new Date(end - 330 * 60_000);
}

/** True while an e-way bill generated at `at` can still be cancelled. */
export function ewayBillCancellable(
  at: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!at) return false;
  const t = (at instanceof Date ? at : new Date(at)).getTime();
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t <= EWAY_BILL_CANCEL_WINDOW_HOURS * 3600_000;
}

/** A 12-digit e-way bill number. */
export function isEwayBillNumber(no: string | number | null | undefined): boolean {
  return /^\d{12}$/.test(String(no ?? "").replace(/\s+/g, ""));
}

/** `KA 12 AB 1234` → `KA12AB1234`. */
export function normalizeVehicleNumber(no: string | null | undefined): string {
  return String(no ?? "").toUpperCase().replace(/[\s-]+/g, "");
}

/**
 * The vehicle number formats the portal accepts: `KA12KA1234`, `KA12K1234`,
 * `KA123456`, `KAR1234`, `KA123K1234`, `KA12KAR1234`, defence `DF…`,
 * temporary `TM…`, Bhutan `BP…`, Nepal `NP…`, and Bharat series `22BH1234AA`.
 */
export function isVehicleNumber(no: string | null | undefined): boolean {
  const v = normalizeVehicleNumber(no);
  return (
    /^[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{4}$/.test(v) ||
    /^[A-Z]{2}\d{6}$/.test(v) ||
    /^[A-Z]{3}\d{4}$/.test(v) ||
    /^[A-Z]{2}\d{3}[A-Z]\d{4}$/.test(v) ||
    /^(DF|TM|BP|NP)[A-Z0-9]{6,8}$/.test(v) ||
    /^\d{2}BH\d{4}[A-Z]{1,2}$/.test(v)
  );
}

/** A transporter's 15-character GSTIN or TRANSIN. */
export function isTransporterId(id: string | null | undefined): boolean {
  return /^\d{2}[0-9A-Z]{13}$/.test(String(id ?? "").toUpperCase().trim());
}

/** Transport details (Part-B and the transporter) as Luna keeps them. */
export interface EwayBillTransport {
  mode: EwayBillTransportMode;
  vehicleNo?: string | null;
  vehicleType?: EwayBillVehicleType | null;
  transporterId?: string | null;
  transporterName?: string | null;
  transDocNo?: string | null;
  /** `YYYY-MM-DD`. */
  transDocDate?: string | null;
}

/** Why transport details can't go to the portal yet. */
export const EWAY_BILL_TRANSPORT_PROBLEMS = [
  "distance_missing",
  "distance_too_far",
  "transport_missing",
  "vehicle_invalid",
  "transporter_invalid",
  "trans_doc_missing",
] as const;
export type EwayBillTransportProblem =
  (typeof EWAY_BILL_TRANSPORT_PROBLEMS)[number];

/**
 * Check transport details against the portal's rules: a distance of 1 to
 * 4,000 km (0 lets the portal compute it), road needs a vehicle or a
 * transporter (Part-A only), rail/air need the transport document, ship
 * either.
 */
export function ewayBillTransportProblems(
  distanceKm: number | null | undefined,
  t: EwayBillTransport | null | undefined,
): EwayBillTransportProblem[] {
  const out: EwayBillTransportProblem[] = [];
  if (distanceKm == null || !Number.isInteger(distanceKm) || distanceKm < 0) {
    out.push("distance_missing");
  } else if (distanceKm > EWAY_BILL_MAX_DISTANCE_KM) out.push("distance_too_far");
  if (!t) {
    out.push("transport_missing");
    return out;
  }
  const vehicle = normalizeVehicleNumber(t.vehicleNo);
  const transporter = String(t.transporterId ?? "").trim();
  const doc = String(t.transDocNo ?? "").trim();
  if (vehicle && !isVehicleNumber(vehicle)) out.push("vehicle_invalid");
  if (transporter && !isTransporterId(transporter)) out.push("transporter_invalid");
  if (t.mode === "1" && !vehicle && !transporter) out.push("transport_missing");
  if ((t.mode === "2" || t.mode === "3") && (!doc || !t.transDocDate)) {
    out.push("trans_doc_missing");
  }
  if (t.mode === "4" && !vehicle && (!doc || !t.transDocDate) && !transporter) {
    out.push("transport_missing");
  }
  return out;
}

/** True when the details carry Part-B (a vehicle, or a transport document). */
export function ewayBillHasPartB(t: EwayBillTransport | null | undefined): boolean {
  if (!t) return false;
  return !!normalizeVehicleNumber(t.vehicleNo) || !!String(t.transDocNo ?? "").trim();
}

/**
 * Why a document can't go in the bulk file yet: the seller's or buyer's
 * PIN (the portal's only mandatory address field), a number the portal
 * refuses, an HSN, no goods line, too many items, the totals, CGST + SGST
 * charged to a buyer registered in another state (the portal takes
 * CGST/SGST only within one state), or the transport details.
 */
export const EWAY_BILL_PROBLEMS = [
  "seller_pin",
  "buyer_pin",
  "doc_number_format",
  "hsn_missing",
  "no_goods",
  "too_many_items",
  "totals_mismatch",
  "state_mismatch",
  ...EWAY_BILL_TRANSPORT_PROBLEMS,
] as const;
export type EwayBillProblem = (typeof EWAY_BILL_PROBLEMS)[number];

/** Per-row outcome of an import. */
export const EWAY_BILL_IMPORT_OUTCOMES = [
  "generated",
  "updated",
  "unchanged",
  "cancelled",
  "failed",
  "error",
] as const;
export type EwayBillImportOutcome = (typeof EWAY_BILL_IMPORT_OUTCOMES)[number];

/** Why an import row didn't apply. */
export const EWAY_BILL_IMPORT_ROW_ERRORS = [
  "not_found",
  "gstin_mismatch",
  "ewb_invalid",
  "ewb_conflict",
  "ambiguous",
  "missing_fields",
  "value_mismatch",
  /** QA-F3: a cancellation only a manager may make (not marked for cancellation). */
  "cancel_not_requested",
] as const;
export type EwayBillImportRowError = (typeof EWAY_BILL_IMPORT_ROW_ERRORS)[number];

/** The portal's document number rule: 1–16 letters, digits, `/`, `-` and `.`. */
export function isEwayBillDocNumber(no: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9/.-]{0,15}$/.test(no);
}
