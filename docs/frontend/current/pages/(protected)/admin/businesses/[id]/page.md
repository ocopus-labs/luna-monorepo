# Admin business detail

- **Route:** `/admin/businesses/:id` · **File:** `frontend/src/routes/(protected)/admin/businesses/[id]/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / tenants

## Purpose
Inspect a single tenant: profile, settings, counts, subscription, team, orders, payments and audit trail. Perform admin interventions on it: edit, suspend/activate, soft-delete, transfer ownership, and log in as the owner.

## Access
- **Who:** `super_admin` (admin layout guard). All backend routes used are `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** any load failure is mapped to `error(404, 'Business not found')`. That includes 5xx and auth errors.

## Inputs
- **Route params:** `id`: business (restaurant) ID.
- **Query params:** none.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/businesses/:id` (`lib/api/admin.ts#getAdminBusinessDetails`) | `business` | **No `depends()` key.** See known issues. |
| first click on the Orders tab | `GET /admin/businesses/:id/orders?page&limit=20` (`#adminGetBusinessOrders`) | orders | Client-side. Cached 30 s per URL. Prev/next reload the page number. |
| first click on the Payments tab | `GET /admin/businesses/:id/payments?page&limit=20` (`#adminGetBusinessPayments`) | payments | Same. |
| first click on the Audit tab | `GET /admin/businesses/:id/audit-logs?page&limit=20` (`#adminGetBusinessAuditLogs`) | audit logs | Same. The backend default limit is 50; the UI sends 20. |

`business` fields used:
- identity: `name, slug, type, status, logo, description, createdAt`;
- `owner{id,name,email}`;
- `address{street,city,country,…}`, `contact{phone,email}`, `settings{currency,timezone,taxRate}`;
- `totalRevenue`;
- `_count{orders,payments,businessUsers,menuItems,tables}`;
- `subscriptions[]{plan{displayName,name},currentPeriodStart,currentPeriodEnd,status}`;
- `businessUsers[]{user{id,name,email},role,status}`.

## Client state
- Dialogs: `editDialogOpen`, `suspendDialogOpen`, `deleteDialogOpen`, `transferDialogOpen`. `isActioning` disables the action buttons.
- Edit form: `editName`, `editDescription`, `editStreet`, `editCity`, `editCountry`, `editPhone`, `editEmail`.
- Transfer: `newOwnerId`.
- Per tab (orders, payments, audit): rows, total, page, and a loaded flag. Tabs load lazily, once per visit.
- Money is formatted in `settings.currency`, falling back to USD.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Edit (save) | — | `PATCH /admin/businesses/:id` `{name, description, address:{street,city,country}, contact:{phone,email}}` (`#adminUpdateBusiness`) | toast; close; `invalidate('app:admin-businesses')` | toast with the error message |
| Suspend | `status !== 'suspended'`; confirm | `PATCH /admin/businesses/:id/status` `{status:'suspended'}` (`#updateAdminBusinessStatus`) | toast; invalidate | toast "Failed to suspend" |
| Activate | `status === 'suspended'` | same endpoint, `{status:'active'}` | toast; invalidate | toast |
| Delete | confirm ("Permanently delete…") | `DELETE /admin/businesses/:id` (`#adminDeleteBusiness`) | toast; `goto('/admin/businesses')` | toast |
| Transfer ownership | `newOwnerId` non-empty | `POST /admin/businesses/:id/transfer-ownership` `{newOwnerId}` (`#adminTransferOwnership`) | toast; close; invalidate | toast with the error message |
| Login as owner (impersonate) | the owner exists | `POST /admin/users/:ownerId/impersonate` (`#impersonateUser`) | toast; `goto('/<type>/<slug>/dashboard')` | toast "Failed to impersonate" |
| Open owner / team member | — | — | `/admin/users/:userId` | — |
| Tab paging | within bounds | the tab's GET with `page±1` | replace rows | toast "Failed to load …" |

Backend behaviour the UI must reflect:

| Action | Backend behaviour |
|---|---|
| Status | DTO allows `active \| suspended \| inactive \| deleted`. The change is audit-logged (`business.status_update`) and invalidates the access cache. The tenant then gets 403 `BUSINESS_SUSPENDED` / `BUSINESS_DELETED`. |
| Delete | **Soft delete**: sets `status='deleted'`. Nothing is erased, despite the "Permanently delete… cannot be undone" copy. |
| Transfer | `newOwnerId` must be a **user ID**: unknown → 404 "New owner not found". It sets `ownerId`, upserts the new owner's `BusinessUser` as `restaurant_owner` (permissions reset), and **demotes the previous owner to `manager`**. |
| Impersonate | Swaps the auth cookie for the target user's session (1 h) and stores the admin token in httpOnly `admin_session_token`. Stopping is `POST /admin/impersonate/stop` (only via `ImpersonationBanner`; see [admin README](../../README.md)). |

## UI states
- **Header actions:** Suspend and Activate are mutually exclusive based on `status`.
- **Optional profile rows:** contact, address, currency, timezone and tax rate rows appear only when the value is set. The subscription block appears only when there are subscriptions.
- **Tabs:** "Loading…" until first loaded; then an empty message ("No orders/payments/audit logs") or a table. Prev/next appear when `total > 20`.
- **Team tab:** counts `businessUsers`; empty "No team members".
- **Load failure:** always 404.

## Realtime
None.

## Validation rules
- Transfer: non-empty after trim (toast "Enter a user ID or email"). The backend accepts IDs only.
- Edit: no client validation. Backend body is an untyped object (no DTO), so nothing is validated server-side either.

## Navigation
- **Reached from:** `/admin/businesses` row; business links elsewhere in admin.
- **Links / goes to:** back to `/admin/businesses`; `/admin/users/:id`; `/<type>/<slug>/dashboard` after impersonation.

## Known issues and rebuild notes
- **Stale page after every mutation.** Edit, suspend, activate and transfer call `invalidate('app:admin-businesses')`, but this page's load doesn't `depends()` on that key. The detail (status, owner, fields) doesn't refresh until a reload. Invalidate this page's own data.
- **Edit replaces `address` wholesale** with `{street,city,country}`. Any other address fields (state, postal code, coordinates) are wiped. Verified: `admin.service.ts#adminUpdateBusiness` writes `address` and `contact` exactly as sent. Patch-merge, or edit the full address.
- **Delete copy is wrong:** it is a soft delete. Offer restore (status → active), or rename the action.
- **Transfer UX:** the prompt says "user ID or email", but only an ID works. The previous-owner demotion isn't disclosed. Use a user picker, and warn that the old owner becomes manager. Consider franchise-owned businesses (founding-owner rules are on the franchise side).
- **No inactive/deleted handling:** only suspended ↔ active is toggled. `inactive` and `deleted` businesses still show "Suspend".
- Impersonation navigates client-side right after the cookie swap. Use a hard navigation so every layout reloads as the target user. The stop-impersonation banner is broken (httpOnly cookie).
- Load errors are all reported as 404. Distinguish not-found from server or permission errors.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-BUSINESSES-ID-MF-01` | P0 | Edit replaces `address` and `contact` wholesale, wiping state, postal code and coordinates. | Send the full objects, or the backend merges. | `admin.service.ts#adminUpdateBusiness` |
| `ADMIN-BUSINESSES-ID-MF-02` | P1 | The page doesn't refresh after edit, status change or transfer. | Re-fetch this page's data. | Known issues |
| `ADMIN-BUSINESSES-ID-MF-03` | P1 | Transfer says *ID or email* but takes an ID, and doesn't disclose that the old owner becomes manager. | User picker (SA-02); disclose the demotion. | Known issues |
| `ADMIN-BUSINESSES-ID-MF-04` | P1 | Delete copy says *permanent*; inactive and deleted businesses still offer Suspend. | Accurate copy; status-aware actions. | Known issues |
| `ADMIN-BUSINESSES-ID-MF-05` | P1 | Impersonation navigates client-side and can't be stopped. | Hard navigation; working stop (ADMIN-USERS-SA-01). | Known issues |
| `ADMIN-BUSINESSES-ID-MF-06` | P2 | Every load error is a 404. | Distinguish not found from server errors. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-BUSINESSES-ID-SA-01` | P1 | Restore a deleted or inactive business: `PATCH /admin/businesses/:id/status {status: active}`. | existing | Backend behaviour table |
| `ADMIN-BUSINESSES-ID-SA-02` | P1 | User picker for transfer (`GET /admin/users?search=`). | existing | Known issues |
