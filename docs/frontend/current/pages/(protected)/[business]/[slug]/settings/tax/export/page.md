# Settings: Tax report export

- **Route:** `/[business]/[slug]/settings/tax/export` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/tax/export/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / money (tax)

## Purpose
Produce a regime-shaped tax return report for a date range (GSTR-1, VAT return, US sales tax, or a generic summary). The user can preview it or download it as CSV or JSON.

## Access
- **Who:** staff session.
  - `GET /business/:businessId/tax/export` allows `super_admin`, `franchise_owner`, `restaurant_owner` and `manager`. Accountants are excluded, unlike accounting and GST summary.
  - `GET /tax/settings` (load) has the same roles.
- **UI gating:** when tax isn't enabled (`taxSettings.enabled !== true`), the page shows a "Tax not enabled" state instead of the tools.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/tax/settings` (`lib/api/tax.ts#getTaxSettings`) | Regime (title and description) and `financialYearStart` (FY preset) | Error → `null`, which renders as "Tax not enabled" |

## Client state
- `fromDate`, `toDate`: `YYYY-MM-DD`. Default is the first of the current month to today, computed via `toISOString()` (UTC, so it can be off by one in non-UTC zones).
- `format`: `'csv'` (default) or `'json'`.
- `isExporting`, `isLoadingPreview`, `previewData`.
- Title and description come from the regime:

| Regime | Title |
|---|---|
| `gst_india` | GSTR-1 Export |
| `vat_eu` / `vat_uk` | VAT Return Export |
| `sales_tax_us` | Sales Tax Report |
| `custom` | Tax Report |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Date presets | — | none | Sets the range: last month, current quarter, last quarter, or financial year (from `financialYearStart`) | — |
| Preview | both dates | `GET /business/:businessId/tax/export?from&to&format=json` (`#exportTaxReport`, API client) | `previewData` = response (`.report` or the root object); toast | Toast `userFriendlyError` |
| Download CSV | both dates | `GET /api/business/:businessId/tax/export?from&to&format=csv`: a **raw `fetch` to a hardcoded relative path with no `/v1`** | Blob → `tax-report-<from>-to-<to>.csv` | **Always fails (404).** Toast "Export failed". |
| Download JSON | both dates | the JSON call above | Serialised to a `.json` file | Toast |

## UI states
- **Tax not enabled** (or settings failed to load): empty state.
- **Preview:**
  - Totals: invoices, taxable value, tax collected, gross.
  - Component totals.
  - Rate summary: rate, taxable value, tax, invoice count.
  - GST: B2B customers (tax id, name, invoice count) and the HSN summary.
  - VAT: EC Sales List.
  - US: state breakdown.
  - Each block is shown only when present.
- **Loading:** the relevant control is disabled.

## Realtime
None.

## Validation rules
- Client: both dates required. There's no `from <= to` check.
- Server: `from`, `to` and `format` (`json` | `csv`, default `json`). CSV sets `Content-Disposition: attachment; filename="tax-report-<from>-to-<to>.csv"`.

## Navigation
- **Reached from:** [`settings/tax`](../page.md) ("Export report", only when enabled).
- **Links / goes to:** back to `settings/tax`.

## Design references
Refs: [R07](../../../../../../../../design-refs/R07-reports-generate-and-list.png) · [R13](../../../../../../../../design-refs/R13-settings-section-form-completion.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../../design-refs/README.md).
- R07's quick-generate becomes the date presets: last month, current quarter, last quarter, and financial year (from `financialYearStart`). The report title is the regime's return name from `GET …/tax/settings` (GSTR-1 for `gst_india`).
- R07's stat cards become the preview figures from `GET …/tax/export?format=json`: taxable value, tax by component, credit notes, and net tax liability with its `netTaxLiabilityLabel` (`SETTINGS-TAX-EXPORT-MF-02`, `-SA-01`).
- R07's format chips are the two downloads, CSV and JSON. Both are built server-side and MANAGER+ (`SETTINGS-TAX-EXPORT-MF-01`), and are hidden from accountants (`-MF-05`).
- R13's settings shell: this page sits under Tax & charges in the settings section nav, with a back link to `settings/tax`. The nav entry shows the "Tax not enabled" state rather than hiding the page. There's no save footer, because the page only reads data.
- **Not adopted:** the generated-reports table and the "last generated" card. Tax exports are not persisted, so there is no history.

## Known issues and rebuild notes
- **FE-03, CSV download is broken:** `exportTaxReport` uses `/api/business/…` without `/v1` and relative to the current origin, so it 404s everywhere. Build the URL from `PUBLIC_API_BASE` with credentials (README "Exports and auth-adjacent calls"; [api-client.md](../../../../../../../global/api-client.md)). Only JSON works today.
- **Credit notes and net liability:** the report now includes `creditNotes` (refunds as credit notes), `netTaxLiability` and `netTaxLiabilityLabel` (`payable` | `adjustment carried forward`). The CSV gets "Credit Notes Tax" and "Net Tax Liability" lines. The preview shows none of this. Add it, since net liability is the filing figure.
- **Refunded orders:** on this branch the export and the GST summary select `paymentStatus in (paid, partially_refunded, refunded)` (`INVOICED_PAYMENT_STATUSES`, `tax-export.service.ts:192`). Refunds are reported separately as credit notes over the same range, by `refundedAt`. Other revenue queries may still be under review (FIX-LOG payments batch).
- **Dates:** compute the defaults and presets in the business timezone, not UTC via `toISOString()` ([formatting.md](../../../../../../../global/formatting.md)), and validate `from <= to`.
- **Accountant access:** decide whether accountants should reach this export (they can reach the GST summary and accounting exports).
- **Load errors:** distinguish a load failure from "tax not enabled".

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-TAX-EXPORT-MF-01` | P0 | CSV download always 404s: a relative `/api/business/…` path without `/v1`. | Build the URL from `PUBLIC_API_BASE` + `/api/v1`, with credentials. Read the error body on failure. | FE-03; `lib/api/tax.ts#exportTaxReport` |
| `SETTINGS-TAX-EXPORT-MF-02` | P0 | The preview omits credit notes and net liability, which is the filing figure. | Show `creditNotes` (count, taxable value, tax, component totals, rows), `netTaxLiability` and the `netTaxLiabilityLabel` text. | `tax-export.service.ts:266–276` |
| `SETTINGS-TAX-EXPORT-MF-03` | P1 | Defaults and presets use UTC `toISOString()`, and there's no `from <= to` check. | Compute dates in the business timezone. Validate the range. | [formatting.md](../../../../../../../global/formatting.md) |
| `SETTINGS-TAX-EXPORT-MF-04` | P1 | A load failure renders as "Tax not enabled". | Separate states: load error (retry), forbidden, not enabled. | this page |
| `SETTINGS-TAX-EXPORT-MF-05` | P2 | Accountants can't export, though they can read the GST summary and accounting exports. | Product decision. Until then, hide the export from accountants. | `tax.controller.ts:110` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-TAX-EXPORT-SA-01` | P1 | A label explaining `adjustment carried forward` when net liability is negative. | Existing (`netTaxLiabilityLabel`). | `tax-export.service.ts:79` |
| `SETTINGS-TAX-EXPORT-SA-02` | P2 | Show the effective rate and the regime the report was built with. | Existing: `GET /tax/settings`. | FIX-LOG Decision 2026-10-06 |
