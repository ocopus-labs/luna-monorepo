# Admin audit logs

- **Route:** `/admin/audit-logs` · **File:** `frontend/src/routes/(protected)/admin/audit-logs/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / compliance

## Purpose
Browse and filter the platform-wide audit trail (who did what, on which resource and business). Inspect the details JSON and export to CSV.

## Access
- **Who:** `super_admin` (admin layout guard). Backend `GET /admin/audit-logs` and `/export` are `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** inherited. An unhandled load error shows the error page.

## Inputs
- **Route params:** none.
- **Query params** (all are passed through to the API):

  | Param | Meaning | Default |
  |---|---|---|
  | `page` | page number | 1 |
  | `limit` | page size | 50 |
  | `userId` | exact user ID | — |
  | `resource` | resource name | — |
  | `action` | action key | — |
  | `startDate`, `endDate` | `YYYY-MM-DD` | — |
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/audit-logs?page&limit&userId&resource&action&startDate&endDate` (`lib/api/admin.ts#getAdminAuditLogs`) | `{data, total, page, limit, totalPages}` | Re-runs on each URL change. |

Row fields: `createdAt`, `user{name,email}` or system, `action`, `resource`, `restaurant{name}`, `details` (JSON), `ipAddress`.

## Client state
- Filter inputs seeded from the URL: `resourceFilter`, `actionFilter`, `startDate`, `endDate`, `userSearch` (user ID).
- Details dialog: `detailDialogOpen`, `selectedLogDetails`, `selectedLogAction`.
- Static option lists:
  - resources: business, user, order, payment, menu, inventory, subscription;
  - actions: `business.create|update|delete|status_update`, `order.create`, `payment.create|split|refund`, `user.role_update`, `subscription.cancel|extend_trial`.
- Action badge severity: `.create` neutral; `.delete`, `.cancel` and `.refund` destructive; `.update`, `.split` and `.extend` secondary.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change resource / action | — | `goto(?…&page=1)` | reload | error page |
| Apply dates | — | `goto(?startDate&endDate&page=1)` | reload | — |
| Search by user ID (button or Enter) | — | `goto(?userId&page=1)` | reload | — |
| Prev/next page | within bounds | `goto(?page=n)` | reload | — |
| View details | the row has `details` | — | dialog with the pretty-printed JSON | — |
| Export CSV | — | `fetch('/api/admin/audit-logs/export?…')` (`#exportAdminAuditLogs`), then `downloadBlob('audit-logs-YYYY-MM-DD.csv')` | toast | toast "Failed to export audit logs" |

## UI states
- **Empty:** a "no audit logs" row.
- **Pagination:** shown only when `totalPages > 1`, with "Showing x to y of total".
- **Details:** a button only when `details` is present, else a dash.

## Realtime
None.

## Validation rules
None client-side. User filter is an exact ID, not a name or email search.

## Navigation
- **Reached from:** admin sidebar; "View all" on `/admin`.
- **Links / goes to:** none (user and business names aren't linked).

## Known issues and rebuild notes
- **FE-01:** export calls `/api/admin/audit-logs/export`, missing `/v1` and relative to the frontend origin. It 404s in dev and prod. The backend route is `GET /api/v1/admin/audit-logs/export`. Build the URL from the API base ([09-frontend-contract.md](../../../../../../api-audit/09-frontend-contract.md) FE-01).
- Export uses the unapplied input values, not the URL filters, so it can disagree with the table on screen.
- The action and resource lists are hardcoded and cover only a fraction of logged actions (for example `team.*`, `franchise.*`, `user.ban`, `admin.impersonate`). Source them from the backend, or allow free text.
- User filter needs a lookup (name/email → ID). Link rows to `/admin/users/:id` and `/admin/businesses/:id`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-AUDIT-LOGS-MF-01` | P1 | CSV export 404s (relative `/api/admin/...`). | Build from the API base. | FE-01 |
| `ADMIN-AUDIT-LOGS-MF-02` | P2 | Export uses unapplied inputs; action and resource lists are hardcoded. | Export the applied filters; source lists from the backend or allow free text. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-AUDIT-LOGS-SA-01` | P2 | User lookup by name or email; link rows to user and business detail. | existing (`GET /admin/users?search=`) | Known issues |
