# GSTR-3B and the ITC register (RX-27)

Finance › GST › GSTR-3B builds the month's GSTR-3B for the business's GSTIN, over the same outlets as GSTR-1 (RX-26, [gstr1.md](gstr1.md)). Luna generates; the CA files (retail-erp-plan APPROVED note). Never plan- or feature-gated (§8 Q8): the GST report roles only (MANAGER+, ACCOUNTANT). Capability `gst.gstr3b`.

## API

| Route | What |
|---|---|
| `GET /business/:id/tax/gstr3b?period=YYYY-MM` | Tables 3.1, 3.1.1, 3.2, 4, 5, 6.1, problems, the check against GSTR-1. No supplier, no buyer. |
| `GET /business/:id/tax/gstr3b/file?period=YYYY-MM` | The reference JSON (attachment, `no-store`). One `finance.gstr3b.export` audit row per outlet, counts only. |
| `GET /business/:id/tax/gstr3b/itc-register?period=YYYY-MM` | The month's purchase / ITC register CSV, one row per document (attachment, `no-store`). One `finance.itc_register.export` audit row per outlet, counts only. |

Errors are GSTR-1's (`GSTR1_NO_GSTIN` 409, `GSTR1_PERIOD_INVALID` 400): the 3B is built on the GSTR-1 build, which checks both.

## Scope and tenant isolation

`Gstr1Service.build` returns the scope it used: the acting business's GSTIN and its `sameGstinBusinesses` siblings the caller owns or is an active GST-report member of (active, or closing). The 3B reads each of those outlets' bills, debit notes and received transfer invoices inside `TenantContext.runCrossTenant`, every query filtered on that outlet's id (`business_id`, or `to_business_id` for transfers). Outlets left out are counted, never named.

## Format

GSTN publishes the GSTR-3B save API (keys `sup_details`, `inter_sup`, `itc_elg`, `inward_sup`, `eco_dtls`), but no vendorable schema file for taxpayers, and the portal has no GSTR-3B JSON upload (the offline utility was Excel). So the file is a **reference document**, `luna-gstr3b-reference-v1`: the figures under the GSTN key names, for the CA to key in or hand to a GSP. It is not schema-validated. `tx_pmt` (6.1) is left out: the portal computes it from the cash and credit ledgers; Luna shows its own set-off on screen. The `itc_inelg` mapping (`RUL` = 4D(1) reclaimed, `OTH` = 4D(2) s.16(4)) is the CA's to confirm.

## Outward (3.1, 3.1.1, 3.2)

Summed from the GSTR-1 file row by row, the way the portal auto-populates 3B from a filed GSTR-1:

- **3.1(a)** = B2B + B2CL + B2CS − CDNR − CDNUR rows with rate > 0 (transfer invoices to the entity's other GSTINs are in B2B/CDNR, RX-11).
- **3.1(c)** = the rate-0 rows (nil-rated). Flagged `nil_rated_outward`: GSTR-1 lists them in its rate tables, so the portal's auto-fill may put them in 3.1(a).
- **3.1(b)** zero-rated, **(d)** inward reverse charge, **(e)** non-GST: 0. Luna records no exports, RCM purchases or imports (`rcm_not_tracked`, info).
- **3.1.1(ii)**: s.9(5) app orders (GSTR-1 Table 14(b)), value only.
- **3.2** unregistered: B2CL + inter-state B2CS − CDNUR(B2CL) by place of supply, taxable value and IGST. Luna doesn't record a guest's state, so GSTR-1 falls back to the supplier's state; 3.2 flags that as `place_of_supply_unknown` (blocking, as GSTR-1 does).
- **Reconciliation**: 3.1(a) + 3.1(c) taxable value and every head equal GSTR-1's net to the paisa, or `reconciliation_mismatch` blocks. GSTR-1's own blocking problems carry over as `gstr1_blocking`.

## Input tax credit (Table 4)

Per CBIC Circular 170/02/2022-GST (the Table 4 format after Notification 14/2022-CT):

| Source | Where |
|---|---|
| Purchase bill line, eligible (RX-05) | 4A(5) |
| Bill line blocked under s.17(5) (`s17_5_*`) | 4A(5) and reversed in 4B(1) |
| Bill line blocked for `other` | 4A(5) and reversed in 4B(2) (`itc_blocked_other`) |
| Bill line `time_barred` (s.16(4)) | 4D(2) only (`itc_lapsed`) |
| Bill line `no_supplier_gstin` / `not_on_gst` | not ITC (register only) |
| Debit note (purchase return, RX-06) | its `itc_reversal_*` in 4B(2) |
| Transfer invoice received (RX-11) | its `itc_*` (invoice tax − short credit note) in 4A(5) |

**s.16(4) at return time.** RX-05 marks a bill `time_barred` when it is entered after 30 November following its invoice's FY. The 3B also checks the return the bill lands in: a month's GSTR-3B is filed by the 20th of the next month, so a bill counting in November of the deadline year or later is filed after the deadline, and its eligible and blocked parts move to 4D(2) (`lapseAfterDeadline`).

**Debit notes in 4B(2)** raise a non-blocking `debit_note_reversal` problem on screen: if the supplier's credit note already lowers 4A(5) in GSTR-2B, the CA must not reverse it twice.

4C = 4A − 4B per head. A head where more was reversed than available (`net_itc_negative`) adds the excess to that head's liability.

**Which month a document counts in:**
- a posted bill: the later of its supplier invoice date and the day it was posted (business time zone). ITC can't come before the invoice or before Luna holds it (s.16(2)), and a bill entered late never lands in a month already filed;
- a debit note: its issue date;
- a transfer invoice: the day its ITC was booked (on receipt, s.16(2)(b)), and only one addressed to this GSTIN (`to_gstin`), so an invoice to an outlet's earlier registration isn't claimed under the new one. Purchase bills have no recipient-GSTIN snapshot: a bill entered before an outlet changed GSTIN counts under the GSTIN it has now.

ITC is computed from the documents, not from the journal (RX-29 projects purchases into the books separately).

## Table 5

Bill lines at rate 0 (incl. unregistered suppliers' lines, which carry no tax), inter- or intra-state by the bill's supply type. Non-GST inward: 0.

## Table 6.1: set-off order

Liability = 3.1(a) heads (+ any negative 4C). A negative outward head (credit notes above the month's sales) is set to 0 for payment and raises `outward_negative`, **blocking**: the portal takes no negative 3.1 figure and Luna carries nothing forward. Credit = 4C. `setOffTax`:

1. IGST credit against IGST (CGST Act s.49(5)(a)).
2. IGST credit left against CGST and SGST in any order and proportion, used up before any CGST/SGST credit (s.49A; Rule 88A, Notification 16/2019-CT; Circular 98/17/2019-GST). Luna covers the CGST/SGST shortfalls (liability beyond the head's own credit) first, so the cash outgo is the least; then CGST, then SGST.
3. CGST credit against CGST, SGST/UTGST credit against SGST (s.49(5)(b), (c), (d)); never CGST against SGST or back (s.49(5)(e), (f)).
4. IGST still owed: CGST credit, then SGST credit only once no CGST credit is left (s.49(5)(b), proviso to s.49(5)(c)).
5. Cess credit against cess only (Compensation Cess Act s.11(2)).

The rest is paid in cash; unused credit carries forward. Interest and late fee (5.1) aren't computed.

## ITC register CSV

One row per document (bill, debit note, transfer invoice received): outlet, kind, Luna reference, supplier invoice/document number, document date, counted-on date, supplier name, GSTIN and state, supply type, the invoice a debit note is against, taxable value and heads, eligible ITC per head, blocked s.17(5), blocked other, lapsed s.16(4), not ITC, block reasons, reversed heads, 3B table. No contact or bank details. Cells go through `csvCell` (formula injection).

## PII

Suppliers' names and GSTINs appear only in the register CSV. The summary, the reference JSON, logs and audit rows carry none (tests assert this).

## CA to confirm

- Purchase-return debit notes in 4B(2), vs netting them in 4A(5) as the supplier's credit note does in GSTR-2B (don't count both).
- `other` blocks in 4B(2); s.17(5) ones in 4B(1).
- Bills counted in the later of invoice and posting month (vs invoice month, as GSTR-2B groups them).
- Rate-0 sales in 3.1(c) while GSTR-1 lists them in rate tables.
- The reference JSON's `eco_dtls` and `itc_inelg` keys.
- Damaged transfer pieces keep their ITC (from RX-11).

## Not done

RCM inward and its cash payment; imports; ISD; 4D(1) reclaim tracking; interest and late fee; quarterly (QRMP); Table 3.2 composition/UIN rows.

GSTR-2B matching is RX-50: [gstr2b.md](gstr2b.md).
