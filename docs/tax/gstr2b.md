# GSTR-2B import and ITC reconciliation (RX-50)

Finance › GST › GSTR-2B takes the GSTR-2B statement the GST portal hands out for the business's GSTIN and one month, and matches it against Luna's input-tax documents on that GSTIN: posted purchase bills (RX-05), debit notes on purchase returns (RX-06) and transfer invoices received from the entity's other GSTINs (RX-11). Same outlets and roles as GSTR-1/3B ([gstr1.md](gstr1.md), [gstr3b.md](gstr3b.md)): MANAGER+ and ACCOUNTANT, never plan- or feature-gated (§8 Q8). Capabilities `gst.gstr2b` (read) and `gst.gstr2b.import`. Luna reconciles; the CA files.

## API

| Route | What |
|---|---|
| `POST /business/:id/tax/gstr2b/import` | multipart `files` (1–10 JSON parts of one statement, ≤ 20 MB each) + optional `period` (`YYYY-MM`, the month on screen). Stores the statement under the acting outlet; a re-import by that outlet replaces it; the same files again change nothing (`unchanged`). One `finance.gstr2b.import` audit row, counts only. |
| `GET /business/:id/tax/gstr2b?period=YYYY-MM&tolerance=1` | The reconciliation: the import used, every row with its verdict and both sides' amounts, totals per verdict, the statement's available ITC. `no-store`. |
| `GET /business/:id/tax/gstr2b/imports` | The GSTIN's imported months (newest import per month). |
| `GET /business/:id/tax/gstr2b/export?period=&tolerance=` | The reconciliation as CSV (attachment, `no-store`). One `finance.gstr2b_reconciliation.export` audit row per outlet, counts only. |

Errors: `GSTR_2B_IMPORT_UNREADABLE` 400 (`details.reason`: `not_json`, `not_gstr2b`, `gstin_invalid`, `period_invalid`, `too_many_documents`, `parts_differ`, `no_file`), `GSTR_2B_IMPORT_TOO_LARGE` 413, `GSTR_2B_GSTIN_MISMATCH` 409 (the file's GSTIN is not the business's registry GSTIN; details carry only the last 4 characters), `GSTR_2B_PERIOD_MISMATCH` 409, plus GSTR-1's `GSTR1_NO_GSTIN` 409 and `GSTR1_PERIOD_INVALID` 400.

## Format (pinned)

The portal's JSON download (Returns › GSTR-2B › Download › Generate JSON file) carries the body of GSTN's **GSTR-2B "Get All Details"** API. Luna reads:

- the wrapper `{ data: { … }, chksum }`, the GSP double wrapper `{ data: { data: { … } } }`, or the bare body;
- header `gstin`, `rtnprd` (`MMYYYY`), `version`, `gendt` (`DD-MM-YYYY`);
- `docdata` sections `b2b`, `b2ba`, `cdnr`, `cdnra`, `ecom`, `ecoma`, `isd`, `isda`, `impg`, `impgsez` (keys below), and `docRejdata` (the IMS "ITC Rejected" part, same sections) as rejected documents;
- per document the totals `txval`, `igst`, `cgst`, `sgst`, `cess` (API 4.0+), or the sum of `items[]` (`num`, `rt`, `txval`, heads; API 1.0–3.0, returns up to September 2024), each half-up to the paisa;
- `itcavl` (`itcelg` for ISD) and `rsn` (`P` = place of supply in the supplier's state but not the recipient's, `C` = reported after the s.16(4) annual cut-off; anything else = `other`).

| Section | Supplier | Documents | Keys read |
|---|---|---|---|
| `b2b`, `ecom` | `ctin`, `trdnm`, `supfildt`, `supprd` | `inv[]` | `inum`, `typ`, `dt`, `val`, `pos`, `rev`, `itcavl`, `rsn` |
| `b2ba`, `ecoma` | same | `inv[]` | + `oinum`, `oidt` |
| `cdnr` | same | `nt[]` | `ntnum`, `typ` (C/D), `suptyp`, `dt`, `val`, `pos`, `rev`, `itcavl`, `rsn` |
| `cdnra` | same | `nt[]` | + `ontnum`, `ontdt` |
| `isd`, `isda` | same | `doclist[]` | `doctyp` (ISDI/ISDC), `docnum`, `docdt`, `oinvnum`, `oinvdt` (`odocnum`, `odocdt`), `itcelg` |
| `impg` | — | the section | `portcode`, `boenum`, `boedt`, `txval`, `igst`, `cess` |
| `impgsez` | `ctin`, `trdnm` | `boe[]` | as `impg` |

Versions: API 1.0 (Aug 2020) to 3.0 item-wise; **4.0** from the October 2024 return (downloads from 14 Nov 2024; item-wise break-up removed, `imsStatus` added); **4.1** (GSTN release notes, Aug 2025: `itcRedReq`, `declIgst/Cgst/Sgst/Cess`, `remarks` on credit notes and other specified records; not used). Unknown keys are ignored, so a later version that only adds keys still reads. A document with an unreadable supplier GSTIN, number or date is skipped and counted (`skippedCount`), never guessed. Up to 50,000 documents per import.

QRMP taxpayers get a quarterly GSTR-2B; it imports under its `rtnprd` month.

Sources:
- GST portal user manual, Viewing Form GSTR-2B: https://tutorial.gst.gov.in/userguide/returns/Manual_gstr2b.htm (JSON download, "ITC Rejected" section, generation on the 14th, Rule 60(8)).
- GSTN IMS advisory (rejected records go to the "ITC Rejected" section; pending = deemed accepted): https://tutorial.gst.gov.in/downloads/news/revised_advisory_on_ims.pdf
- GSTN API release notes, August 2025 (GSTR2B Get All Details v4.1; IMS v1.1): https://developer.gst.gov.in/pages/apiportal/data/ReleaseNotes/RELEASE%20NOTES_for_credit%20notes_CR25787E.pdf
- GSTR-2B API v4 from 1 Oct 2024, v3.0 unsupported from 14 Nov 2024, no rate-wise break-up: https://tallysolutions.com/gst/important-changes-to-gstr-2b-api-by-gstn-from-october-2024/
- Field-level sample responses (`ctin`, `trdnm`, `supfildt`, `supprd`, `inv[]` with `inum`, `dt`, `val`, `pos`, `rev`, `typ`, `itcavl`, `rsn`, `diffprcnt`, `items[]`; `cdnr` `nt[]` with `ntnum`, `suptyp`; `b2ba` `oinum`/`oidt`; v4 document totals and `imsStatus`): https://developer.sandbox.co.in/api-reference/gst/compliance/endpoints/taxpayer/gstr-2b/document

GSTN publishes no downloadable JSON Schema for the 2B file, so there is no vendored schema: the fixtures (`modules/tax/gstr2b/fixtures/`, one 4.1 file with every section and `docRejdata`, one 1.0 item-wise file) are the contract.

## Scope and tenant isolation

`Gstr1Service.scope` (now public) gives the GSTIN and the caller's outlets on it (owner, or an active GST-report member; RX-23 `sameGstinBusinesses` never returns another owner's outlet). The import writes only the acting business's rows (`gstr2b_imports` / `gstr2b_rows`, both tenant models). Reads of the scope's outlets run inside `TenantContext.runCrossTenant`: the newest import of the GSTIN and month among the scope's outlet ids, its rows by `(business_id, import_id)`, and each outlet's documents filtered on that outlet's id (`business_id`, or `to_business_id` + `to_gstin` for transfers). Outlets left out are counted, never named. An import made by an outlet outside the caller's scope is invisible to them.

## Matching

Key: supplier GSTIN · document family (invoice / credit note) · April–March year of the date · invoice number under `gstr2bInvoiceKey` (upper case, letters and digits only, leading zeros dropped from each run of digits: `INV/0118` = `inv-118`, `INV/2026/001` = `INV-2026-1`). Each Luna document matches once.

1. By number: a 2B invoice ↔ a posted bill's supplier invoice number, or a received transfer invoice's number; a 2B credit note ↔ a transfer's short credit note number.
2. Amendments (`b2ba`, `cdnra`): also on the number they amend.
3. A supplier's credit note ↔ a Luna debit note (purchase return) by supplier and amounts (each within the tolerance), the debit note in the credit note's year or the year before (a March return credited in April): Luna doesn't know the supplier's credit note number. Best fit first: all candidate pairs are ranked by the total amount gap, then the date gap, and taken greedily, so the statement's order never decides. Shown as "matched by amount".

A supplier's debit note (`cdnr` D) has no Luna counterpart.

Verdicts:

| Verdict | When |
|---|---|
| `matched` | both sides, every amount within the tolerance, same date |
| `mismatch` | both sides, an amount (taxable, IGST, CGST, SGST) beyond the tolerance, or another date; IGST reported where Luna has CGST+SGST shows as all three heads. Cess is shown but never compared: Luna's bills, debit notes and transfers record no cess (RX-05) |
| `missing_in_books` | in the statement, no Luna document |
| `missing_in_2b` | Luna counts it in this month's GSTR-3B (RX-27's month rule: a bill in the later of its invoice and posting month; a debit note in its month; a transfer when its ITC was booked) and the statement lacks it; `otherPeriod` names another imported month that has it |
| `itc_not_available` | the statement gives no ITC (`itcavl` N, or rejected on IMS), whether or not Luna has it; the reason is kept |
| `not_tracked` | ISD documents and bills of entry (Luna records neither) |

Tolerance: per amount, ₹0–100, default ₹1 (screen choices 0/1/5/10/100).

**Statement ITC** (the line under the table) = invoices, debit notes and ISD invoices with ITC available, less credit notes and ISD credit notes, heads only, including reverse-charge invoices (as the portal's Part A). Amendments (b2ba, cdnra, ecoma, isda) are left out: they carry the amended document's full figures while the portal counts only the change from the original, which sits in an earlier month's statement. The portal's own ITC summary is the authority.

**Caps.** Per outlet, up to 20,000 bills, debit notes and transfers each are read (ordered by date); past that `booksTruncated` is set and the screen warns that some bills may show as missing. A document in two parts of one import counts once (same section, supplier, type, number as written, date).

A matched Luna document counted in another month's GSTR-3B shows "Counted in GSTR-3B for <month>" (a timing difference, not an error).

## Storage

- `gstr2b_imports`: one per outlet, GSTIN and month (`UNIQUE (business_id, gstin, period)`); version, generated date, file count, sha256 over the files, row and skipped counts, who imported.
- `gstr2b_rows`: the documents as the suppliers reported them; composite FK `(business_id, import_id)` so a row can't sit under another business's import; `ON DELETE CASCADE` from the import and the business.

Statutory tax records: kept with the return, never swept by retention. Migration `20261221400200_rx50_gstr2b` (additive; not on staging/prod).

## PII

Supplier GSTINs and trade names are business data (as in the ITC register). No customer data. Audit rows carry counts, months and formats only; logs carry ids and counts; the GSTIN-mismatch error names only the last 4 characters.

## Web

Finance › GST › GSTR-2B (`/[business]/[slug]/gst/gstr2b?month=&status=&tolerance=`): month stepper, import (multiple files), verdict counts, a verdict filter, tolerance, search (supplier, GSTIN, number, Luna reference), the table with both sides' tax and taxable value, differences, the ITC reason, and a link to the bill, debit note or transfer when it is in the current outlet (a sibling outlet's document is named with its outlet). CSV download.

## CA to confirm

- Matching a supplier's credit note to a Luna debit note on amounts alone (no reference to the original invoice in `cdnr`).
- Tolerance default ₹1 per amount.
- Whether an `itc_not_available` document Luna has already counted in GSTR-3B should be reversed in 4B(2) automatically (Luna only reports it).
- Rows from `docRejdata` (rejected on IMS) shown as ITC not available.
- Leaving amendments out of the statement ITC line (vs the portal's difference-only count).

## Not done

- The "per GSTR-2B" comparison line on GSTR-3B (deferred: the 2B screen shows the statement's available ITC).
- The portal's `itcsumm`/`cpsumm` totals are not stored (the documents are summed instead).
- ISD and import documents are listed, not reconciled (Luna records neither).
- Recording a supplier credit note number against a Luna debit note (would let them match by number).
- IMS actions (accept/reject/pending) from Luna; GSP pull of GSTR-2B.
