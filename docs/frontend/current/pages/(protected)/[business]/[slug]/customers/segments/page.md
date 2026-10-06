# Customer segments

- **Route:** `/[business]/[slug]/customers/segments` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/customers/segments/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / customers / marketing

## Purpose
Define rule-based customer groups (order count, spend, recency, tags, status), preview who matches, and keep a cached member count for targeting campaigns.

## Access
- **Who:** staff session. Backend `SegmentController`: every route is MANAGER+ (SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER). No feature gate.
- **UI gating:** none. The page has no nav entry (URL only) and no role check, so STAFF get 403 toasts on actions.
- **Redirects and guards:** none.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:segments')`) | `GET /business/:businessId/customers/segments` (`lib/api/segment.ts#getSegments`) | All segments `{id,name,rules,customerCount,autoRefresh,createdAt}` | **Broken (FE-10):** shadowed by `GET customers/:customerId`, so it is answered as customer id `"segments"` (not found). The load catches the error and the page always shows empty. |

## Client state
- `segments` (mirrors data), `showCreateDialog`, `showPreviewDialog`, `isSubmitting`, `isPreviewing`, `isRefreshing: segmentId|null`, `deleteDialogOpen`, `deleteTargetId`.
- `previewCount`, `previewCustomers: {name, phone, status}[]`.
- Form: `formName`, `formAutoRefresh`, `ruleRows: {field, operator, value}[]` (starts with one `minOrders` row; `operator` is stored but never sent).
- Derived counters: total segments, auto-refresh count, sum of `customerCount`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open create | — | — | Form reset, dialog opens | — |
| Add condition | Fewer rows than the 5 fields | — | Adds a row with the first unused field | — |
| Remove condition | More than 1 row | — | Row removed | — |
| Preview | At least one row with a value | `POST /business/:businessId/customers/segments/preview` (`#previewSegment`) `{rules}` | Preview dialog: match count plus a sample of up to 50 customers ("Showing X of N") | Toast |
| Create | Name non-empty; at least one valued row | `POST /business/:businessId/customers/segments` (`#createSegment`) `{name, rules, autoRefresh}` | Toast, close, reload | Toast |
| Refresh count (row) | — | `POST /business/:businessId/customers/segments/:segmentId/refresh` (`#refreshSegment`) | Toast, reload | Toast |
| Delete (row, confirm) | — | `DELETE /business/:businessId/customers/segments/:segmentId` (`#deleteSegment`) | Toast, reload. Campaigns lose their segment reference. | Toast |

`getSegmentById` (`GET …/segments/:segmentId`, not shadowed) exists in the client but is unused. There is no edit or update endpoint or action.

## UI states
- **Empty:** "No segments yet" with a Create action. Because of FE-10 this is what users always see, even after creating a segment.
- **Loading:** per-action spinners (preview, create, per-row refresh).
- **Error / forbidden:** load errors are swallowed. Action errors show as toasts.
- Rules summary per row, e.g. `Orders >= 5 + Spend >= $500 + Visited in 30d + Tags: VIP + Status: active`.

## Realtime
None. Reloads after mutations. The `autoRefresh` flag is server-side behaviour; the page never polls.

## Validation rules
`buildRules()` maps rows to a `SegmentRules` object. Rows with empty values are skipped. If two rows share a field, the last one wins.

| Field | Input | Sent as | Meaning (server) |
|---|---|---|---|
| `minOrders` | number ≥0 | `rules.minOrders` | order count ≥ |
| `minSpend` | number ≥0 | `rules.minSpend` | total spend ≥ |
| `lastVisitDays` | number ≥1 | `rules.lastVisitDays` | visited within N days |
| `tags` | comma list | `rules.tags: string[]` | has tags |
| `status` | `active`/`inactive` | `rules.status` | status equals |

- Server `CreateSegmentDto`: `name` required, ≤255; `rules` object required; `autoRefresh` boolean. Rule numbers are not type-validated server-side.
- Rules are ANDed. There is no OR and no operator choice, despite the `operator` field in the row state.

## Navigation
- **Reached from:** URL only (no sidebar or link).
- **Links / goes to:** none. Its segments are consumed by [campaigns](../campaigns/page.md).

## Known issues and rebuild notes
- **FE-10** ([09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)): the list GET is shadowed because `customer.module.ts` registers `CustomerController` before `SegmentController`. Confirmed in source (`controllers: [CustomerController, SegmentController, CampaignController]`). Fix is queued under "Catalog / back office" in FIX-LOG (CAT-14); **still unfixed on `fix/pre-launch-audit`** (`customer.module.ts:25`). Only the list GET is affected; the POST, refresh and delete paths do not collide.
- Add a nav entry (Customers → Segments) for MANAGER+, and hide the page from STAFF.
- `formatRulesSummary` hardcodes `$` for spend. Use the business currency.
- **CAT-27:** the preview `select`s `phone`/`email` straight from Prisma without decrypting (`segment.service.ts:197-213`), so the dialog shows **ciphertext** when encryption is on. Rules are not validated (bad values 500), and `autoRefresh` is stored but never acted on.
- The rebuild needs edit-segment (the backend has no update route), operator support (or drop the unused `operator` field), and prevention of duplicate fields.
- Uses a raw checkbox and raw labels (UI-convention debt).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CUSTOMERS-SEGMENTS-MF-01` | P0 | The list GET is shadowed by `GET customers/:customerId`, so the page is always empty and created segments are invisible. Still unfixed on this branch. | Backend route-order fix before launch; the list must render. | FE-10, CAT-14, `customer.module.ts:25` |
| `CUSTOMERS-SEGMENTS-MF-02` | P0 | Preview returns raw ciphertext for phone and email (no decrypt). | Preview shows decrypted or masked PII, MANAGER+ only. | CAT-27, `segment.service.ts:197-213` |
| `CUSTOMERS-SEGMENTS-MF-03` | P1 | No role gating: STAFF reach the page and get 403 toasts. | MANAGER+ only, in nav and route. | `segment.controller.ts` |
| `CUSTOMERS-SEGMENTS-MF-04` | P1 | Rule values are unvalidated server-side and can 500; duplicate fields collapse silently; `operator` is stored but never sent. | Typed rule inputs, one row per field, no fake operator; surface server validation. | CAT-27 |
| `CUSTOMERS-SEGMENTS-MF-05` | P1 | `autoRefresh` is offered but never implemented, so cached counts go stale. | Hide the toggle until it works; show "last refreshed" and manual refresh. | CAT-27 |
| `CUSTOMERS-SEGMENTS-MF-06` | P2 | Spend summary hardcodes `$`. | Business currency. | `formatRulesSummary` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CUSTOMERS-SEGMENTS-SA-01` | P2 | Edit segment. | needs backend work (no update route) | Known issues |
| `CUSTOMERS-SEGMENTS-SA-02` | P2 | Segment detail (`lib/api/segment.ts#getSegmentById`, unused). | existing endpoint (`GET …/segments/:segmentId`) | coverage |
| `CUSTOMERS-SEGMENTS-SA-03` | P2 | Nav entry under Customers for MANAGER+. | existing | Navigation |
