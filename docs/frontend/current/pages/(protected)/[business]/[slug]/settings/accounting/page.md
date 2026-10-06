# Settings: Accounting export

- **Route:** `/[business]/[slug]/settings/accounting` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/accounting/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / money

## Purpose
Generate a file of financial data for a date range in a chosen accounting-software format, and download current or past exports.

## Access
- **Who:** staff session. Backend `@BusinessRoles` on all three routes: `restaurant_owner`, `franchise_owner`, `manager`, `accountant`. The UI does no role check.
- **Redirects and guards:** `[slug]` layout only. No feature or plan gate. A 403 on load shows up as an empty history (load swallows errors, see below). See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:accounting-exports')`) | `GET /business/:businessId/accounting/exports?limit=20&offset=0` (`lib/api/accounting.ts#getAccountingExports`) | Export history `{exports, total}` | First 20 only. `total` is returned but there's no pager. On error: `exports: []` plus an `error` string that the page never displays. |

## Client state
- `selectedProvider`: one of the providers below, or null.
- `startDate`, `endDate`: `YYYY-MM-DD` strings.
- `isGenerating`, `downloadingId`.
- `lastExport`: the export just created, shown with its own download control.
- Derived `canGenerate` = provider selected and `startDate < endDate`.

| Provider id | Label | Format |
|---|---|---|
| `quickbooks` | QuickBooks | IIF |
| `tally` | Tally | XML |
| `xero` | Xero | CSV |
| `zoho` | Zoho Books | CSV |
| `generic` | Generic CSV | CSV |

Export statuses: `generating`, `ready`, `downloaded`, `failed`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Pick provider, pick dates | — | none | Enables generate | Inline "start must be before end" hint when `start >= end` |
| Generate export | `canGenerate` | `POST /business/:businessId/accounting/export` `{provider, startDate, endDate}` (`#createAccountingExport`) | `lastExport` set; toast; invalidate `app:accounting-exports` | Toast `userFriendlyError` (server returns 400 "Export generation failed: …" when generation throws) |
| Download | status `ready` or `downloaded` | `GET /business/:businessId/accounting/exports/:id/download` (`#downloadAccountingExport`, raw `fetch`, `credentials: 'include'`) | Blob saved as `accounting-export-<provider>-<start>-to-<end>.<ext>` (ext from format: csv, iif, xml, json, otherwise dat); invalidate list | Toast. The raw fetch loses the server message; it always reads "Download failed". |

## UI states
- **Empty history:** prompt to use the wizard.
- **Generating:** generate control disabled with progress.
- **Downloading:** that row's control is disabled.
- **Load error / forbidden:** not distinguished from empty.
- No feature, grace or offline handling.

## Realtime
None. Generation is synchronous in the request; the list refreshes after generate and after download.

## Validation rules
- Client: all three fields required; `startDate < endDate` (string compare on `YYYY-MM-DD`).
- Server:
  - `provider` must be in the five ids above.
  - Both dates must be `@IsDateString`.
  - `startDate >= endDate` returns 400 "Start date must be before end date".

## Navigation
- **Reached from:** settings section nav ("Accounting").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png) · [R07](../../../../../../../design-refs/R07-reports-generate-and-list.png)

- **Generate card (R13):** the provider format as radio cards, a date range, and Generate (`POST …/accounting/export`).
- **History list (R07 "Generated reports"):** provider, date range, format, created-on and status (ready, downloaded, failed), with a per-row download. It uses server pagination from `total` (`SETTINGS-ACCOUNTING-MF-04`). This list is backed: exports are persisted.
- **Don't copy:** R07's quick-generate tiles for statements we don't produce (balance sheet, cash flow), and its scheduled-report stats.

## Known issues and rebuild notes
- **FE-04 (broken in prod):** `downloadAccountingExport` fetches the hardcoded relative `/api/v1/business/…/download`. That works only through the Vite proxy; in prod `PUBLIC_API_BASE` is another origin. Build the URL from the API base (`docs/api-audit/09-frontend-contract.md` FE-04).
- **Re-download is broken** (`accounting.service.ts:166–179`): the backend sets status to `downloaded` on first download, and the download route only serves `status === 'ready'`, returning 400 "Export is not ready for download (status: downloaded)". The UI still offers download for `downloaded`. Fix the backend so it serves `downloaded` too, or only offer download once.
- **No date-range cap and no single-day export:** `start < end` is strict, so one day can't be exported.
- **History:** paginate it using `total`.
- **Load errors:** surface them instead of showing an empty history.
- **Download errors:** read the error body so the server message shows.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-ACCOUNTING-MF-01` | P0 | Download uses a hardcoded relative `/api/v1/…` path, which fails in prod where the API is on another origin. | Build the URL from the API base, with credentials. | FE-04 |
| `SETTINGS-ACCOUNTING-MF-02` | P1 | Download is offered for `downloaded` exports, and the server returns 400 for them. | Offer download only while `ready`, or fix the backend to serve `downloaded` too (preferred). | `accounting.service.ts:166` |
| `SETTINGS-ACCOUNTING-MF-03` | P1 | Load errors and 403s look like an empty history. Download errors lose the server message. | Distinct error and forbidden states. Parse the error body. | this page |
| `SETTINGS-ACCOUNTING-MF-04` | P2 | Only the first 20 exports are shown, though `total` is returned. Single-day exports are impossible (`start < end` is strict). | Paginate. Allow `start == end` once the backend does. | `accounting.controller.ts:68` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-ACCOUNTING-SA-01` | P2 | Role-aware entry: owners, managers and accountants (accountants have no other settings access). | Existing. | `accounting.controller.ts:33` |
