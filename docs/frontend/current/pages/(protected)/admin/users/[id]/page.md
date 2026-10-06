# Admin: user detail

- **Route:** `/admin/users/[id]` · **File:** `frontend/src/routes/(protected)/admin/users/[id]/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / identity

## Purpose
Inspect one user (profile, memberships, subscriptions, sessions, activity) and perform account-level admin actions: edit profile, change global role, ban/unban, reset password, force-verify email, disable 2FA, revoke sessions, impersonate, delete.

## Access
- **Who:** global `super_admin` (admin layout guard; others → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** load failure of any kind → `404 "User not found"`.

## Inputs
- **Route params:** `id` (user id).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/users/:id` (`lib/api/admin.ts#getAdminUserDetails`) | `user` with `role`, `banned`, `banReason`, `emailVerified`, `twoFactorEnabled`, `authMethods`, `lastLogin`, `_count {businessUsers, ownedRestaurants, orders, sessions}`, `businessUsers[]` (with restaurant), `subscriptions[]` | No `depends` key (see Known issues). |
| Sessions tab first open | `GET /admin/users/:id/sessions` (`#adminGetUserSessions`) | Active sessions (id, UA, IP, dates) | Loaded once per page visit. |
| Activity tab first open | `GET /admin/audit-logs?userId=:id&limit=20` (`#getAdminAuditLogs`) | Recent audit entries for this user | Loaded once. |

## Client state
- `user` derived from load data.
- Dialog flags: ban, delete, disable-2FA, impersonate, reset-password result, edit profile; shared `isActioning`.
- `sessions` / `sessionsLoaded`, `auditLogs` / `auditLogsLoaded`, `editName` / `editEmail`, `tempPassword`.
- Role picker options (`ADMIN_ROLE_OPTIONS`): `user`, `franchise_owner`, `super_admin`.
- UA is reduced to Mobile / Chrome / Firefox / Safari / Browser for display.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Edit profile | — | `PATCH /admin/users/:id/profile {name, email}` (`#adminUpdateUserProfile`) | Toast; close | Toast with message |
| Change global role | new ≠ current | `PATCH /admin/users/:id/role {role}` (`#updateAdminUserRole`) | Toast | Generic toast |
| Ban | not banned; confirm dialog with optional reason | `POST /admin/users/:id/ban {reason?}` (`#banAdminUser`) — FE-07 fixed | Toast | Generic toast |
| Unban | banned | `POST /admin/users/:id/unban {}` (`#unbanAdminUser`) | Toast | Generic toast |
| Reset password | — (no confirm) | `POST /admin/users/:id/reset-password` (`#adminResetPassword`) → `{temporaryPassword}` | Dialog shows the temporary password with copy-to-clipboard | Toast |
| Force-verify email | `!emailVerified` | `POST /admin/users/:id/verify-email` (`#adminForceVerifyEmail`) | Toast | Toast |
| Disable 2FA | `twoFactorEnabled`; confirm | `POST /admin/users/:id/disable-2fa` (`#adminDisable2FA`) | Toast | Toast |
| Revoke one session | sessions loaded | `DELETE /admin/users/:id/sessions/:sessionId` (`#adminRevokeSession`) | Remove from list | Toast |
| Revoke all sessions | ≥ 1 session | `DELETE /admin/users/:id/sessions` (`#adminRevokeAllSessions`) → `{count}` | Clear list; toast with count | Toast |
| Impersonate | `role !== 'super_admin'`; confirm | `POST /admin/users/:id/impersonate` (`#impersonateUser`) | Toast; `goto('/dashboard')` (client nav, unlike the list page's hard redirect) | Toast |
| Delete user | `role !== 'super_admin'`; confirm ("cannot be undone") | `DELETE /admin/users/:id` (`#adminDeleteUser`) | Toast; `goto('/admin/users')` | Toast with server message |
| Open business | membership row | link `/admin/businesses/:restaurantId` | | |

## UI states
- **Not found:** 404 page.
- Tabs: Admin Actions, Sessions (lazy), Businesses, Subscriptions, Activity (lazy). Lazy tabs show loading until fetched; empty lists show empty states.
- Ban reason shown when banned. Impersonate and Delete hidden for super admins; verify-email shown only when unverified; disable-2FA only when enabled.

## Realtime
None. Mutations call `invalidate('app:admin-users')`.

## Validation rules
| Action | Server rule |
|---|---|
| role | must be in `USER_ROLES` (`super_admin`, `franchise_owner`, `restaurant_owner`, `manager`, `staff`, `viewer`, `accountant`) |
| ban | cannot ban a super admin or yourself; `reason` string; optional `expiresIn` seconds ≥ 0 (not exposed in UI); revokes sessions, leaves memberships |
| delete | cannot delete a super admin; refused if the user owns businesses ("Transfer ownership first") |
| impersonate | target not super admin; no active impersonation already |

## Navigation
- **Reached from:** `/admin/users`, `/admin/subscriptions`, `/admin/businesses/[id]`.
- **Links / goes to:** `/admin/users`, `/admin/businesses/:id`, `/dashboard`.

## Known issues and rebuild notes
- **Page never refreshes after an action:** mutations call `invalidate('app:admin-users')`, but this page's loader has no `depends('app:admin-users')`, so ban/unban, role, verify and 2FA changes are not reflected until a full reload (e.g. the Ban button stays after banning). Rebuild: re-fetch the user after each mutation.
- **Role picker offers `user`**, which is not in `USER_ROLES` → 400. Offer only real global roles.
- Ban `expiresIn` (timed ban) is supported by the backend but not exposed.
- Reset password needs a confirmation step; the temporary password is shown once and must not be persisted.
- Impersonation stop is unreachable from the UI (see `/admin/users` doc).
- Errors are mostly generic toasts; surface server messages (e.g. delete refused because the user owns businesses, with a link to transfer ownership on `/admin/businesses/[id]`).
- `POST /admin/users/:id/{ban,unban}` (`admin.controller.ts:836,851`, listed in `routes.json`) replace the removed `/users/users/:userId/{ban,unban}` (FE-07; every legacy `/users/users*` route is gone). Ban revokes sessions, invalidates the access cache and is audited; memberships are untouched. All 15 Better Auth admin-plugin HTTP endpoints (`/api/auth/admin/*`) are disabled (`lib/auth/disabled-auth-paths.ts`), so the rebuild must not use the Better Auth admin client.
- Cross-cutting: [auth-and-session.md](../../../../../global/auth-and-session.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-USERS-ID-MF-01` | P0 | Impersonation started here can't be stopped. | See ADMIN-USERS-SA-01. | Known issues |
| `ADMIN-USERS-ID-MF-02` | P1 | The page doesn't refresh after ban, role, verify or 2FA actions. | Re-fetch the user after each mutation. | Known issues |
| `ADMIN-USERS-ID-MF-03` | P1 | The role picker offers `user`, which 400s. | Real global roles only (backend fix queued). | `users/[id]/+page.svelte:443`, FIX-LOG |
| `ADMIN-USERS-ID-MF-04` | P1 | Reset password has no confirmation. | Confirm; show the temporary password once. | Known issues |
| `ADMIN-USERS-ID-MF-05` | P1 | Errors are generic, for example a delete refused because the user owns businesses. | Show the server message with a link to transfer ownership. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-USERS-ID-SA-01` | P2 | Timed ban (`expiresIn` seconds) and show `banExpires`. | existing | `ban-user.dto.ts` |
