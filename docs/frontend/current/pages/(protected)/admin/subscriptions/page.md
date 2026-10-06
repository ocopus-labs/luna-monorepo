# Admin: subscriptions

- **Route:** `/admin/subscriptions` · **File:** `frontend/src/routes/(protected)/admin/subscriptions/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / billing

## Purpose
Browse all user subscriptions and, per subscription, change plan, cancel, or extend a trial; bulk-cancel; export CSV.

## Access
- **Who:** global `super_admin` (admin layout guard; others → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.

## Inputs
- **Query params:** `page` (1), `limit` (20), `status` (`active`/`canceled`/`past_due`/`trialing`), `planId` (loader supports it; no UI control).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/subscriptions?page&limit&status&planId` (`lib/api/admin.ts#getAdminSubscriptions`) | `{data[], total, page, limit, totalPages}` with `user` and `plan` | `depends('app:subscriptions')`. |
| open change-plan dialog (first time) | `GET /admin/plans` (`#getAdminPlans`) | Plan options | Cached in `availablePlans` for the page lifetime; includes archived plans. |

## Client state
- `statusFilter`; dialog state for cancel, extend (`extendDays`, default 7), change plan (`selectedPlanId`, `currentPlanId`, `reason`); shared `isActioning`.
- Bulk: `selectedIds: Set<string>`, derived `allSelected` / `someSelected` over the current page.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Filter by status | — | `goto(?status=…&page=1)` | reload | — |
| Paginate | `totalPages > 1` | `goto(?page=n)` | | |
| Export CSV | — | `GET /api/admin/subscriptions/export?status` raw `fetch` (`#exportAdminSubscriptions`) → `subscriptions-YYYY-MM-DD.csv` | Download, toast | Toast — **always fails, FE-01** |
| Change plan | status `active` or `trialing`; new plan ≠ current | `PATCH /admin/subscriptions/:id/change-plan {planId, reason?}` (`#changeSubscriptionPlan`) | Toast, close, `invalidate` | Generic toast |
| Cancel | status `active` and not `cancelAtPeriodEnd`; confirm dialog | `PATCH /admin/subscriptions/:id/cancel` (`#cancelAdminSubscription`) | Toast, `invalidate` | Generic toast |
| Extend trial | status `trialing`; confirm dialog with days input | `PATCH /admin/subscriptions/:id/extend-trial {days}` (`#extendAdminTrial`) | Toast "Trial extended by N days" | Generic toast |
| Bulk cancel | ≥ 1 selected; confirm | `POST /admin/subscriptions/bulk-action {ids, action:'cancel'}` (`#bulkSubscriptionAction`) | Toasts for `processed` and `failed`; clear selection; `invalidate` | Toast |
| Open user | — | link `/admin/users/:userId` | | |

## UI states
- **Empty:** no subscriptions for filter → empty row.
- Row shows plan display name, monthly price in plan currency, status, and a "cancels at period end" marker.
- Action availability by status as in the table above; actions disabled while `isActioning`.
- Change-plan dialog shows a loading state while plans load; the current plan is marked.

## Realtime
None; `invalidate('app:subscriptions')` after each mutation.

## Validation rules
| Field | Client | Server |
|---|---|---|
| extend `days` | input only | int 1–90; subscription must be `trialing` |
| change-plan `planId` | must differ from current (else dialog just closes) | plan must exist and differ; `reason` ≤ 500 |
| bulk `ids` | current page only | array |

## Navigation
- **Reached from:** admin sidebar; user detail subscriptions tab.
- **Links / goes to:** `/admin/users/:id`.

## Known issues and rebuild notes
- **FE-01:** export uses a relative `/api/admin/...` path without `/v1` → 404 everywhere. Build from `PUBLIC_API_BASE` (`/api/v1/admin/subscriptions/export`).
- **Admin cancel / change-plan are DB-only** (backend): they update the `Subscription` row and audit-log, but do not call Dodo, so the customer can keep being billed at the old plan, or the next webhook can overwrite the change. Rebuild must label these as overrides or the backend must sync to Dodo (IDT subscription batch, queued).
- Cancel sets `status: 'canceled'` and `cancelAtPeriodEnd: true` together (immediate cancel, not end-of-period).
- Errors are generic toasts; surface the server message (e.g. "Trial extension must be between 1 and 90 days").
- No user-facing plan change exists (`POST /subscription/change-plan` unused); this admin path is the only plan-change UI.
- Cross-cutting: [api-client.md](../../../../global/api-client.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-SUBSCRIPTIONS-MF-01` | P0 | Admin cancel and change-plan update only the database; Dodo keeps billing, or the next webhook reverts the change. | Label them as overrides until the backend syncs to Dodo (IDT subscription batch, queued). | Known issues, FIX-LOG |
| `ADMIN-SUBSCRIPTIONS-MF-02` | P1 | CSV export 404s. | Build from the API base. | FE-01 |
| `ADMIN-SUBSCRIPTIONS-MF-03` | P1 | Cancel sets `canceled` and `cancelAtPeriodEnd` together. | Say it is immediate; align with the backend outcome. | Known issues |
| `ADMIN-SUBSCRIPTIONS-MF-04` | P2 | The plan picker includes archived plans; errors are generic toasts. | Hide archived; show server messages. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-SUBSCRIPTIONS-SA-01` | P2 | Filter by plan (`planId`). | existing | Inputs |
