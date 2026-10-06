# Settings: Tax & invoicing

- **Route:** `/[business]/[slug]/settings/tax` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/tax/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / money (tax)

## Purpose
Turn on the tax-compliance module and configure it:
- tax regime (GST India, EU VAT, UK VAT, US sales tax, custom)
- registration details and region
- default rate
- invoice numbering
- regime-specific options

Validate the registration number and open the tax export.

## Access
- **Who:** staff session. Backend `GET`/`PUT /tax/settings`, `GET /tax/regimes` and `POST /tax/validate` allow `super_admin`, `franchise_owner`, `restaurant_owner` and `manager` (`tax.controller.ts:30–77`). Accountants are excluded here but can read `GET /tax/gst-summary`. The UI does no role check. A wrong role gets a codeless 403.
- **Redirects and guards:** `[slug]` layout only. There's no feature gate; the module is toggled by `enabled` on this page.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:tax-settings')`) | `GET /business/:businessId/tax/settings` (`lib/api/tax.ts#getTaxSettings`) | `{settings: TaxSettings}` | Either call failing → `taxSettings: null` and a "couldn't load" alert |
| load, in parallel | `GET /business/:businessId/tax/regimes` (`#getTaxRegimes`) | `{regimes: RegimeInfo[]}` | |

- `TaxSettings`:
  - `enabled`, `regime`, `registrationNumber`, `legalName`, `regionCode`, `regionName`
  - `defaultTaxRate`, `invoicePrefix`, `financialYearStart` (1–12)
  - `gstConfig?{compositionScheme, placeOfSupply, eInvoiceEnabled, autoGenerateEinvoice?}`
  - `vatConfig?{reverseChargeApplicable, ossRegistered}`
  - `salesTaxConfig?{nexusStates[], taxExemptionId?}`
- `RegimeInfo`: `id, name, registrationLabel, componentNames[], standardRates[], taxCodeLabel, regions{code:name}, categories[]`.

## Client state
- One rune per field, synced from `settings` via `$effect`. Defaults: `regime='custom'`, `invoicePrefix='INV'`, `financialYearStart=1`.
- `validationResult {valid, error?}`: reset whenever `registrationNumber` changes.
- Derived:
  - `selectedRegime`.
  - `regionEntries`.
  - Invoice-number example `<prefix>/<'2025-26' if FY starts April else '2026'>/0001`. The years are hardcoded.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle module, pick regime, region, rate, FY month, regime options | — | none | Picking a region also sets `regionName` | — |
| Validate registration | non-blank number | `POST /business/:businessId/tax/validate` `{regime, registrationNumber}` (`#validateTaxNumber`) | Inline "Valid <label>" or the error text | Toast |
| Save | — | `PUT /business/:businessId/tax/settings` (`#updateTaxSettings`) — payload below | Toast; invalidate `app:tax-settings` | Toast `userFriendlyError` |
| Export report | `enabled` | `goto settings/tax/export` | — | — |

Save payload: the base fields, plus the config block for the selected regime only:
- `gst_india` → `gstConfig` (`placeOfSupply` defaults to `regionCode`)
- `vat_eu` / `vat_uk` → `vatConfig`
- `sales_tax_us` → `salesTaxConfig`

## UI states
- **Load failure:** alert only.
- **Module disabled:** only the on/off control and save are shown.
- **Per regime:**
  - GST: composition scheme and e-invoice; when e-invoice is on, also auto-generate e-invoice.
  - VAT: reverse charge (both); OSS registered (EU only).
  - US: exemption ID.
- **Region:** the selector appears only when the regime has regions. The label is State or Country.
- **Default rate:** a choice from `standardRates` only (no free entry).

## Realtime
None.

## Validation rules
- Client: none beyond the select options.
- Server (`UpdateTaxSettingsDto`):

| Field | Rule |
|---|---|
| `registrationNumber` | ≤ 50 |
| `legalName` | ≤ 255 |
| `regionCode` | ≤ 10 |
| `regionName` | ≤ 100 |
| `defaultTaxRate` | optional number 0–100 |
| `invoicePrefix` | ≤ 20 |
| `financialYearStart` | optional number 1–12 |
| `regime` | **any string** (`@IsString`, no enum). An unknown regime is silently computed as `vat_eu`. The backend fix is queued in FIX-LOG "Found by the frontend docs". |
| Regime config blocks | optional booleans and strings; `nexusStates` string[] |

## Navigation
- **Reached from:** settings section nav ("Tax").
- **Links / goes to:** [`settings/tax/export`](export/page.md). The GST summary report lives at `dashboard/reports/gst` (documented with the dashboard pages).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Mode (R13 radio cards):** "Collect GST" vs "Don't collect tax". The regime is GST only, read-only from the launch config; VAT and sales tax aren't offered at launch.
- **GST card:** GSTIN with Validate (`POST …/tax/validate`) and the result inline; place of supply from the Indian states and UTs; composition-scheme and e-invoice switches.
- **Rates:** a "rate in effect" line (`SETTINGS-TAX-MF-02`) and the service-charge field with its "taxed after discount" note (`SETTINGS-TAX-SA-01`). The server splits CGST/SGST vs IGST; no tax maths in the browser.
- **Saving:** the sticky Save sends `PUT …/tax/settings`. "Tax configured" feeds the settings readiness count (`SETTINGS-SA-04`).

## Known issues and rebuild notes
- **Which rate applies** (FIX-LOG 2026-10-06): POS, online and QR use the regime rate when a regime is set, otherwise the flat `settings.taxRate` from the General page. Show the user which rate is in effect.
- **GST order of operations** (decision 2026-10-05):
  1. subtotal − discount
  2. service charge on the discounted subtotal
  3. tax on (discounted subtotal + service charge)
  - **Service charge is now taxable** for every business, with no exemptions.
  - Orders created before the deploy keep the old formula when edited.
- **`settings.serviceCharge` has no UI.** It's a percent of the discounted subtotal and the order DTO's own value is ignored. The rebuild needs a field for it, probably here or under General.
- **Per-line rates** are preserved; POS totals must come from `POST /business/:businessId/orders/quote` (no client tax maths).
- **GST summary fields not shown anywhere:** the summary (`GET /tax/gst-summary`) and the export now return `creditNotes` (refunds as credit notes), `netTaxLiability` (invoice tax − credit-note tax) and `netTaxLiabilityLabel` (`payable` | `adjustment carried forward`).
- **US nexus states:** `salesTaxConfig.nexusStates` has state but no input, so it's saved as whatever was loaded. Add a multi-select.
- **Hardcoded years:** the invoice-number example uses fixed years. Compute them from today.
- **Validation results:** when `valid` is false and `error` is empty, nothing is shown. Show a generic invalid message.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-TAX-MF-01` | P0 | `salesTaxConfig.nexusStates` has no input. It round-trips whatever was loaded, so a US business can't declare where it collects tax. | A multi-select of US states, saved in `salesTaxConfig.nexusStates`. | `update-tax-settings.dto.ts:48` |
| `SETTINGS-TAX-MF-02` | P1 | Nothing shows which rate POS, online and QR actually charge. | Show "rate in effect": the regime default when `enabled`, otherwise the flat `settings.taxRate` from General. | FIX-LOG Decision 2026-10-06 |
| `SETTINGS-TAX-MF-03` | P1 | Any member can open the page. Staff, viewers and accountants get a load-failure alert. | Gate to owners and managers. Show an explicit forbidden state, distinct from a load failure. | `tax.controller.ts:30` |
| `SETTINGS-TAX-MF-04` | P1 | The client sends a regime from the list, but the server accepts any string. | Send only ids from `GET /tax/regimes`. Treat an unknown stored regime as an error, not as `vat_eu`. | FIX-LOG queued "tax regime … any string" |
| `SETTINGS-TAX-MF-05` | P2 | The invoice-number example uses hardcoded years. `valid:false` with no `error` shows nothing. | Compute the years from today in the business timezone. Show a generic "invalid" message. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-TAX-SA-01` | P0 | Service charge field (or a link to wherever it lives), with help text that it is taxed for every business, after the discount. | **Needs backend work:** `settings.serviceCharge` has no writable DTO field (see `SETTINGS-SA-01`). | FIX-LOG Decision 2026-10-05; `order-pricing.ts:206` |
| `SETTINGS-TAX-SA-02` | P1 | GST summary with credit notes (`creditNotes{count, value, taxableValue, totalTax, componentTotals, notes[]}`), `netTaxLiability` and `netTaxLiabilityLabel` (`payable` / `adjustment carried forward`), or a link to the report that shows them. | Existing: `GET /tax/gst-summary` (owner, manager, accountant). | `tax.service.ts`; `utils/credit-notes.ts:26` |
| `SETTINGS-TAX-SA-03` | P1 | e-Invoice status and generation entry points when `gstConfig.eInvoiceEnabled` is on. | Existing: `POST /tax/einvoice/generate/:orderId`, `GET /tax/einvoice/status/:orderId`. Probably belongs on the order page; link from here. | `tax/einvoice/einvoice.controller.ts` |
| `SETTINGS-TAX-SA-04` | P2 | Note under the regime that orders created before the deploy keep the old formula when edited. | None needed. | FIX-LOG Decision 2026-10-06 |
