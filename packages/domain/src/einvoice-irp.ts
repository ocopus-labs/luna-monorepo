/**
 * RX-24: e-invoice by manual bulk upload (retail-erp-plan, approved
 * 2026-10-25: no GSP for now).
 *
 * Luna writes the IRP bulk-upload JSON (the government e-invoice schema,
 * INV-01, version pinned below) for one GSTIN's B2B documents; the owner
 * uploads it on the IRP portal (einvoice1.gst.gov.in › e-Invoice › Bulk
 * Upload, or the offline bulk tool); the portal hands back the IRN,
 * acknowledgement and signed QR per document, and the owner imports that
 * file into Luna, which prints the signed QR on the invoice.
 *
 * These are the shared names: the API builds and reads the files, the web
 * screen and devices show the statuses.
 */

/**
 * The NIC e-invoice schema version Luna writes (`Version` of every
 * document). Pinned: the schema file vendored with the API
 * (`apps/api/src/modules/tax/einvoice/irp/schema/`) is this version, and a
 * payload test validates against it. Change both together.
 */
export const EINVOICE_SCHEMA_VERSION = "1.1" as const;

/** IRP document types (`DocDtls.Typ`). */
export const EINVOICE_DOC_TYPES = ["INV", "CRN", "DBN"] as const;
export type EinvoiceDocType = (typeof EINVOICE_DOC_TYPES)[number];

/**
 * What a Luna document is. `order` (a B2B tax invoice) and `refund` (its
 * credit note) exist today; `debit_note` (lane A, RX-06) and `transfer`
 * (an inter-GSTIN transfer invoice, RX-11) plug into the same table when
 * those documents ship.
 */
export const EINVOICE_SOURCE_KINDS = [
  "order",
  "refund",
  "debit_note",
  "transfer",
  "transfer_credit_note",
] as const;
export type EinvoiceSourceKind = (typeof EINVOICE_SOURCE_KINDS)[number];

/** The IRP document type of each Luna document kind. */
export const EINVOICE_DOC_TYPE_OF: Record<EinvoiceSourceKind, EinvoiceDocType> = {
  order: "INV",
  refund: "CRN",
  debit_note: "DBN",
  transfer: "INV",
  // RX-11: the credit note the source issues for pieces that never arrived.
  transfer_credit_note: "CRN",
};

/**
 * `einvoice_documents.status`:
 * - `exported`: in a bulk file the owner downloaded, no IRN yet;
 * - `generated`: the IRP issued the IRN (imported, pasted, or a GSP);
 * - `failed`: the portal refused it (its reason is kept);
 * - `cancel_requested`: the owner asked to cancel it (within 24 h);
 * - `cancelled`: the portal's cancellation was imported.
 * A document never exported has no row (it is "pending").
 */
export const EINVOICE_DOCUMENT_STATUSES = [
  "exported",
  "generated",
  "failed",
  "cancel_requested",
  "cancelled",
] as const;
export type EinvoiceDocumentStatus = (typeof EINVOICE_DOCUMENT_STATUSES)[number];

/** How the IRN reached Luna. */
export const EINVOICE_ORIGINS = ["bulk_import", "manual", "gsp"] as const;
export type EinvoiceOrigin = (typeof EINVOICE_ORIGINS)[number];

/** The IRP allows cancelling an IRN within 24 hours of its acknowledgement. */
export const EINVOICE_CANCEL_WINDOW_HOURS = 24;

/** IRP cancellation reason codes (`CnlRsn`). */
export const EINVOICE_CANCEL_REASONS = {
  "1": "duplicate",
  "2": "data_entry_mistake",
  "3": "order_cancelled",
  "4": "other",
} as const;
export type EinvoiceCancelReasonCode = keyof typeof EINVOICE_CANCEL_REASONS;

/** Documents per bulk file (the export takes the oldest first). */
export const EINVOICE_BULK_FILE_MAX_DOCS = 100;

/** Days one export or pending list may span. */
export const EINVOICE_RANGE_MAX_DAYS = 92;

/** The import file size cap (a 100-document response with signed JWTs fits well under it). */
export const EINVOICE_IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Why a document can't go in the bulk file yet. The screen says what to
 * fix: the seller's address/PIN (Settings › Business), the buyer's
 * address/PIN/name (the customer), an HSN, or a number the IRP refuses.
 */
export const EINVOICE_PROBLEMS = [
  "seller_address",
  "seller_pin",
  "seller_state",
  "buyer_name",
  "buyer_address",
  "buyer_pin",
  "doc_number_format",
  "hsn_missing",
  "no_lines",
  "totals_mismatch",
  "credit_note_lines",
] as const;
export type EinvoiceProblem = (typeof EINVOICE_PROBLEMS)[number];

/** Per-row outcome of an import. */
export const EINVOICE_IMPORT_OUTCOMES = [
  "generated",
  "unchanged",
  "cancelled",
  "failed",
  "error",
] as const;
export type EinvoiceImportOutcome = (typeof EINVOICE_IMPORT_OUTCOMES)[number];

/** Why an import row didn't apply. */
export const EINVOICE_IMPORT_ROW_ERRORS = [
  "not_found",
  "gstin_mismatch",
  "irn_invalid",
  "irn_conflict",
  "ambiguous",
  "missing_fields",
  "value_mismatch",
  "qr_mismatch",
  /** QA-F3: a cancellation only a manager may make (not marked for cancellation). */
  "cancel_not_requested",
] as const;
export type EinvoiceImportRowError = (typeof EINVOICE_IMPORT_ROW_ERRORS)[number];

/** True when `irn` is a 64-character hexadecimal IRN. */
export function isEinvoiceIrn(irn: string | null | undefined): boolean {
  return typeof irn === "string" && /^[0-9a-f]{64}$/i.test(irn.trim());
}

/**
 * True while an IRN acknowledged at `ackAt` can still be cancelled on the
 * portal (24 hours, inclusive of the last second).
 */
export function einvoiceCancellable(
  ackAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!ackAt) return false;
  const t = (ackAt instanceof Date ? ackAt : new Date(ackAt)).getTime();
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t <= EINVOICE_CANCEL_WINDOW_HOURS * 3600_000;
}

/**
 * The IRP's document number rule (`DocDtls.No`): 1–16 characters, letters,
 * digits, `/` and `-`, not starting with `0`, `/` or `-`.
 */
export function isIrpDocNumber(no: string): boolean {
  return /^[a-zA-Z1-9][a-zA-Z0-9/-]{0,15}$/.test(no);
}
