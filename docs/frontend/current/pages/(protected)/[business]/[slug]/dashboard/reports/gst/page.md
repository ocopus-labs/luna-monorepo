# GST filing summary

- **Route:** `/[business]/[slug]/dashboard/reports/gst` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/dashboard/reports/gst/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Dashboard → Reports → GST

## Purpose
A month-by-month GSTR-1 style summary for accountants. It shows:
- invoice count, taxable value, and CGST/SGST/IGST/total tax
- a breakdown by GST rate slab
- an HSN-wise summary

Each breakdown can be exported as CSV.

## Access
- **Who:** signed-in member.
- **Backend:**
  - `GET /tax/gst-summary` allows SUPER_ADMIN/FRANCHISE_OWNER/RESTAURANT_OWNER/MANAGER/**ACCOUNTANT**.
  - `GET /tax/settings` allows SUPER_ADMIN/FRANCHISE_OWNER/RESTAURANT_OWNER/MANAGER only, **not ACCOUNTANT**.

  Both are loaded in one `Promise.all`, so **an accountant always gets the error state** on the page built for accountants. Neither route has a feature gate.
- **UI:** no role check, no nav entry, no regime check (a non-GST business sees an INR GST page).
- **Redirects and guards:** parent layout only ([permissions-and-features.md](../../../../../../../global/permissions-and-features.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `startDate`, `endDate` (`YYYY-MM-DD`). The default is the current calendar month, computed in `load` (see Known issues for the timezone bug).
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/tax/gst-summary?startDate&endDate` (`tax.ts#getGstSummary`) | `summary` = `{period, orderCount, totalTaxableValue, cgstCollected, sgstCollected, igstCollected, totalTaxCollected, rateSummary[{rate,taxableValue,cgst,sgst,igst,totalTax,orderCount}], hsnSummary[{hsnCode,description,quantity,taxableValue,rate,cgst,sgst,igst,totalTax}], creditNotes?{count,value,taxableValue,totalTax,componentTotals,notes[]}, netTaxLiability?}` | SvelteKit `fetch`, so no client cache. No server TTL. |
| load | `GET /business/:businessId/tax/settings` (`tax.ts#getTaxSettings`) | `taxSettings` | **Returned but never used by the page**. It only adds a failure mode. |

Verified in `routes.json`. Server facts:
- Invoices include every settled order (`INVOICED_PAYMENT_STATUSES`), refunded or not, at invoice value.
- Completed refunds are reported separately as `creditNotes`.
- `netTaxLiability` = invoice tax − credit-note tax.
- GST is computed on the post-discount value, service charge is taxable, and per-line rates are preserved.

## Client state
- `summary`, `startDate`, `endDate`: `$derived` from `data`, so they update on navigation.
- Formatting is hardcoded to `en-IN` / `INR`, ignoring `business.settings.currency` ([formatting.md](../../../../../../../global/formatting.md)).
- IGST columns appear only when `summary.igstCollected > 0`. The Total Tax KPI description reads "incl. IGST X" or "CGST + SGST".
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Previous / next month | — | `goto('?startDate=<1st>&endDate=<last>')`. Dates come from local `Date`, serialised with `toISOString()`. Load reruns. | Page updates | Error alert |
| Export Rate CSV | `summary` present | Client-side `downloadCsv('gst-summary-<start>-to-<end>.csv')`. Columns: Tax Rate (%), Taxable Value, CGST, SGST, IGST, Total Tax, Order Count. One row per rate slab, no totals row. UTF-8 BOM. | Toast "GST summary CSV downloaded" | Toast "No data to export" |
| Export HSN CSV (header or card button) | `hsnSummary` non-empty | Client-side `downloadCsv('hsn-summary-<start>-to-<end>.csv')`. Columns: HSN Code, Description, Quantity, Taxable Value, Rate (%), CGST, SGST, IGST, Total Tax. | Toast | Toast info "No HSN data available for this period" |

The server CSV (`GET /tax/export?format=csv`) is **not** used here. It is the Reports page's "Tax Summary" export, which is broken (FE-03).

## UI states
- **Loading:** blocking load.
- **Error:** an alert "Couldn't load GST summary" with the message. The month navigator still works. The export buttons are disabled.
- **Empty:** when `summary` is null, the page shows "No GST data for this period — There are no paid invoices in <Month YYYY>". When the summary has no slabs, the rate table shows "No paid orders with tax in this period". The HSN section is hidden when empty.
- **Footer note:** "Period: <start> to <end> · Only paid orders are included · Amounts in INR". This is inaccurate: refunded orders are included, and credit notes exist.
- **Forbidden:** shown as the generic error alert (ACCOUNTANT case above).
- **Offline:** generic error ([offline.md](../../../../../../../global/offline.md)).

## Realtime
None.

## Validation rules
None client-side. Server requires valid `startDate`/`endDate`.

## Navigation
- **Reached from:** URL only. No sidebar, Reports page or settings link points here.
- **Links / goes to:** none.

## Design references
Refs: [R07](../../../../../../../../design-refs/R07-reports-generate-and-list.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../../design-refs/README.md).
- This page is where the hub's GST quick-generate card leads (R07). It is not a generated-report list. Header: month navigation and one primary "Download GST export" (server `GET …/tax/export`, MANAGER+; `DASHBOARD-REPORTS-GST-SA-01`). The ACCOUNTANT entry ships with BE-30 (ANL-FR-37).
- R07's stat cards become the summary figures from `GET …/tax/gst-summary` for the month: invoice count, taxable value, CGST/SGST/IGST, credit notes and net tax liability (`DASHBOARD-REPORTS-GST-MF-01`). No "downloaded" or "scheduled" counts, because tax exports aren't persisted.
- Rate-slab and HSN breakdowns are R07-style tables with server totals. A back link returns to `dashboard/reports`.
- **Don't copy:** format chips beyond what `tax/export` produces, and "Scheduled" status.

## Known issues and rebuild notes
- **Refunds missing (compliance):** `creditNotes` and `netTaxLiability` are in the API type but **never rendered or exported**. Refunds appear in the GST report as credit notes, so the rebuild must show a credit-note section (count, value, taxable value, per-component tax, the note list with invoice numbers) and net tax liability. Both must be included in the exports.
- **Timezone bug in the period:**
  - `getCurrentMonthRange` and `navigateMonth` build local-midnight dates and call `toISOString()`. In UTC+ zones (IST) the 1st of the month serialises as the last day of the previous month. The default range then starts a day early, and the end date is the second-last day of the month.
  - `getMonthLabel(new Date('YYYY-MM-DD'))` parses as UTC, so it can show the wrong month.
  - Load also runs on the server during SSR, in the server timezone, so SSR and client navigation can compute different defaults.

  Compute calendar months as date strings in the outlet timezone ([formatting.md](../../../../../../../global/formatting.md)).
- **ACCOUNTANT lockout:** drop the unused `getTaxSettings` call, or load it separately.
- **Hardcoded INR / GST:** gate the page on regime `gst_india`, or generalise it to the regime's component names (`RegimeInfo.componentNames`).
- **Export completeness:** the client CSVs omit totals, credit notes and GSTIN/legal name. Consider the server export (`GET /tax/export`, built from the API base once FE-03 is fixed; see [09-frontend-contract.md](../../../../../../../../../api-audit/09-frontend-contract.md)) as the filing source of truth.
- **Discoverability:** add a nav entry, visible to owner/manager/accountant.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-GST-MF-01` | P0 | `creditNotes` and `netTaxLiability` are never rendered or exported, so refunds are missing from the filing view. | Credit-note section (count, value, taxable value, per-component tax, notes with invoice numbers) and net tax liability, in screen and exports. | FIX-LOG Decisions (GST); Known issues |
| `DASHBOARD-REPORTS-GST-MF-02` | P0 | ACCOUNTANT always gets the error state: unused `GET /tax/settings` (no ACCOUNTANT) shares a `Promise.all` with `gst-summary` (ACCOUNTANT allowed). | Drop the settings call or load it separately. | routes.json; Access |
| `DASHBOARD-REPORTS-GST-MF-03` | P1 | Month range built from local midnight + `toISOString()`: in IST the range starts a day early and ends a day early; `getMonthLabel` can show the wrong month; SSR computes in server time. | Calendar months as date strings in the outlet timezone. | formatting.md; Known issues |
| `DASHBOARD-REPORTS-GST-MF-04` | P1 | No regime check: non-GST businesses see an INR GST page. | Gate on `gst_india` or use `RegimeInfo.componentNames`. | Known issues |
| `DASHBOARD-REPORTS-GST-MF-05` | P1 | Client CSVs omit totals, credit notes and GSTIN/legal name. | Use the server export as the filing source (MANAGER+, not ACCOUNTANT), URL from the API base. | FE-03; routes.json `GET /tax/export` |
| `DASHBOARD-REPORTS-GST-MF-06` | P2 | No nav entry. | Nav for owner/manager/accountant. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-GST-SA-01` | P1 | Server GST export (CSV) from this page. | existing `GET …/tax/export` (MANAGER+); fix FE-03 URL | FE-03 |
| `DASHBOARD-REPORTS-GST-SA-02` | P2 | Let ACCOUNTANT export, or hide export for ACCOUNTANT. | needs backend decision (`tax/export` excludes ACCOUNTANT) | routes.json |
