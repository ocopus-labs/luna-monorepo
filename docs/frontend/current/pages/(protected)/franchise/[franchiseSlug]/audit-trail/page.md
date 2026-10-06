# Franchise audit trail

- **Route:** `/franchise/[franchiseSlug]/audit-trail` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/audit-trail/+page.svelte`
- **Area:** Franchise management

## Purpose
A paginated, read-only view of business audit-log entries across all of a franchise's locations.

## Access
- **Who:** any active franchise member (`franchise_owner`, `manager` or `viewer`).
- **Redirects and guards:** the same as the `[franchiseSlug]` layout (see [overview](../page.md#access)). An inactive franchise returns 403 `FRANCHISE_INACTIVE`.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none. The page number isn't kept in the URL.
- **Parent layout data used:** `franchise`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| on mount, and on page change | `GET /franchise/:id/audit-trail?limit=50&offset=<page*50>` (`getFranchiseAuditTrail`) | `{logs[], total}`. Each log has `action`, `resource`, `resourceId`, `details`, `createdAt`, `user{id,name,email}` and `businessName`. | Offset pagination, newest first. Covers `AuditLog` rows whose `restaurantId` is a business **currently** in the franchise, so entries for removed locations disappear. Franchise-level actions (staff changes, settings) aren't included. The backend doesn't cap `limit`. 30s client cache. |

## Client state
- `PAGE_SIZE = 50`, `currentPage`, `logs`, `total`, `loading`, `error`.
- `search` and `actionFilter` apply **only to the loaded page**. Both reset on every page load.
- Derived:
  - `actionOptions`: only the actions present on the current page.
  - `visibleLogs`: search over action, resource, resourceId, businessName, user name and email.
  - `totalPages`, `hasPrev`, `hasNext`, `rangeStart`, `rangeEnd`.
- Formatting:
  - Time is shown as an absolute local timestamp plus a relative age ("5m ago").
  - Details are `JSON.stringify`'d, with "—" for empty.
  - The action-category badge (create, update or delete) comes from a regex on the action name.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Previous / next page | `hasPrev` / `hasNext` | Re-fetch at the new offset | Replace the logs; reset the filters | Error alert |
| Search / filter by action | logs loaded | — (client) | Filter the current page | — |
| Clear filters | filters active | — | Reset | — |

## UI states
- **Loading:** table placeholders.
- **Error:** an alert with the message.
- **Empty:** "No activity yet".
- **No matches on this page:** "Nothing matches on this page".
- The count label states that filters are page-scoped. Pagination only appears when `total > 0`.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** the franchise section nav ("Audit Trail").
- **Links / goes to:** nothing.

## Known issues and rebuild notes
- Filtering is page-scoped, which is misleading. The rebuild needs server-side `action`, `businessId`, `userId`, date-range and search filters (the backend currently accepts only `limit` and `offset`).
- Entries for locations that were removed from the franchise vanish. Franchise-level events (invite, role change, remove, settings sync, menu push) aren't audited here at all.
- Raw JSON details aren't readable. Define a per-action renderer.
- Some `details` could contain customer PII copied from business audit rows. Check against the PII rules before showing them to franchise viewers (CLAUDE.md, End-customer PII).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-AUDIT-TRAIL-MF-01` | P1 | Search and action filter apply to the loaded page only. | Server-side filters (SA-01), or label clearly. | Known issues |
| `FRANCHISE-FRANCHISESLUG-AUDIT-TRAIL-MF-02` | P1 | `details` from business audit rows are shown raw to franchise viewers and may hold customer PII. | Per-action renderer that omits PII; verify against the PII rules. | CLAUDE.md End-customer PII |
| `FRANCHISE-FRANCHISESLUG-AUDIT-TRAIL-MF-03` | P2 | Entries for removed locations vanish; the backend doesn't cap `limit`. | Say so in the UI; cap page size client-side. | Data loaded |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-AUDIT-TRAIL-SA-01` | P2 | Server-side filters (action, location, user, date range). | needs backend work (only `limit`/`offset` today) | Known issues |
