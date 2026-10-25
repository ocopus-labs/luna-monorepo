# E-invoice by manual bulk upload (RX-24)

User decision 2026-10-25 (retail-erp-plan, approved): **no GSP for now**. Luna writes the IRP bulk-upload file; the owner uploads it on the e-invoice portal and brings the portal's response back. A GSP can be plugged in later behind `EINVOICE_IRP_PROVIDER` (`apps/api/src/modules/tax/einvoice/irp/irp-provider.ts`); the table, statuses and printing stay.

## Flow (Finance › GST › E-invoice, MANAGER+, feature `einvoice`)

1. **Documents** (`GET …/tax/einvoice/bulk/documents?from&to`): the B2B tax invoices (an order with an invoice number whose customer has a valid GSTIN; app orders under s.9(5) excluded) and their credit notes in the range, for **every outlet on the caller's GSTIN that the caller owns or manages** (`sameGstinBusinesses`, then the caller's own active MANAGER+ membership). Each row has its status and what blocks it (seller/buyer address or PIN, HSN, document number format, totals). No buyer names or GSTINs on screen.
2. **Export** (`POST …/bulk/export`): the IRP bulk JSON, an array of NIC INV-01 documents, schema version **1.1** (`EINVOICE_SCHEMA_VERSION`), up to 100 ready documents per file, oldest first. Each becomes `exported` in `einvoice_documents` with its payload encrypted.
3. The owner uploads the file on **einvoice1.gst.gov.in › e-Invoice › Bulk Upload** (or converts it with the offline tool) and downloads the result.
4. **Import** (`POST …/bulk/import`, multipart `file`, ≤ 5 MB): see formats below. Each row matches a document of the caller's GSTIN by IRN, else number + type (+ date); the IRN, acknowledgement and signed QR / signed invoice are stored (encrypted), the order's `einvoice_status` becomes `generated` (TAX-3 stops flagging it) and the invoice prints the signed QR. Re-importing the same file reports `unchanged` and writes nothing. Refusals become `failed` with the portal's reason; cancellations become `cancelled`.
5. **Cancel** within 24 h of the acknowledgement (`POST …/documents/:id/cancel`, reason 1–4 + remark): the document becomes `cancel_requested`; `GET …/bulk/cancel-list` gives the IRP cancel body (`Irn`, `CnlRsn`, `CnlRem`) per IRN; the owner cancels on the portal and imports the cancellation (`Irn` + `CancelDate`, or `Status: CNL`) → `cancelled`. After 24 h: 409 `EINVOICE_CANCEL_WINDOW_CLOSED` (issue a credit note).
6. **Manual IRN** (`POST …/irn/:orderId`, TAX-3's paste, kept; ACCOUNTANT too): one IRN (+ ack no/date, signed QR) on the same table, origin `manual`.

## Payload mapping (to the paisa)

- One item per tax breakdown line (TAX-1/TAX-2): `AssAmt` = the line's taxable value (after discounts, service charge allocated); `CgstAmt`/`SgstAmt`/`IgstAmt` = the line's own heads; any other head = `CesAmt`. `UnitPrice` = `AssAmt / Qty` (3 dp), `TotAmt` = `AssAmt`, `Discount` 0 (the discount is already inside the taxable value).
- HSN from the line's tax code, else the business default (SAC 996331 for food service); SAC (chapter 99) = `IsServc: Y`, no unit; goods use UQC `NOS` until the catalog carries a unit.
- Place of supply: where the tax went (IGST = the buyer's state, CGST + SGST = the supplier's).
- An untaxed delivery fee is `OthChrg`; a taxed one is its own service line. What is left between the document's value and the sum (paisa rounding) is `RndOffAmt`; `TotInvVal` is always the invoice total (or the credit note value). A gap over ₹1 holds the document back (`totals_mismatch`).
- Credit notes (`CRN`): the invoice's lines scaled to the note (`creditNoteFor`: pro-rata, or a line return's own taxable value and tax), rounded per line with the remainder on the last, plus `RefDtls.PrecDocDtls` (the original invoice). Quantities stay the invoice's.
- The buyer's phone and email are never written.
- Debit notes (`DBN`, lane A RX-06) and inter-GSTIN transfer invoices (RX-11) plug in as `source_kind` `debit_note` / `transfer` when those documents exist.

## Response formats read

- **JSON**: the IRN response the IRP issues per document (`AckNo`, `AckDt`, `Irn`, `SignedInvoice`, `SignedQRCode`, `Status`), as one object, an array, a wrapper (`results`/`data`/`Data`/`documents`), or the API's `{ Status, Data: "<json string>" }`; refusals (`ErrorDetails`/`ErrorMessage` with `DocDtls`); cancellations (`Irn`, `CancelDate`).
- **CSV / XLSX**: the portal's downloadable bulk result. The header row is found among the first 15 rows and matched by name, ignoring case and punctuation (`Ack No`, `Acknowledgement No.`, `IRN`, `Doc No`, `Document Type`, `Document Date`, `Signed QR Code`, `Status`, `Error Message`, …), so a renamed or reordered column still reads. The exact column titles of the portal's sheet are not published; the aliases cover the API field names and the common titles.
- Whatever a row lacks (document number, type, date, supplier GSTIN, IRN, value) is read from its signed QR / signed invoice JWT payload. **The NIC signature is not verified** (no NIC certificate is pinned): a row only applies to a document of the caller's own GSTIN that matches number, type and date, and an IRN issued for another value is refused (`value_mismatch`).
- Dates are India time (`2026-10-25 15:18:00`, `25/10/2026 03:18:00 PM`).

## Schema

`apps/api/src/modules/tax/einvoice/irp/schema/` vendors the NIC schema text verbatim from the IRP sandbox's Generate IRN page (`einv-apisandbox.nic.in/version1.03/generate-irn.html`), with NIC's sample document and IRN response. The published text is not valid JSON Schema as is (trailing commas, raw tabs in strings, fields at the top level, `[ {…} ]` arrays, `"String"` types, `(?i)` patterns, a misplaced `required`); `nic-schema.ts` repairs exactly those and the payload tests validate every document against the result (Ajv, `unicodeRegExp: false`).

## Storage and privacy

`einvoice_documents` (migration `20261221400000_rx24_einvoice_documents`): one row per document once exported or given an IRN. `payload`, `signed_invoice`, `signed_qr_code` hold the buyer's name, address and GSTIN and are field-encrypted (`sealText`; uploaded values always encrypted as untrusted). IRN and ack no stay readable (printed on the invoice, matched on import). The rows are statutory invoice records (CGST Rule 46 term) and are not swept. Logs carry counts and ids only; audit rows carry document/order ids only.

## Not done here

- GSP/ASP live registration (the provider interface is the seam).
- NIC signature verification of imported signed QR / invoice.
- Per-item UQC (catalog unit), batch/serial details. The e-way bill part (`EwbDtls`) is written by RX-25 when the invoice has saved transport details (`docs/tax/eway-bill-bulk.md`).
- A QR in the full-raster print path (`encodeRaster`): the IRN still prints as text; the normal and hybrid paths print the QR with the printer's QR command.
