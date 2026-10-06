# Team members

- **Route:** `/[business]/[slug]/team` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/team/+page.svelte` (+ `+page.ts`)
- **Area:** Team / people

## Purpose
List the business's team members, invite new ones, change a member's role, suspend/reactivate/remove members, edit per-member permissions, export the team as CSV, and clock the current user in or out of their own shift.

## Access
- **Who:** signed-in staff session with membership in the business. Shared shell, session and gating: see [global/](../../../../../global/).
- **Feature gate:** `team` (layout `ROUTE_FEATURE_MAP['/team']`; redirect to `dashboard?feature_disabled=team` when disabled; gating is skipped entirely when `enabledFeatures` is empty). Backend: `@RequireBusinessFeature('team')` on every route.
- **Sidebar:** Team section only shown to `owner`/`restaurant_owner`/`manager` (`sidebar-data.ts` `allowedRoles`). The route itself has no client role guard, so other roles can reach it by URL.
- **Backend roles per call:**

| Endpoint | Roles |
|---|---|
| `GET /team?status&limit&offset`, `GET /team/roles`, `GET /team/:id`, `/team/shifts/{clock-in,clock-out,current}` | any member (`GET /team` is also `@AllowInactiveBusiness`) |
| `GET /team/stats` | owner, franchise owner, manager |
| `GET /team/permissions` | restaurant owner, manager |
| `GET /team/export`, `GET /team/shifts/history` | super admin, franchise owner, owner, manager |
| `POST /team/invite`, `POST /team/add`, `PATCH /team/:id` | owner, franchise owner, manager. `PATCH /team/:id` (`UpdateTeamMemberDto {role?, status?, permissions?}`) runs the same `assertCanManage` / `assertCanAssignRole` / `assertCanGrant` checks, so a **manager can change a staff/accountant/viewer member's role, status and permissions through it**. The UI never calls it. |
| `PATCH /team/:id/role`, `PATCH /team/:id/permissions`, `POST /team/:id/{suspend,reactivate}`, `DELETE /team/:id` | owner, franchise owner only (suspend and delete are `@AllowInactiveBusiness`) |

- **UI checks:** `canModify(userRole)` (= not `viewer`/`accountant`) shows Invite, Edit, Suspend/Reactivate, Remove. `canManagePermissions` (`restaurant_owner`/`owner`/`manager`) additionally shows the permission editor, never for a `restaurant_owner` row. These checks do **not** match the backend: STAFF passes `canModify` and sees every action; managers see role/suspend/remove/permission actions that the backend rejects with 403.
- **Own row:** the page never compares rows with the session user, so your own row shows role/suspend/permission actions that always fail with `TEAM_SELF_EDIT`.
- **Redirects and guards:** none on the page. If `GET /team/stats` returns 403 (STAFF, VIEWER, ACCOUNTANT), the whole `Promise.all` in `load` rejects and the page renders with an empty list. The `error` field is returned but never displayed.

## Inputs
- **Route params:** `business`, `slug` (used by the parent layout only).
- **Query params:** `page` (default 1, min 1), `limit` (default 20, clamped to 1..100).
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:id/team?limit&offset` (`team.ts#getTeamMembers`) | Member page | Server `@HttpCacheTTL(60)` plus 30 s client GET cache (FE §4) |
| load | `GET /business/:id/team/stats` (`#getTeamStats`) | Stats | Loaded but **unused**: the stat cards are recomputed from the current page's members only. Role-gated (see Access). |
| load | `GET /business/:id/team/roles` (`#getAvailableRoles`) | Role list | Loaded but **unused**: the role pickers are hardcoded. |
| load | `GET /business/:id/team/permissions` (`#getPermissionTree`) | Categories, permissions, `roleDefaults` per role | `.catch(() => null)`; editor shows nothing without it |
| load | `GET /business/:id/team/shifts/current` (`#getCurrentShift`) | Caller's open shift | `.catch(() => null)` |

`depends('app:team')`. All in the universal `+page.ts`, so SSR on first hit and client on navigation.

## Client state
- `members` (copy of loaded page, mutated locally after actions), `currentShift`, `elapsedMins` (recomputed every 30 s while a shift is open).
- Filters: `searchQuery` (name/email substring, 300 ms debounce), `statusFilter` (`all`/`active`/`inactive`/`suspended`), `roleFilter` (`all`/`manager`/`staff`/`accountant`/`viewer`). All client-side over the **current page only**.
- Dialog state: invite form `{email, role (default staff), message}`, `editingMember`, suspend/remove targets, permission-editor `selectedMember`.
- Derived `stats` counts from `members`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Clock in | no open shift | `POST /team/shifts/clock-in` `{}` (`team.ts#clockIn`) | sets `currentShift`, toast | toast |
| Clock out | open shift | `POST /team/shifts/clock-out` `{}` (`#clockOut`; DTO also takes `notes?`) | clears shift, toast with duration (`durationMins`) | toast |
| Export | none in UI (backend: owner/manager) | `GET /api/business/:id/team/export` via raw `fetch` | downloads `team-YYYY-MM-DD.csv` | toast. **Always 404 (FE-02).** |
| Invite | `canModify`, email non-empty | `POST /team/invite` `{email, role, message?}` (`#inviteTeamMember`; DTO also accepts `customPermissions?`; `message` max 500) | toast with `result.message`, closes dialog. Appends `result.member` if present; backend returns `{invitation}`, so nothing is appended. | toast |
| Edit role | `canModify` | `PATCH /team/:id/role` `{role}` (`#updateMemberRole`) | replaces row with `result.member` | toast |
| Suspend | `canModify`, member `active`; confirm dialog with optional reason | `POST /team/:id/suspend` `{reason?}` (`#suspendTeamMember`) | replaces row | toast |
| Reactivate | `canModify`, member `suspended` | `POST /team/:id/reactivate` (`#reactivateTeamMember`) | replaces row | toast |
| Remove | `canModify`; confirm | `DELETE /team/:id` (`#removeTeamMember`) | removes row locally | toast |
| Edit permissions | `canModify && canManagePermissions`, member not `restaurant_owner` | `PATCH /team/:id/permissions` (`#updateMemberPermissions`, called from `permission-editor.svelte`) `{permissions: [...]}` or `{resetToRoleDefaults: true}` when the selection is empty | toast, closes, `invalidate('app:team')` | toast |
| Paginate | | `goto('?page=N&limit=L')` | reload | |

### Permission editor (`components/team/permission-editor.svelte`)
- Seeds `customPermissions` from `member.permissions`. All categories start expanded.
- A permission shows as granted if it is a role default **or** in `customPermissions`. Role-default switches are **disabled**, so a default can never be revoked.
- "Reset to Defaults" clears `customPermissions`. Save then sends `{resetToRoleDefaults: true}`, because the API rejects an empty list.
- Badges: "Role default" or "Custom" per permission. The category header shows the granted count.

## UI states
- **Loading:** SSR/navigation load only; no in-page skeleton.
- **Empty:** "No team members yet" with an Invite action if `canModify`. If filters exclude everything: "No members found".
- **Error:** load failure renders an empty list (indistinguishable from empty). Action errors are toasts.
- **Forbidden:** no 403 state. Actions the role can't perform return a generic toast.
- **Feature disabled:** layout redirect.
- **Per-action busy:** `isSubmitting` disables dialog buttons; clock buttons have their own busy flags.

## Realtime
None. Refresh-after-mutation: local list patching, plus `invalidate('app:team')` after a permissions save. That reload is served from the 30 s client cache and the 60 s server cache (FE §4), so saved permissions don't appear.

## Validation rules
- Client: invite email required (trimmed non-empty; no format check beyond `type=email`).
- Server rules the UI must surface (403 with `code`):

| Code | Rule |
|---|---|
| `TEAM_SELF_EDIT` | Nobody changes their own role, status or permissions (removing yourself is allowed) |
| `TEAM_TARGET_SENIOR` | Can't act on a member ranked above you (rank = max of direct role and franchise role) |
| `TEAM_OWNER_REQUIRED` | Only owners act on MANAGER or above |
| `TEAM_ROLE_ESCALATION` | Owners may assign any role ≤ their own; others only roles **strictly below** theirs. A manager can invite or assign only `staff`, `accountant`, `viewer` (rank 2/1). |
| `TEAM_PERMISSION_ESCALATION` | Can't grant a permission you don't effectively hold; the response includes `permissions: [...]` |
| `TEAM_FRANCHISE_OUTRANKS` | Can't add a user whose franchise role here outranks the assigned role |
| `LAST_OWNER` | The last *active* owner can't be demoted, suspended or removed |
| (400) | Empty `permissions` without `resetToRoleDefaults: true`; invalid role (assignable: `manager`, `staff`, `viewer`, `accountant`); can't modify the business owner's permissions |
| (403) | Team member plan limit reached |

Today `userFriendlyError` maps every 403 to "You don't have permission…" and drops the code and message. See [global/](../../../../../global/) for error handling.

## Navigation
- **Reached from:** sidebar Team → Members.
- **Links / goes to:** sidebar siblings `team/schedule`, `team/commissions`. No links out of the page.

## Design references
See [design-refs](../../../../../../design-refs/README.md): [R12](../../../../../../design-refs/R12-dashboard-team-time-tracker.png) (team list with per-person status, time tracker), [R08](../../../../../../design-refs/R08-pos-dashboard-kpis-low-stock.jpg) (staff on duty).
- **R12 team list with per-person status** → each member row carries a live attendance status (clocked in since HH:mm / off) from `StaffShift` records, not R12's task statuses. Visible to owner, franchise owner and manager (the roles that may read clock data), with `team` on. No API returns per-member on-duty state today (`TEAM-SA-08`).
- **R08 "N staff on duty"** → a count above the list, MANAGER+ with `team` on. Same data as the row status; no per-business count route exists (`getOnDutyCount` is unexposed; ANL-FR-16's `shifts/history` workaround).
- **R12 time tracker** → the caller's own clock widget: Clock in when `GET /team/shifts/current` is empty, otherwise the open shift's start time and a running elapsed time with Clock out (`POST /team/shifts/clock-out`, optional notes). Any member with `team` on; PRD 11 moves it to the shell (TEAM-FR-28). R12's pause maps to a break, which the backend doesn't model (`TEAM-SA-09`).
- **R12 "Add member"** → the Invite action, owner/franchise owner/manager only (`TEAM-MF-03`).

## Known issues and rebuild notes
- **Permission model mismatch.** The backend's effective permissions are `member.permissions ∩ roleDefaults` (`getEffectivePermissions`), so it is revoke-only. The editor does the opposite: it locks defaults on and lets you toggle only non-default permissions, which have no effect. The rebuild must show the effective set, allow revoking defaults, and send the full remaining list, or `resetToRoleDefaults: true` (FIX-LOG access batch, "Frontend follow-up").
- **Role pickers** are hardcoded to manager/staff/accountant/viewer for everyone. Filter by the actor (managers: staff/accountant/viewer only) and use `GET /team/roles`.
- **UI gating** must follow the backend matrix in Access. Role, suspend, reactivate, remove and permissions are owner/franchise-owner only. Invite and edit are for managers too. STAFF should see a read-only list.
- `GET /team/stats` 403 blanks the page for non-managers. Load it per role, and show stats from it rather than from the current page.
- Search and filters only cover the current page. Move them server-side or load everything.
- **Export** uses a relative `/api/...` URL and 404s (FE-02). Build it from `PUBLIC_API_BASE`, and hide it for STAFF.
- **Stale after save:** 60 s server `@HttpCacheTTL` plus the 30 s client cache (FE §4). Bypass or clear the cache after writes.
- The invite success handler expects `result.member`, but the backend returns `{invitation}`. Pending invitations are never listed. `POST /team/add` (add an existing user) has no UI.
- **Error codes:** handle the `TEAM_*` codes and `LAST_OWNER` explicitly (README rebuild requirements). `userFriendlyError` currently hides them.
- `/team/shifts/history` (owner/manager) has no UI caller.
- Unused client functions: `team.ts#getTeamMemberById` (`GET /team/:id`), `#addExistingUser` (`POST /team/add`), `#updateTeamMember` (`PATCH /team/:id`).
- Effective permissions (`lib/auth/roles.constants.ts#getEffectivePermissions`): owners always get their full role set; an empty stored list means role defaults; otherwise stored ∩ role defaults.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TEAM-MF-01` | P0 | Permission editor locks role defaults on and only toggles non-defaults, which the backend ignores (effective = stored ∩ defaults). Owners can't restrict a member at all. | Show the effective set; allow unticking defaults; send the full remaining list, or `{resetToRoleDefaults: true}`; never `[]` (400 "suspend the member instead"). | `permission-editor.svelte:56,197`; FIX-LOG access batch "Frontend follow-up"; `roles.constants.ts:430` |
| `TEAM-MF-02` | P0 | `GET /team/stats` 403s for STAFF/VIEWER/ACCOUNTANT and rejects the whole `Promise.all`, so the list renders empty. | Load stats only for owner/franchise owner/manager; a failing side call must not blank the list. | `team/+page.ts`; `team.controller.ts:129` |
| `TEAM-MF-03` | P1 | Actions gated by `canModify` (not viewer/accountant): STAFF sees every action; managers see role/suspend/reactivate/remove/permissions, which 403. | Gate per the backend matrix: invite/edit for owner, franchise owner, manager; role, permissions, suspend, reactivate, remove for owners (managers only via `PATCH /team/:id` on staff-tier rows). Read-only for STAFF and below. | `team/+page.svelte:322,557`; `team.controller.ts:174-345` |
| `TEAM-MF-04` | P1 | Role pickers hardcoded `manager/staff/accountant/viewer` for every actor. | Owners: any assignable role. Managers: `staff`, `accountant`, `viewer` only. Source from `GET /team/roles`. | `team.service.ts` `assertCanAssignRole`; README rebuild requirements |
| `TEAM-MF-05` | P1 | `userFriendlyError` collapses every 403 to a generic message. | Handle `TEAM_SELF_EDIT`, `TEAM_TARGET_SENIOR`, `TEAM_OWNER_REQUIRED`, `TEAM_ROLE_ESCALATION`, `TEAM_PERMISSION_ESCALATION` (list `permissions[]`), `TEAM_FRANCHISE_OUTRANKS`, `LAST_OWNER` (point to ownership transfer), plan member limit (upgrade prompt), `BUSINESS_SUSPENDED`. | `team.service.ts:108-223`, `:441`, `:532` |
| `TEAM-MF-06` | P1 | Own row shows role/status/permission actions that always fail. | Hide those on the caller's own row (self-remove stays allowed). | `team.service.ts` `assertCanManage` |
| `TEAM-MF-07` | P1 | Saves look lost: 60 s `@HttpCacheTTL` plus 30 s client GET cache on the reload. | Patch from the response; bypass caches when reloading after writes. | FE §4; `team.controller.ts:70` |
| `TEAM-MF-08` | P1 | Export uses relative `/api/...` and always 404s; shown to all roles. | Build from the API base; owner/franchise owner/manager only. | FE-02 |
| `TEAM-MF-09` | P1 | Load errors render as an empty team. | Distinct error state with retry. | `team/+page.ts` (`error` unrendered) |
| `TEAM-MF-10` | P2 | Stat cards computed from the current page; stats endpoint result unused. | Use `GET /team/stats`. | `team/+page.svelte` |
| `TEAM-MF-11` | P2 | Search and filters only cover the current page. | Server `?status=` plus server search, or load all. | `team.controller.ts:68` |
| `TEAM-MF-12` | P2 | Invite success expects `result.member`; backend returns `{message, invitation}`. | Read `invitation.status` (`added` vs pending) and refresh. | `team/+page.svelte:227`; `team.controller.ts:188` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TEAM-SA-01` | P0 | Revoke role-default permissions per member, plus "reset to defaults". | existing endpoint `PATCH /team/:id/permissions` | FIX-LOG access batch |
| `TEAM-SA-02` | P1 | Manager edits of staff-tier members (role, suspend/reactivate, permissions). | existing endpoint `PATCH /team/:id` (`#updateTeamMember`, unused) | `team.controller.ts:229` |
| `TEAM-SA-03` | P1 | Pending-invitations list with resend/cancel. | needs backend work (no list endpoint) | `team.service.ts#inviteByEmail` |
| `TEAM-SA-04` | P2 | Add an existing platform user. | existing endpoint `POST /team/add` (`#addExistingUser`, unused) | `team.controller.ts:203` |
| `TEAM-SA-05` | P2 | Custom permissions at invite time. | existing (`InviteTeamMemberDto.customPermissions`) | `invite-member.dto.ts` |
| `TEAM-SA-06` | P2 | Clock-in history for owners/managers; clock-out notes. | existing endpoints `GET /team/shifts/history`, `ClockOutDto.notes` | `team.controller.ts:370,396` |
| `TEAM-SA-07` | P2 | Member detail view. | existing endpoint `GET /team/:id` (`#getTeamMemberById`, unused) | `team.controller.ts:164` |
| `TEAM-SA-08` | P2 | Live on-duty status per member in the list (clocked in since HH:mm / off) and an "N on duty" count, MANAGER+. | needs backend work: a list of the business's active `StaffShift`s (a `status=active` filter on `GET /team/shifts/history`, or an `onDuty`/`clockedInAt` field on `GET /team`). `team.service.ts#getOnDutyCount` exists but no route exposes it; `shifts/history` has no status filter. | design-refs R12, R08 |
| `TEAM-SA-09` | P2 | Break (pause/resume) inside an open clock shift, with break time excluded from `durationMins`. | needs backend work: `StaffShift` has no break fields or endpoints | design-refs R12 |
