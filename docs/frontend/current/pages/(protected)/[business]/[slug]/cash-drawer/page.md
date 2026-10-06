# Cash drawer

- **Route:** `/[business]/[slug]/cash-drawer` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/cash-drawer/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / POS (shift cash)

## Purpose
Open a cash-drawer shift with a float, see the cash-in and cash-out recorded during the shift, close the shift with a counted amount (optionally by denomination) and notes, and review past sessions.

## Access
- **Who:** staff session, business member.

| Call | Backend roles |
|---|---|
| `POST /cash-drawer/open`, `POST /cash-drawer/close` | SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF |
| `GET /cash-drawer/current` | no `@BusinessRoles` (any member) |
| `GET /cash-drawer/history` | **MANAGER+** |

- **UI gating:**
  - Sidebar `allowedRoles: owner, restaurant_owner, manager, staff`. The page itself has no role check.
  - For STAFF, the history 403 is swallowed, so STAFF simply see no history.
  - A VIEWER who types the URL can view the page, and gets a 403 toast on open or close.
- **Feature gate:** none. The page is not in `ROUTE_FEATURE_MAP` and has no `@RequireBusinessFeature`. See [permissions-and-features](../../../../../global/permissions-and-features.md).
- **Redirects and guards:** the parent `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId` (spread into page data), along with the rest of the parent data. See [business-context](../../../../../global/business-context.md).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal) | `GET /business/:businessId/cash-drawer/current` (`lib/api/cash-drawer.ts#getCurrentSession`) | Open session or `null` | SvelteKit `fetch`, so no 30s client cache. Failure → `null`, which looks like "no session open". |
| load | `GET /business/:businessId/cash-drawer/history?limit=20` (`getDrawerHistory`) | Last 20 sessions plus `total` | Failure or 403 → `[]`. `historyTotal` is returned but unused. There is no pagination. |

## Client state
- `currentSession` and `history`: `$state` **initialised once** from `data`. They do not track later `data` changes.
- **Open dialog:** `openingAmount`, reset to 0 on open.
- **Close dialog:**
  - `actualAmount` is reset to `expectedAmount` on open.
  - `closeNotes`.
  - `denomCounts`: a fixed list of 2000, 500, 200, 100, 50, 20, 10, 5, 2 and 1.
  - `denomTotal = Σ denom × count`. Whenever it is > 0 it **overwrites** `actualAmount`.
- **Derived from the session:**
  - `cashInTotal = Σ cashIn.amount`
  - `cashOutTotal = Σ cashOut.amount`
  - `expectedAmount = openingAmount + in − out`, computed on the client and used for display only. The server recomputes it on close.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open drawer | No current session in the UI; opening amount ≥ 0 | `POST /business/:businessId/cash-drawer/open` `{openingAmount}` (`openDrawer`) | Sets the session, closes the dialog, toast, `invalidateAll()` | Toast `err.message`. 409 if a session is already open for the business (one drawer per business). |
| Close drawer | A session exists; actual amount ≥ 0 | `POST /business/:businessId/cash-drawer/close` `{actualAmount, denominations?: {"500": n, …} (counts > 0 only), notes?}` (`closeDrawer`) | Session becomes `null`, toast, `invalidateAll()` | Toast. 404 "No open cash drawer session found" if someone else closed it. |
| Count denominations | Close dialog open | none | Live total per row and overall. The difference vs expected shows once actual > 0, with a warning when actual = 0 but expected > 0. | — |

- The server stores `expectedAmount`, `actualAmount`, `difference`, `denominations`, `closedBy` and `closedAt`, and audit-logs both open and close.
- Cash in and out come **automatically** from cash payments and refunds (`payment.service.ts` → `cashDrawerService.recordTransaction`).
- There is **no UI** for manual payouts or adjustments. `recordTransaction` is exposed only to the MCP tools.

## UI states
- **No session:** "No cash drawer session is currently open" with an Open button. The header button switches between Open and Close.
- **Open session:**
  - Shows who opened it and when.
  - Shows four figures: opening, cash in, cash out, expected.
  - Lists transactions newest first. Refunds and payouts show as `−`; everything else shows as `+`.
- **History:** a table with opened, closed, staff (the opener), opening, expected, actual and signed difference. It is hidden when empty, which is also what STAFF always see.
- **Loading:** the universal load blocks navigation. There is no skeleton.
- **Error:** load errors are indistinguishable from "no session" or "no history".
- **Offline:** same as an error. There is no offline support. See [offline](../../../../../global/offline.md).

## Realtime
- No socket events and no polling.
- Cash taken on the POS while this page is open does not appear until a reload.
- See [realtime](../../../../../global/realtime.md).

## Validation rules
- **Client:**
  - `openingAmount ≥ 0`.
  - `actualAmount ≥ 0`.
  - Denomination counts are clamped to ≥ 0.
  - An empty number field becomes `null` and passes the `< 0` check.
- **Server:** `openingAmount` and `actualAmount` must be `@IsNumber @Min(0)`; `notes` ≤ 500 characters (no `maxlength` in the UI); `denominations` must be an object.

## Navigation
- **Reached from:** Sidebar "Cash Drawer"; the bottom nav "more" menu.
- **Links / goes to:** none.

## Known issues and rebuild notes
- **Stale state after a mutation:** `history` (and `currentSession`) are `$state` copies of `data`. After `invalidateAll()` the new data is ignored, so **a just-closed session doesn't appear in history until a full reload**. Derive both from `data`, or re-assign them after load.
- **Hardcoded INR:**
  - The currency is hard-coded as `₹` with `toFixed(2)`.
  - The denominations are fixed to Indian notes and coins.
  - The rebuild should use the business currency formatter ([formatting](../../../../../global/formatting.md)) and a denomination set per currency.
- **Denomination counter:** it silently overwrites a manually typed actual amount on every count change.
- **Missing safeguards:**
  - There is no confirmation before closing.
  - The open and close buttons are hidden for nobody, so a VIEWER sees them and gets a 403.
- **Swallowed errors:**
  - A failed `current` load shows "no session". Opening then returns 409, which is confusing.
  - The STAFF 403 on history should hide the section deliberately rather than by accident.
  - The rebuild needs distinct error states. See [errors](../../../../../global/errors.md).
- **Missing features:** history has no pagination (`historyTotal` is unused, and `getDrawerSession` (`GET /cash-drawer/:sessionId`, MANAGER+) is never used). Add history drill-down and manual pay-in and payout. The backend has `recordTransaction`, but it has no REST route.
- **Expected amount:** compute it on the server for the current session too, rather than summing on the client. Today the server only computes it on close.
- **Caching:** the API calls go through SvelteKit `fetch`, so the 30s client cache does not apply here. See [09-frontend-contract §4](../../../../../../../api-audit/09-frontend-contract.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CASH-DRAWER-MF-01` | P1 | `currentSession` and `history` are `$state` copies of `data`, so after `invalidateAll()` a just-closed session doesn't appear in history (and other refreshes are ignored) until a full reload. | Derive from load data or re-assign after every load. | `cash-drawer/+page.svelte:19` |
| `CASH-DRAWER-MF-02` | P1 | A failed `current` load shows "no session"; opening then 409s ("already open"). | Distinct error state with retry; on 409, reload the current session. | `cash-drawer/+page.ts:9`; `cash-drawer.service.ts:28` |
| `CASH-DRAWER-MF-03` | P1 | Currency hard-coded as `₹` + `toFixed(2)`; denominations fixed to Indian notes. | Business currency formatter and a denomination set per currency. | `cash-drawer/+page.svelte:33,110` |
| `CASH-DRAWER-MF-04` | P1 | The denomination counter silently overwrites a manually typed actual amount on every count change. | Make denomination counting and manual entry explicit modes. | Client state |
| `CASH-DRAWER-MF-05` | P1 | Expected amount is summed on the client for the open session; the server only computes it on close. | Server-computed expected amount for the open session (needs backend), shown as the reference. | Known issues "Expected amount" |
| `CASH-DRAWER-MF-06` | P1 | Open/Close are shown to VIEWER (403 toast); the STAFF history 403 hides the section by accident. | Hide mutations for read-only roles; hide history deliberately for below-MANAGER. | Access section |
| `CASH-DRAWER-MF-07` | P2 | No confirmation before closing; `notes` has no 500-char limit in the UI; an empty number field becomes `null` and passes validation. | Confirm close; mirror server limits; treat empty as invalid. | Validation rules |
| `CASH-DRAWER-MF-08` | P2 | Cash taken on the POS while the page is open doesn't appear until reload. | Refresh on payment events or poll while open (not through the shared GET cache). | Realtime section |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CASH-DRAWER-SA-01` | P1 | Manual pay-in / payout / adjustment with a reason. | Needs backend work (`recordTransaction` has no REST route; MCP only) | Known issues "Missing features" |
| `CASH-DRAWER-SA-02` | P2 | Paginated history (MANAGER+). | Existing (`GET /cash-drawer/history?limit&offset`, `total`) | `cash-drawer.controller.ts:68` |
| `CASH-DRAWER-SA-03` | P2 | Session drill-down (transactions, denominations, closer, notes). | Existing (`GET /cash-drawer/:sessionId`, `cash-drawer.ts#getDrawerSession`, MANAGER+) | `cash-drawer.controller.ts:84` |
