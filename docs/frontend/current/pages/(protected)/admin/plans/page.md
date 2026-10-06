# Admin: subscription plans

- **Route:** `/admin/plans` · **File:** `frontend/src/routes/(protected)/admin/plans/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / billing catalogue

## Purpose
Create, edit, archive and restore the subscription plans (price, limits, plan-tier features, Dodo product mapping, visibility).

## Access
- **Who:** global `super_admin` (admin layout guard; non-admins → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** layout only.

## Inputs
- **Route params / query params:** none.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/plans` (`lib/api/admin.ts#getAdminPlans`) | All plans incl. archived and private, with `_count.subscriptions` | `depends('app:plans')`; no pagination. Load error is unhandled (falls to error page). |

## Client state
- Dialog: `dialogOpen`, `editingPlan: AdminPlan | null` (null = create), `isSubmitting`.
- Form fields: `name`, `slug`, `displayName`, `description`, `priceMonthly` (default 0), `priceYearly?`, `currency` (default `INR`, free text), `maxLocations` (1), `maxTeamMembers` (5), `maxOrdersPerMonth` (1000), three "unlimited" toggles, `dodoProductId`, `isPublic` (true), `sortOrder` (0).
- Plan features (booleans): `kitchenDisplay`, `analytics`, `inventory`, `expenses`, `api`, `whiteLabel`.
- On create, typing `name` auto-fills `slug` (lowercase, non-alphanumerics → `-`, trimmed hyphens). Slug is read-only when editing.
- Limits: "unlimited" is sent as `-1`; when editing, a `-1` limit loads as unlimited with the numeric field reset to its default.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Create plan | form valid | `POST /admin/plans` (`#createAdminPlan`) | Toast, close, `invalidate('app:plans')` | Toast with server message |
| Edit plan | form valid | `PATCH /admin/plans/:id` (`#updateAdminPlan`) — full form body | same | same |
| Archive / restore | — (no confirmation) | `PATCH /admin/plans/:id/archive` (`#archiveAdminPlan`) — server toggles `active` ↔ `archived` | Toast "archived"/"restored", reload | Toast |

## UI states
- **Empty:** no plans → empty table state with create prompt.
- Row shows status (`active`/`archived`), monthly and optional yearly price formatted in the plan's currency, subscriber count, private marker when `!isPublic`.
- **Submitting:** dialog buttons disabled.

## Realtime
None. Refresh-after-mutation via `invalidate('app:plans')`.

## Validation rules
| Field | Client rule | Server rule (`CreatePlanDto`) |
|---|---|---|
| name | required | string ≤ 50 |
| slug | required, `^[a-z0-9-]+$` | same regex, ≤ 50, unique |
| displayName | required | ≤ 100 |
| description | optional | ≤ 500 |
| priceMonthly | ≥ 0 | number 0–999999.99 |
| priceYearly | optional, ≥ 0 | optional, 0–999999.99 |
| currency | free text, maxlength 10 | ≤ 10, default `INR` |
| maxLocations / maxTeamMembers / maxOrdersPerMonth | ≥ 1 unless unlimited (`-1`) | int |
First failing rule is shown as a toast; there are no per-field errors.

## Navigation
- **Reached from:** admin sidebar.
- **Links / goes to:** none.

## Known issues and rebuild notes
- Archive has no confirmation and no warning when the plan has active subscribers.
- Feature keys are hardcoded in the page; they must match the backend plan-feature keys used by `@RequireFeature`/`SubscriptionGuard` (e.g. `api` gates the API-keys page). Source them from a shared constant.
- Currency is a free-text input; use a picker restricted to supported currencies.
- `dodoProductId` is not validated against Dodo; a wrong ID breaks checkout for that plan (`POST /subscription/checkout`).
- `GET /admin/plans/:id` (`admin.ts#getAdminPlanDetail`) has no caller. Limits render through `subscription.ts#formatLimit` (also used by billing and usage).
- Cross-cutting: [permissions-and-features.md](../../../../global/permissions-and-features.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-PLANS-MF-01` | P1 | Archive has no confirmation and no warning about active subscribers. | Confirm with the subscriber count. | Known issues |
| `ADMIN-PLANS-MF-02` | P1 | Plan feature keys are hardcoded. | Shared constant matching `@RequireFeature`. | Known issues |
| `ADMIN-PLANS-MF-03` | P1 | `dodoProductId` isn't validated; a wrong value breaks checkout for that plan. | Validate before save (needs backend work) or warn. | Known issues |
| `ADMIN-PLANS-MF-04` | P2 | Currency is free text. | Picker of supported currencies. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing at launch beyond the fixes above. | — | — |
