# GSTR-1 per GSTIN (RX-26)

Luna prepares GSTR-1; the CA reviews and files it (retail-erp-plan, APPROVED note: no GSP). Finance › GST › GSTR-1 shows one month for the business's GSTIN and downloads the JSON the GST portal's "Prepare offline → Upload" takes.

## Routes

| Route | What | Who |
|---|---|---|
| `GET /business/:id/tax/gstr1?period=YYYY-MM` | Summary: section totals, Table 13 rows, problems, the check against the GST summary, outlets in/out. No buyer, no buyer GSTIN. | GST report roles (MANAGER+, ACCOUNTANT) |
| `GET /business/:id/tax/gstr1/file?period=YYYY-MM` | The file (`GSTR1_<gstin>_<MMYYYY>.json`), `no-store`, one `finance.gstr1.export` audit row (counts only). | same |

Never plan- or feature-gated (§8 Q8). 409 `GSTR1_NO_GSTIN` without GST on and a valid GSTIN; 400 `GSTR1_PERIOD_INVALID`.

## Schema (pinned)

- GSTN "GSTR1 – Save GSTR1 data" **v4.1** (developer.gst.gov.in, published 04-02-2025), the shape the official **GST Offline Tool 3.2.4** writes. Vendored verbatim in `apps/api/src/modules/tax/gstr1/schema/gstn-gstr1-save-v4.1-schema.json` (published bytes are CRLF, sha256 `db2c0313…3457`; the repo stores LF and the spec checks the hash of the CRLF form).
- Header `version: "GST3.2.4"`, `hash: "hash"` (as the tool writes).
- Tests validate every file with Ajv (`multipleOfPrecision: 9` for `multipleOf: 0.01` over binary floats).
- v5.0 (published 23-02-2026) is the API save schema (`doc_det_new`, string `doc_num`); the offline tool still writes v4.1. Move when the tool does.

Sources: GSTN developer portal (via the copy in `github.com/SureshKumarMuvvala/india-gst-kit` `sources/gstr1/`, hashes matching its README), offline tool release notes (3.1.6: 6-digit HSN above ₹5 cr AATO; 3.2.2: HSN split B2B/B2C; 3.2.1: B2CL ₹1 lakh from Aug 2024).

## Scope (tenant isolation)

The acting business plus `sameGstinBusinesses` siblings (same owner, or the same franchise company) where the caller is the owner or an active member with a GST report role. Others on the GSTIN are counted (`outletsNotIncluded`), never named. Cross-outlet reads run in `TenantContext.runCrossTenant`, every query filtered on those ids. Each outlet's month is in its own time zone.

## Money

The same loaders as the GST summary (`loadReturnInvoices`, `creditNoteWhere`/`creditNoteFor`), with each outlet's time zone and currency read as `businessFinanceContext` reads them (invalid zone → UTC), so the rows are the summary's. `reconciliation` runs the summary's own fold (`buildGstReturn`) over those rows per outlet, sums it and compares taxable value, IGST and total tax with GSTR-1's net; a mismatch is the blocking problem `reconciliation_mismatch` and the screen says so.

- **Items**: an invoice's tax breakdown lines grouped by rate; each head is the invoice's own head total re-split over its lines, so sections add up to the summary exactly (a paisa of a head may move between rates when a stored breakdown's line heads don't add up to its totals). A legacy row with tax but no component split is split CGST/SGST in halves (`tax_split_derived`, a warning; its credit notes likewise).
- **B2B (4A)**: buyer with a valid GSTIN. POS = buyer's state when IGST, else the supplier's. `irn`/`irngendate`/`srctyp: "e-Invoice"` for invoices and notes the IRP acknowledged (RX-24, `generated`).
- **B2CL (5)**: inter-state, no GSTIN, value > ₹1 lakh. **B2CS (7)**: the rest, per supply type, POS and rate.
- **Credit notes**: in the month they were issued (refund date). Against a B2B invoice → CDNR; against a B2CL invoice → CDNUR (`typ: B2CL`); against a B2CS invoice → reduces that B2CS row (negative values allowed by the schema). Line returns (ORD-4/RX-19) credit only the returned lines; a line-return note whose return row is missing is split pro-rata instead of being dropped; a return settled over several tenders (one note per refund) counts its units once in Table 12. Classification uses the buyer's GSTIN as stored today (as the summary does), so a buyer who registers between the invoice and the note moves the note to CDNR.
- **Table 12 (HSN)**: B2B tab = B2B invoices − CDNR; B2C tab = the rest; per HSN, rate and UQC, net of credit notes. SAC (`99…`) is `uqc: NA`, qty 0; goods `NOS` with line quantities (a pro-rata note returns no units). Minimum digits: 4 when Settings › Tax AATO band is "under ₹5 cr", else 6 (unset = 6). Shorter or missing codes are blocking problems; a line without a code is left out of Table 12.
- **Table 14(b)** (`supeco.paytx`): 9(5) app orders net of their refunds, per operator GSTIN, value only, taxes 0. **CA to confirm** (as AG-04).
- **Table 13** (`doc_issue.doc_det`): every number issued in the month by issue date, per series nature (1 invoices, 5 credit notes; 4 debit notes and 12 delivery challans when RX-06/RX-09 land; RX-11 transfer invoices go under 1). One row per number head (outlet prefix). `totnum = to − from + 1`; `cancel` = deleted/cancelled orders, IRN-cancelled invoices, non-completed credit notes, plus gaps (shown apart as `missing`; **CA to confirm** gaps as cancelled).

## Problems

Blocking: `hsn_missing`, `hsn_too_short`, `number_missing`, `number_too_long` (> 16 characters, sections and Table 13), `place_of_supply_unknown` (inter-state B2C: Luna doesn't record the guest's state; the supplier state is written and the CA fixes it in the tool), `operator_gstin_missing`, `number_duplicate` (one number from two outlets), `invoice_date_outside_period` (OFF-05a: an offline sale supplied in the month but invoiced at sync after it is in this return by tax point, with a later invoice date the portal refuses in B2B/B2CL), `reconciliation_mismatch`. Warnings: `igst_same_state`, `tax_split_derived`. `count` = distinct documents, items, codes or apps. Examples are document numbers, HSN codes or item names, never a buyer.

## PII

Buyer GSTINs are in the file by necessity (B2B, CDNR); buyer names are not (GSTR-1 has none). The summary carries neither. Nothing is logged but counts and ids.

## Known limits / follow-ups

- Invoice date (`idt`) is the invoice date (as the printed invoice and the IRP file); see `invoice_date_outside_period`. Table 13 counts numbers by issue date (`invoiced_at`, documents issued in the month), not tax point; it also counts numbers of s.9(5) app orders and non-INR orders in the series (they are numbers the series issued). **CA to confirm** both.
- Sibling outlets: active, or deleted but still closing; a suspended outlet is never read through a sibling (counted in `outletsNotIncluded`). Each download writes an audit row on every included outlet.
- Seams: debit notes (RX-06), delivery challans (RX-09), transfer invoices (RX-11) in `Gstr1Service.issuedDocuments` and the B2B section.
- Quarterly (QRMP/IFF), exports (EXP), nil/exempt (Table 8), advances (11A/B) and amendments are not produced.
