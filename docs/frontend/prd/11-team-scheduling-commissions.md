# PRD 11 — Team, scheduling and commissions

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Shorthand: **F§2** roles & permissions, **F§4** capability map, **F§6** data fetching, **F§7** errors, **F§12** formatting/timezone, **F§13** design system.

## 1. Problem and goals

Owners manage who can work in the business and what they may do; managers run the rota; salons pay commission (deferred at launch: decision 2026-10-06, restaurant-only launch; §5.7). Today the permission editor can't revoke anything (TEAM-MF-01), a STAFF user opening Team sees an empty list (stats 403 blanks the page), every role sees actions the backend refuses, every `TEAM_*` code is collapsed into "You don't have permission", the schedule is gated on the wrong feature and computed in the browser's timezone, and commission reads are ungated.

| # | Goal (measurable at launch) |
|---|---|
| G1 | An owner can revoke any role-default permission from a member, and the member's effective permissions reflect it on the next request. |
| G2 | Every backend team rule (self-edit, seniority, owner-required, escalation, franchise-outranks, last owner, plan limit) has a specific message; 0 generic 403 toasts in the team e2e suite. |
| G3 | No action is offered that the backend will refuse for that actor and target (role × target matrix test). |
| G4 | Roster and leave periods are computed in the business timezone; a user in a different browser timezone sees the same week boundaries. |
| G5 | Schedule is reachable iff `scheduling` is enabled. (Commissions, reachable iff `appointments` is enabled and the role is in `PAYROLL_ROLES`, are deferred at launch.) |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per F§2. Rank (backend `ROLE_RANK`): SUPER_ADMIN 6 > FRANCHISE_OWNER 5 > BUSINESS_OWNER (`RESTAURANT_OWNER`) 4 > MANAGER 3 > STAFF = ACCOUNTANT 2 (VIEWER removed 2026-10-07). A member's rank for seniority checks = max(direct role, franchise role here). "Owner" below = owner roles (SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER).

**Team (feature `team`):**

| Capability | Backend `@BusinessRoles` | Rebuild UI |
|---|---|---|
| List members, `GET /team/roles`, `GET /team/:id`, clock in/out, current shift | any member | any member (read-only list for STAFF and below) |
| `GET /team/stats` | owner, franchise owner, manager | load only for these |
| `GET /team/permissions` (tree + role defaults) | business owner, manager | load only for these (and franchise owner if BE-TEAM-03 lands) |
| Export, `GET /team/shifts/history` | SUPER_ADMIN, franchise owner, owner, manager | same |
| Invite, `PATCH /team/:id {role?, status?, permissions?}` | owner, franchise owner, manager, subject to the rules in §5.2 | managers act only on staff-tier targets through `PATCH /team/:id` |
| `PATCH :id/role`, `PATCH :id/permissions`, suspend, reactivate, remove | owner, franchise owner only | owners only |
| Set or change own manager approval PIN (till discount approval, decision 2026-10-06) | **new (BE-POS-03):** owner, franchise owner, manager | same (TEAM-FR-52) |
| Reset another member's approval PIN | **new (BE-POS-03):** owner, franchise owner | owners only (TEAM-FR-53) |

**Schedule (feature `scheduling`, which depends on `team`):**

| Capability | Backend | Rebuild UI |
|---|---|---|
| Roster, templates (read), leave requests (create; read own) | owner, franchise owner, manager, STAFF | same; STAFF read-only roster + own leave |

Clock in/out is a `team` capability, not a `scheduling` one (Q26): it works with scheduling off.
| Create templates/shifts/bulk, conflicts, approve/reject leave, overtime, read all leave | owner, franchise owner, manager | same |
| VIEWER, ACCOUNTANT | none | no nav entry; forbidden state by URL |

**Commissions (feature `appointments`), deferred at launch (decision 2026-10-06: restaurant-only launch; TEAM-FR-45..51):**

| Capability | Backend | Rebuild UI |
|---|---|---|
| Report and statements | `PAYROLL_ROLES`: SUPER_ADMIN, franchise owner, business owner, manager, ACCOUNTANT | same |
| Set staff rate (`PUT …/rate`) | `RATE_ROLES`: SUPER_ADMIN, franchise owner, business owner | same |

Sources: [team](../current/pages/(protected)/[business]/[slug]/team/page.md#access), [team/schedule](../current/pages/(protected)/[business]/[slug]/team/schedule/page.md#access), [team/commissions](../current/pages/(protected)/[business]/[slug]/team/commissions/page.md#access). Gates via `can(action, target?)` (F§4); the target-aware rules of §5.2 live in `packages/domain` next to the capability map.

## 3. Scope

- **In:**
  - [team](../current/pages/(protected)/[business]/[slug]/team/page.md): members list, stats, invite, member edit (role, status, permissions), suspend/reactivate/remove, export, member detail, clock in/out, clock history.
  - [team/schedule](../current/pages/(protected)/[business]/[slug]/team/schedule/page.md): week roster, shifts, templates, bulk shifts, conflicts, leave requests and approvals, overtime.
  - [team/commissions](../current/pages/(protected)/[business]/[slug]/team/commissions/page.md): monthly report, statements, staff rates. **Deferred at launch** (see Out).
- **Out / non-goals:**
  - **Commissions** (report, statements, staff rates; TEAM-FR-45..51) and the **appointment impact on leave approval** (part of TEAM-FR-41): deferred (decision 2026-10-06: restaurant-only launch). Commission is attributed only on appointment checkout, and the launch business types (`restaurant`, `cafe`, `bar`, `food_truck`) don't offer `appointments`. The backend keeps both; they return with the post-launch salon vertical (PRD 12). Team, permissions, clock and schedule stay in launch scope.
  - Ownership transfer UI (business ownership; franchise transfer is admin-only per FIX-LOG 2026-10-05).
  - `POST /team/add` (add existing user by id): no user lookup exists; invite by email already adds existing users (`invitation.status: 'added'`).
  - Payroll export (`TEAM-COMMISSIONS-SA-02`), fixed leave-type list (`TEAM-SCHEDULE-SA-05`) — GAPS §5 post-launch.
  - Commission on walk-in POS orders (no performer; SALON spec Phase 4).
  - Per-service commission editing (lives in the catalog, PRD 08 `CAT-FR-22`).
  - Managers assigning the `accountant` role (Q24).
  - The till approval itself (PRD 03); this PRD only owns setting and resetting the PIN.

## 4. User stories

- `TEAM-US-01`: As an owner, I want to invite staff with the right role and remove permissions they shouldn't have.
- `TEAM-US-02`: As a manager, I want to invite and manage staff and viewers without being offered actions I'm not allowed to take.
- `TEAM-US-03`: As any member, I want to clock in and out and see my shift time.
- `TEAM-US-04`: As a manager, I want to build the week's rota from templates, see conflicts, and copy last week.
- `TEAM-US-05`: As staff, I want to request leave and see its status.
- `TEAM-US-06`: As a manager, I want to approve leave knowing which appointments it affects. (Deferred at launch: restaurant-only.)
- `TEAM-US-07`: As an owner or accountant, I want each stylist's commission for the month, line by line. (Deferred at launch: restaurant-only.)
- `TEAM-US-08`: As an owner, I want to set a stylist's commission rate knowing it only affects future work. (Deferred at launch: restaurant-only.)

## 5. Functional requirements

### 5.1 Team list

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-01` | Team pages are gated on `team`; `FEATURE_DISABLED` renders feature-disabled. Nav shows Team to every member with the feature (list is readable by all). | `team` off: no nav, URL renders feature-disabled. | GAPS-36; team "Feature gate" |
| `TEAM-FR-02` | Settled loads (F§6): members, stats (only for roles allowed), roles, permission tree (only for roles allowed), current shift. A failing side call never blanks the list. | As STAFF: list renders, no `/team/stats` or `/team/permissions` request. Stats 500 for a manager: list renders, stats show error with retry. | `TEAM-MF-02`, `TEAM-MF-09`; GAPS-13 |
| `TEAM-FR-03` | Stats cards from `GET /team/stats`, never the loaded page. | 3 pages of members: "Active" equals the stats response. | `TEAM-MF-10` |
| `TEAM-FR-04` | Server `status` filter, search and pagination in the URL; search runs on the server (BE-TEAM-04) or, until then, over the complete member list loaded by paging through. | A member on page 2 is found by name search. | `TEAM-MF-11`; GAPS-17 |
| `TEAM-FR-05` | Export (owner, franchise owner, manager) via the URL builder and blob download. | Production build downloads `team-YYYY-MM-DD.csv` (business-tz date); not shown to STAFF/ACCOUNTANT. | `TEAM-MF-08`; FE-02; GAPS-52 |
| `TEAM-FR-06` | Member detail (`GET /team/:id`): role, status, effective permissions (read-only for non-owners), joined/invited dates, franchise role if any. | Opening `?member=:id` deep-links the detail. | `TEAM-SA-07` |
| `TEAM-FR-07` | Mutations patch the row from the response and invalidate `team.*` keys; no 60 s server TTL or client cache can revert them. | Suspend a member, refetch → still suspended. | `TEAM-MF-07`; GAPS-15; BE-46 |
| `TEAM-FR-54` | Live on-duty status (owner, franchise owner, manager; `team` on): each member row shows "On duty since HH:mm" (business tz) or "Off", and the list header shows "N on duty". Both come from the server's list of the business's active `StaffShift`s (BE-DR-03); the count is the server's, never counted from the loaded page. Until BE-DR-03 ships, no on-duty column or count renders. STAFF, ACCOUNTANT and VIEWER see neither. | With BE-DR-03, given 3 members clocked in (one at 09:05 IST), the header shows "3 on duty" and that row shows "On duty since 09:05"; on page 2 the count is still 3. A member who clocks out shows "Off" after refetch. As STAFF: no on-duty column and no active-shift request. Without BE-DR-03: no on-duty UI and no request. | `TEAM-SA-08`, design-refs R12, R08, BE-DR-03 |

### 5.2 Member management rules

The actor (`A`) acting on target member (`T`). Every rule below is enforced by the backend; the UI hides or disables the action **before** the request and still handles the code if it comes back.

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-08` | **No self-edit:** on A's own row, role, status and permission actions are hidden; "Leave business" (self-remove) stays available. `TEAM_SELF_EDIT` → "You can't change your own role, status or permissions." | Own row shows only Leave; forcing a self role change returns the code and that message. | `TEAM-MF-06`; README codes |
| `TEAM-FR-09` | **Seniority:** actions on T are hidden when rank(T) > rank(A) (rank = max of direct and franchise role). `TEAM_TARGET_SENIOR` → "This member ranks above you." | A manager sees no actions on an owner row or a member who is a franchise owner here. | README codes; team "Validation rules" |
| `TEAM-FR-10` | **Owners only on MANAGER and above:** if rank(T) ≥ MANAGER and A is not an owner, no actions. `TEAM_OWNER_REQUIRED` → "Only an owner can change a manager or owner." | Manager sees no actions on another manager's row. | README codes |
| `TEAM-FR-11` | **Role pickers (invite and edit)** offer only roles A may assign: owners any assignable role ≤ their rank (`manager`, `staff`, `accountant`); non-owners (managers) at most **staff** (Q24: never `accountant`, which carries `billing:refund`), and of those only roles **whose default permissions are all within A's effective permissions**. Role list from `GET /team/roles`. `TEAM_ROLE_ESCALATION` → "You can't assign the {role} role." | Owner picker: manager, staff, accountant, viewer. Manager picker: staff, viewer, never accountant, even for a manager holding every accountant permission. A manager whose own `staff` defaults were revoked is not offered staff. A manager forcing `role: accountant` by direct request gets `TEAM_ROLE_ESCALATION` (BE-TEAM-05). | `TEAM-MF-04`; GAPS-39; IDT-02; Q24; README "Managers' invite role picker"; `team.service.ts#assertCanAssignRole`, `#assertCanGrant`; BE-TEAM-05 |
| `TEAM-FR-12` | **Permission subset:** A can grant only permissions A effectively holds. `TEAM_PERMISSION_ESCALATION` lists the returned `permissions[]` by label: "You can't grant: …". | Manager restoring a default they lack → message lists it by its label. | `TEAM-MF-05`; README codes |
| `TEAM-FR-13` | **Franchise outranks:** when inviting a user whose franchise role here outranks the chosen role, `TEAM_FRANCHISE_OUTRANKS` → "This person already has a higher franchise role here; they don't need a separate role." | Invite a franchise owner of the parent franchise as staff → message shown, dialog stays open. | README codes |
| `TEAM-FR-14` | **Last owner:** for the last active owner, Demote, Suspend and Remove are disabled with "Add another owner first." `LAST_OWNER` → same message. | Single-owner business: owner row actions disabled with the explanation. | `TEAM-MF-05`; README codes |
| `TEAM-FR-15` | **Owners act through the owner routes** (`PATCH :id/role`, `PATCH :id/permissions`, suspend, reactivate, remove). **Managers act through `PATCH /team/:id`** (role, status, permissions) on staff-tier targets only (STAFF, ACCOUNTANT, VIEWER) and can't suspend/remove via owner routes. | As manager on a staff row: change role to viewer and suspend succeed through `PATCH /team/:id`; no Remove action. As owner: Remove present. | `TEAM-MF-03`, `TEAM-SA-02`; `team.controller.ts:229` |
| `TEAM-FR-16` | Suspend (optional reason ≤ 500) and reactivate with confirm; remove with confirm stating the consequences for the member's future shifts. The commission and appointment consequences ("unpaid commission remains payable", "future appointments become unassigned") are shown only when `appointments` is enabled, which no launch business type offers (deferred: restaurant-only launch). | Remove dialog names the member's future shifts; at launch it mentions neither commission nor appointments; after remove the member is gone from the list. | team actions; SCH-09 |
| `TEAM-FR-17` | Plan member limit: the limit 403 shows "Team member limit reached ({current}/{limit})" with an upgrade link for owners. Detected by code once BE-TEAM-01 lands, by message until then. | At the limit, invite shows the upgrade state, not "permission denied". | `TEAM-MF-05`; GAPS-38 |
| `TEAM-FR-18` | `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` on any team call render the shell state (F§7). Suspend, remove and list still work in an inactive business (`@AllowInactiveBusiness`). | Suspended business: owner can still list, suspend and remove members. | GAPS-10; team controller |

### 5.3 Invite

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-19` | Invite form: email (valid, trimmed, lower-cased), role (TEAM-FR-11), message ≤ 500, optional custom permissions (subset of the role's defaults ∩ A's effective set, P2). | Invalid email blocks submit; 501-char message refused. | team "Invite"; `TEAM-SA-05` |
| `TEAM-FR-20` | The response is `{message, invitation: {email, role, status}}`. `status: 'added'` → "Added {email} as {role}" and the list refreshes; otherwise "Invitation sent to {email}". The UI never reads `result.member`. | Inviting an existing platform user adds them to the list; a new email shows "Invitation sent". | `TEAM-MF-12` |
| `TEAM-FR-21` | Pending invitations list with resend and cancel, shipped only when BE-48 (pending-invitations endpoint) lands; hidden otherwise. | Without BE-48: no Pending tab. | `TEAM-SA-03`; BE-48 |

### 5.4 Permission editor

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-22` | The editor shows the target's **effective** permissions, grouped by the tree's categories: for a non-owner, stored list empty → role defaults; otherwise stored ∩ role defaults (same function as `getEffectivePermissions`, in `packages/domain`). Only the role's default permissions are listed as toggles; others aren't shown (they can't take effect). | A staff member with stored `[orders:read]` shows only that ticked among staff defaults. | `TEAM-MF-01`; `roles.constants.ts#getEffectivePermissions` |
| `TEAM-FR-23` | Every role default can be **revoked** (unticked) and restored. | Unticking `operations:create` for a staff member and saving removes it from their effective set; the member then gets 403 on order create. | `TEAM-MF-01`, `TEAM-SA-01`; GAPS-39 |
| `TEAM-FR-24` | Save sends: `{resetToRoleDefaults: true}` when the remaining set equals the role defaults; `{permissions: remaining}` for a non-empty strict subset; **never `[]`**. With nothing ticked, Save is disabled with "A member needs at least one permission. Suspend them instead." and a Suspend shortcut. | Contract tests for the three cases; no request ever has `permissions: []`. | `TEAM-MF-01`; FIX-LOG access batch "Frontend follow-up"; GAPS-39 |
| `TEAM-FR-25` | "Reset to role defaults" sends `{resetToRoleDefaults: true}`. | After reset, effective = defaults. | permission editor |
| `TEAM-FR-26` | The editor is unavailable on owner rows ("Owners always have every permission"), on A's own row, and for targets A may not manage (TEAM-FR-09/10). Owners use `PATCH :id/permissions`; managers use `PATCH /team/:id {permissions}`. | Owner row: no Permissions action; manager editing staff uses `PATCH /team/:id`. | team "Validation rules" (400 on owner); TEAM-FR-15 |
| `TEAM-FR-27` | Permission labels come from the tree and the vertical vocabulary (`getResourceLabel`), never raw keys. | A restaurant shows "Orders: create" for `operations:create`. (The salon label "Appointments: create" is deferred with the salon vertical.) | CLAUDE.md permissions rule; GAPS-48 |

### 5.5 Clock in / out

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-28` | Clock in/out is available to every member (with `team` on, regardless of `scheduling`; Q26) from the app shell, not only the Team page. Shows the open shift's start time and elapsed duration (business tz). | STAFF can clock in from the shell; reload keeps the open shift (`GET shifts/current`). With `team` on and `scheduling` off, clock in/out still works. | team "Clock in/out"; Q26 |
| `TEAM-FR-29` | Clock out accepts optional notes (≤ 500) and shows the server `durationMins`. Double submit sends one request; a 400 (no open shift / already open) refreshes the state. | Clock out twice quickly → one request; state matches the server. | `TEAM-SA-06` |
| `TEAM-FR-30` | Clock history (owner, franchise owner, manager) from `GET /team/shifts/history`, filterable by member and date range (business-tz `[start, nextDayStart)`). | A clock-in at 23:30 local appears on that local day. | `TEAM-SA-06`; GAPS-46 |
| `TEAM-FR-55` | Breaks inside an open clock shift: the clocked-in member can Start break and End break from the shell clock control (TEAM-FR-28); while on break it shows "On break since HH:mm" (business tz). The server excludes break time from `durationMins`; clock-out (TEAM-FR-29) and history (TEAM-FR-30) show worked and break minutes from the response. Ships only with BE-DR-04 (break fields and pause/resume endpoints on `StaffShift`; clocking out while on break closes the break server-side); until then no break control renders. | With BE-DR-04, a 09:00–17:00 shift with a 30-minute break shows 450 worked and 30 break minutes after clock-out, both from the server. Double-tapping Start break sends one request. Without BE-DR-04: no break control. | `TEAM-SA-09`, design-refs R12, BE-DR-04 |

### 5.6 Schedule

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-31` | Schedule is gated on **`scheduling`** (not `team`) by nav, route and capability map, which maps the rebuild route to `scheduling` regardless of the registry's `/schedule` route string. | `team` on, `scheduling` off: no Schedule nav; URL renders feature-disabled; no roster request. | `TEAM-SCHEDULE-MF-01`; GAPS-36; cat X-10; `feature-registry.ts` (`dependsOn: ['team']`) |
| `TEAM-FR-32` | Role gating per §2: STAFF read-only roster + own leave; ACCOUNTANT forbidden. | STAFF sees no Add shift/New template/Approve; VIEWER gets the forbidden state. | `TEAM-SCHEDULE-MF-02` |
| `TEAM-FR-33` | Week view in the **business timezone**: `?week=YYYY-MM-DD` (Monday), "today" from `todayInZone`; roster query `startDate`/`endDate` are business-tz date keys. Never `toISOString()` on a local `Date`. | Browser in UTC-8, business in Asia/Kolkata at 06:00 IST Monday: the grid shows that Monday as today. | `TEAM-SCHEDULE-MF-05`; GAPS-46; F§12 |
| `TEAM-FR-34` | Rows = every **active** member (paged through, no 100 cap); suspended members excluded. | 130 active members → 130 rows. | `TEAM-SCHEDULE-MF-07`; SCH-19 |
| `TEAM-FR-35` | Add shift (MGR+): member, date, start/end `HH:mm` (24 h), optional template (copies times), notes. Overnight shifts (end ≤ start, ending the next day) are allowed with a warning (Q25): "Overnight shift: it ends the next day." (The extra "won't count toward booking availability yet" wording applies only with `appointments`, deferred at launch; booking availability ignores overnight shifts until SCH-19 is fixed.) Start = end is refused. | 22:00–02:00 saves after the warning is shown, renders on the start day with a "+1 day" marker. (The appointment-availability part of SCH-19 is deferred with PRD 12.) 09:00–09:00 is refused. | team/schedule validation; SCH-19; Q25 |
| `TEAM-FR-36` | A 409 conflict shows the returned conflicting shifts (member, date, times) in the dialog; the dialog stays open. Optional pre-check with `GET /schedule/conflicts` before submit. | Overlapping shift → list of conflicts visible; no generic toast. | `TEAM-SCHEDULE-MF-06` |
| `TEAM-FR-37` | Templates (MGR+): name 1–100, start/end `HH:mm`, colour from the categorical palette (F§13; ≤ 20 chars stored), break 0–120 min. Edit/delete ship only with BE-48. | Break 150 refused. Without BE-48 no edit/delete controls. | team/schedule validation; `TEAM-SCHEDULE-SA-01`; BE-48 |
| `TEAM-FR-38` | Shift edit/delete ship only with BE-48; until then the cell shows the shift read-only. | — | `TEAM-SCHEDULE-SA-01`; BE-48; SCH-30 |
| `TEAM-FR-39` | Bulk shifts (MGR+): "Copy previous week" and "Apply template to members × days" via `POST /schedule/shifts/bulk`, ≤ 200 shifts per request; per-shift results/conflicts shown. | Copying a 40-shift week sends one request and lists any conflicts by row. | `TEAM-SCHEDULE-SA-03`; SCH-26 |
| `TEAM-FR-40` | Leave request (any rostered role): type (free text ≤ 50 with suggestions), start ≤ end (business-tz dates), reason ≤ 500. STAFF see their own requests and status. | End before start blocked. STAFF list contains only their own. | team/schedule validation |
| `TEAM-FR-41` | Leave approval (MGR+, `pending` only) with a confirm step. A manager can't approve their own request (owners can). Approve and reject both refresh. **The appointment impact is deferred (decision 2026-10-06: restaurant-only launch):** listing the member's appointments in the range (`GET /appointments?from&to` filtered by staff; server list once SCH-14 lands) with an "I'll reassign or cancel these" confirmation applies only when `appointments` is enabled, which no launch business type offers. | At launch: approving leave shows a plain confirm and makes no `/appointments` request. Own request: no Approve for a manager. Post-launch (with `appointments`): approving leave over 2 booked appointments shows both with links to the diary. | `TEAM-SCHEDULE-SA-02`, `-MF-08`; SCH-14, SCH-21 |
| `TEAM-FR-42` | Overtime report (MGR+) for the visible week from `GET /schedule/overtime`. | Report renders per member; hidden for STAFF. | `TEAM-SCHEDULE-SA-04` |
| `TEAM-FR-43` | Post-write reloads bypass caches; per-action busy state (not one shared flag). | New shift visible immediately after save; template save doesn't disable the leave dialog. | `TEAM-SCHEDULE-MF-04`, `-MF-08` |
| `TEAM-FR-44` | Every load failure renders its own state (error / forbidden / feature-disabled), never an empty grid. | Roster 403 → forbidden; 500 → error with retry. | `TEAM-SCHEDULE-MF-03` |
| `TEAM-FR-56` | Today's attendance against the roster (owner, franchise owner, manager; `scheduling` and `team` on): in the week view's today column (business tz), each member rostered today shows "Clocked in HH:mm" when they have an open shift, else "Not clocked in" (with the `warning` token and text once their rostered start has passed). Data: `GET /schedule/roster` plus the server's list of active `StaffShift`s (BE-DR-03); no count is derived from paged data. Until BE-DR-03 ships, no attendance state renders. STAFF see no attendance. | With BE-DR-03, given A rostered 09:00 and clocked in at 08:55 and B rostered 09:00 with no open shift, at 09:30 IST A shows "Clocked in 08:55" and B "Not clocked in" with the warning. Other days show no attendance. As STAFF: no attendance and no active-shift request. | `TEAM-SCHEDULE-SA-06`, design-refs R08, R12, BE-DR-03 |

### 5.7 Commissions

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-45` | **Deferred (decision 2026-10-06: restaurant-only launch).** Gated on `appointments` and `PAYROLL_ROLES` (incl. ACCOUNTANT); others get the forbidden state and no nav entry. | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: STAFF: no nav, forbidden by URL, no report request. ACCOUNTANT: report renders. | `TEAM-COMMISSIONS-MF-01`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-46` | **Deferred (decision 2026-10-06: restaurant-only launch).** Month navigation `?month=YYYY-MM`; the query uses the half-open `[from, to)` UTC instants of zoned midnight on the 1st of the month and the next month in the business timezone (DST-safe, via client-core tz utils). | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: For Asia/Kolkata (launch default), March: `from` = 18:30Z on 28 Feb, `to` = 18:30Z on 31 Mar. The code stays zone-generic: a unit test with America/New_York gives `from` = 05:00Z on 1 Mar, `to` = 04:00Z on 1 Apr. | team/commissions "Data loaded"; F§12; FIX-LOG 2026-10-06 (India-only launch); FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-47` | **Deferred (decision 2026-10-06: restaurant-only launch).** Report per member: rate type/value, total, basis, line count; money is `MoneyByCurrency` and is never summed across currencies; effective rate shown only for single-currency rows. Removed members still appear (labelled "Removed"). | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: Two-currency fixture shows two totals, no combined figure. | team/commissions "Known issues"; GAPS-47; SCH-09; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-48` | **Deferred (decision 2026-10-06: restaurant-only launch).** Statement dialog: item, order number linked to the order page, basis, rate type/value, amount, source (`service` override vs `staff` rate), earned time (business tz). | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: Clicking an order number opens `/orders/:orderId`. | `TEAM-COMMISSIONS-SA-01`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-49` | **Deferred (decision 2026-10-06: restaurant-only launch).** Lines on cancelled or refunded orders are flagged, with a "net of cancelled/refunded" subtotal next to the server total, until BE-42 writes reversal lines; afterwards reversal lines show as negative rows. Requires the order status on each line (BE-TEAM-02) if BE-42 isn't deployed. | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: A line whose order was refunded shows a "Refunded" flag and is excluded from the net subtotal. | `TEAM-COMMISSIONS-MF-03`; SCH-08; BE-42; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-50` | **Deferred (decision 2026-10-06: restaurant-only launch).** Set rate (`RATE_ROLES` only): type percentage / flat / none; value ≥ 0, ≤ 2 dp; percentage ≤ 100; flat ≤ 99,999,999 and a warning when above the highest service price; "none" sends `{commissionType: null}` and is distinct from 0 ("on commission, earns nothing"). Copy: "Applies to future work; commission already earned is unchanged." Rate precedence copy: "A per-service rate in the catalog overrides this." | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: 150% refused; flat 1e8 refused; none vs 0 produce different requests. | `TEAM-COMMISSIONS-MF-04`, `-MF-05`; SCH-12; SALON spec Phase 4; PRD 08 `CAT-FR-22`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `TEAM-FR-51` | **Deferred (decision 2026-10-06: restaurant-only launch).** Server messages (>100%, decimals, `to` ≤ `from`) are shown per field; load errors render an error state, never "nobody earned anything". | At launch: no Commissions nav entry or rate control, `/team/commissions` renders 404 (00 `FND-FR-114`), and no `…/commissions*` request is made. Post-launch: Force 500 → error with retry. | `TEAM-COMMISSIONS-MF-02`, `-MF-04`; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.8 Manager approval PIN

Supports the till approval flow in PRD 03 (decision 2026-10-06, manager PIN approval; Q41): a manager approves an over-cap discount on the cashier's device with a PIN, never their login.

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TEAM-FR-52` | Owners, franchise owners and managers set or change **their own** approval PIN from their member detail ("Approval PIN" section): 4–6 digits, entered twice, never displayed or prefilled; trivially weak PINs (all one digit, ascending/descending runs such as `1234`) are refused client- and server-side; changing an existing PIN requires the current PIN or account password. The server stores only a hash (BE-POS-03). The section shows "PIN set on {date}" or "No PIN: you can't approve discounts at the till". STAFF, ACCOUNTANT and VIEWER don't see the section. | Given a manager with no PIN, when they save `4827` twice, then the section shows "PIN set" and no response or client storage contains the PIN. `1111` and `1234` are refused with "Choose a less predictable PIN". As STAFF: no Approval PIN section and `PUT` returns 403. | Q41; FIX-LOG 2026-10-06 (manager PIN approval); BE-POS-03; PRD 03 |
| `TEAM-FR-53` | Owners (business owner, franchise owner) can **reset** a manager's PIN from that member's row (confirm dialog); the PIN is cleared and the manager must set a new one before approving. Suspending or removing a member invalidates their PIN. Set, change and reset are audited (actor, target, time; never the PIN). | Given an owner resets a manager's PIN, then that manager's next till approval fails with the "no PIN" state (PRD 03) and an audit row exists. A manager sees no Reset action on other rows. A suspended manager's PIN is rejected at the till. | Q41; BE-POS-03 |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`):

| Method + path | Use |
|---|---|
| `GET team?status&limit&offset` · `GET team/stats` · `GET team/roles` · `GET team/permissions` · `GET team/:id` · `GET team/export` | team reads |
| `POST team/invite {email, role, message?, customPermissions?}` → `{message, invitation}` | invite |
| `PATCH team/:id {role?, status?, permissions?}` | manager path |
| `PATCH team/:id/role` · `PATCH team/:id/permissions {permissions} \| {resetToRoleDefaults: true}` · `POST team/:id/suspend {reason?}` · `POST team/:id/reactivate` · `DELETE team/:id` | owner path |
| `POST team/shifts/clock-in` · `POST team/shifts/clock-out {notes?}` · `GET team/shifts/current` · `GET team/shifts/history` | time clock |
| `GET schedule/roster?startDate&endDate` · `GET/POST schedule/templates` · `POST schedule/shifts` · `POST schedule/shifts/bulk` · `GET schedule/conflicts` · `GET/POST schedule/leave-requests` · `PATCH schedule/leave-requests/:id/{approve,reject}` · `GET schedule/overtime` | schedule |
| `GET commissions?from&to` · `GET commissions/staff/:businessUserId?from&to` · `PUT commissions/staff/:businessUserId/rate` | commissions (deferred at launch) |
| **BE-POS-03 (proposed):** `PUT team/me/approval-pin {pin, currentPin? \| password?}` · `DELETE team/:id/approval-pin` · PIN status on `GET team/:id` (`approvalPinSetAt`) | approval PIN (TEAM-FR-52/53) |
| `GET appointments?from&to` | leave impact (TEAM-FR-41; deferred at launch) |

- **`packages/contract`:** `TeamMember`, `TeamStats`, `RoleOption`, `PermissionTree {categories, permissions, roleDefaults}`, `InviteResponse {message, invitation: {email, role, status}}`, `UpdateMemberRequest`, `UpdatePermissionsRequest` (union: `{permissions: string[] (minItems 1)}` \| `{resetToRoleDefaults: true}`), `ClockShift`, `RosterRow`, `Shift`, `ShiftTemplate`, `ShiftConflict`, `LeaveRequest`, `OvertimeRow`, `CommissionReport`, `CommissionLine`, `MoneyByCurrency`, `SetRateRequest`. Error codes `TEAM_SELF_EDIT`, `TEAM_TARGET_SENIOR`, `TEAM_OWNER_REQUIRED`, `TEAM_ROLE_ESCALATION`, `TEAM_PERMISSION_ESCALATION` (`details.permissions[]`), `TEAM_FRANCHISE_OUTRANKS`, `LAST_OWNER`.
- **`packages/domain`:** `ROLE_RANK`, owner roles, assignable roles, `getEffectivePermissions`, `canManage(actor, target)`, `assignableRoles(actor, tree)` (TEAM-FR-11), `PAYROLL_ROLES`, `RATE_ROLES`, member statuses, leave statuses, commission types; all generated from `roles.constants.ts` with the CI diff (F§4).
- **`packages/validation`:** `inviteSchema`, `permissionsSaveSchema` (never empty), `shiftSchema` (`HH:mm`, end > start), `templateSchema`, `leaveSchema`, `rateSchema`.
- **`packages/client-core`:** keys `team.list(filters)`, `team.stats`, `team.member(id)`, `team.permissionTree`, `clock.current(user)`, `clock.history(filters)`, `schedule.roster(week)`, `schedule.templates`, `schedule.leave(filters)`, `schedule.overtime(week)`, `commissions.report(month)`, `commissions.statement(member, month)`. Rate changes invalidate `commissions.*` and `team.*`. No persistence.
- **Realtime:** none.

## 7. States and errors

| Screen | loading | empty | error (retry) | forbidden | feature-disabled | grace read-only | offline |
|---|---|---|---|---|---|---|---|
| Team list | Shimmer rows | "Only you so far" + Invite (if allowed) | per section | n/a (any member) | `team` | writes disabled with billing link | read-only |
| Permission editor | yes | — | inline | not openable | — | not openable | Save disabled |
| Clock widget | yes | — | inline | — | hidden | clock actions disabled | disabled with notice |
| Schedule | grid skeleton | "No shifts this week" + Add (MGR+) | per section | ACCOUNTANT | `scheduling` | writes disabled | read-only |
| Commissions (deferred at launch: route 404, no nav) | yes | "No commission earned this month" | yes | non-PAYROLL roles | `appointments` | rate edits disabled | read-only |

| Code / status | Behaviour |
|---|---|
| `TEAM_SELF_EDIT`, `TEAM_TARGET_SENIOR`, `TEAM_OWNER_REQUIRED`, `TEAM_ROLE_ESCALATION`, `TEAM_PERMISSION_ESCALATION`, `TEAM_FRANCHISE_OUTRANKS`, `LAST_OWNER` | messages per TEAM-FR-08..14; dialog stays open |
| member limit 403 (no code until BE-TEAM-01) | upgrade state (TEAM-FR-17) |
| 400 empty permissions / owner permissions / invalid role | field message |
| 409 shift conflict | conflict list (TEAM-FR-36) |
| 400 leave not pending | refresh row, "Already {status}" |
| 400 commission validation | per field |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, `RATE_LIMITED`, codeless 403 | F§7 |

## 8. Non-functional requirements

- **Security:** target-aware gating is computed client-side for display only; the backend is authoritative. Membership changes take effect within the backend's access-cache window (SCH-20, 5 min) — the UI says "may take a few minutes to apply on their devices".
- **Tenancy:** only member ids from this business's list are sent (shift `businessUserId`, rate, statements); SCH-02 server check must land.
- **Timezone:** every date key, week, month and "today" from business-timezone utilities (F§12); shifts are wall-clock `HH:mm`.
- **Money:** commission amounts displayed per currency; never summed across currencies (post-launch; commissions are deferred).
- **Accessibility:** roster grid navigable by keyboard (arrow keys between cells, Enter to add); permission toggles are labelled switches grouped with headings.
- **PII:** member emails are staff data; not stored client-side beyond query memory; cleared on logout (GAPS-06).

## 9. Edge cases

1. Owner demotes themselves: blocked (self-edit); the last owner can't leave (LAST_OWNER on self-remove).
2. Two owners revoke each other at once: both succeed if at least one owner remains; otherwise `LAST_OWNER` for the second.
3. Member who is also a franchise owner of the parent: shown with a "Franchise owner" badge; managers see no actions (TEAM-FR-09).
4. Role change while the permission editor is open: on save, a 400/escalation refreshes the tree and the target.
5. Invite to an email already a member: server message shown ("already a member").
6. Suspended member with future shifts: excluded from roster rows (SCH-19); their existing shifts listed on the member detail. (Appointments: post-launch.)
7. DST change mid-week: day columns are date keys; shift times stay wall-clock.
8. Leave spanning month/week boundary: shown on every day it covers (leave list filter by overlap, SCH-26).
9. (Post-launch) Commission month with no lines but a rate change: rate updates; report shows empty state.
10. (Post-launch) Member removed mid-month: still listed in that month's commission report as "Removed" (needs SCH-09 so rows survive).

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Editor locks defaults on, can't revoke (`TEAM-MF-01`) | Revocable editor, subset or reset, never `[]` (TEAM-FR-22..25) | Effective = stored ∩ defaults |
| Stats 403 blanks list (`TEAM-MF-02`) | Per-role, settled loads (TEAM-FR-02) | GAPS-13 |
| `canModify` gating (`TEAM-MF-03`) | Target-aware matrix (TEAM-FR-08..15) | Backend rules |
| Hardcoded role pickers (`TEAM-MF-04`) | Actor-filtered from `GET /team/roles` (TEAM-FR-11) | `TEAM_ROLE_ESCALATION` |
| Generic 403 text (`TEAM-MF-05`) | One message per code (TEAM-FR-08..17) | GAPS-19 |
| Own row shows failing actions (`TEAM-MF-06`) | Hidden (TEAM-FR-08) | |
| Invite reads `result.member` (`TEAM-MF-12`) | Reads `invitation.status` (TEAM-FR-20) | |
| Export 404 (`TEAM-MF-08`) | URL builder (TEAM-FR-05) | FE-02 |
| Managers never use `PATCH /team/:id` (`TEAM-SA-02`) | Manager path (TEAM-FR-15) | |
| Clock in only on Team page | In the shell (TEAM-FR-28) | STAFF can't see Team nav today |
| Schedule gated on `team` (`TEAM-SCHEDULE-MF-01`) | `scheduling` (TEAM-FR-31) | Backend gate |
| Browser-tz weeks (`TEAM-SCHEDULE-MF-05`) | Business tz (TEAM-FR-33) | GAPS-46 |
| 409 as toast (`TEAM-SCHEDULE-MF-06`) | Conflict list (TEAM-FR-36) | |
| No bulk/overtime/conflicts UI | TEAM-FR-36, 39, 42 | Existing endpoints |
| Leave approve ignores appointments | Impact list (TEAM-FR-41); deferred at launch (restaurant-only) | SCH-14 |
| Commissions ungated (`TEAM-COMMISSIONS-MF-01`) | PAYROLL_ROLES (TEAM-FR-45); the page is deferred at launch (restaurant-only) | |
| Cancelled/refunded commission silently paid (`-MF-03`) | Flagged / reversal lines (TEAM-FR-49); deferred at launch (restaurant-only) | SCH-08 |
| No on-duty status, breaks or roster attendance (`TEAM-SA-08`, `TEAM-SA-09`, `TEAM-SCHEDULE-SA-06`) | On-duty status and count (TEAM-FR-54), breaks (TEAM-FR-55), today's attendance (TEAM-FR-56), each waiting on BE-DR-03 / BE-DR-04 | Design references R08, R12 (promoted 2026-10-06) |

## 11. Dependencies and open questions

- **Backend dependencies:**

| ID | Status | Needed for |
|---|---|---|
| BE-54 `TEAM_*` codes, `resetToRoleDefaults` | done | TEAM-FR-08..14, 24 |
| BE-42 commission reversal on refund/cancel (SCH-08) | queued; frontend use deferred (restaurant-only launch) | TEAM-FR-49 |
| BE-48 pending-invitations list; shift/template edit-delete | not queued | TEAM-FR-21, 37, 38 |
| BE-46 bust `@HttpCacheTTL` (team 60 s) on writes | not queued | TEAM-FR-07 |
| SCH-02 tenant-check shift `businessUserId` | queued, **launch blocker** | TEAM-FR-35 |
| SCH-09 commission rows survive member removal | queued; frontend use deferred (restaurant-only launch) | TEAM-FR-16, 47 |
| SCH-12 flat-rate bound | queued; frontend use deferred (restaurant-only launch) | TEAM-FR-50 |
| SCH-14 leave approval returns conflicting appointments | queued; frontend use deferred (restaurant-only launch) | TEAM-FR-41 (appointment impact) |
| SCH-19 overnight shifts in availability; suspended staff excluded | queued | TEAM-FR-34, 35 |
| SCH-20 bust access cache on remove/suspend | queued | §8 |
| SCH-21 manager can't self-approve leave | queued | TEAM-FR-41 |
| SCH-26 bulk cap, cancelled shifts, overlap filter | queued | TEAM-FR-39, 40 |
| **BE-TEAM-01** (proposed) code on the member-limit 403 (e.g. `PLAN_LIMIT_REACHED`) | not queued | TEAM-FR-17 |
| **BE-TEAM-02** (proposed) order status on commission statement lines (only if BE-42 slips) | not queued; deferred (restaurant-only launch) | TEAM-FR-49 |
| **BE-TEAM-03** (proposed) allow FRANCHISE_OWNER on `GET /team/permissions` (today owner + manager only, though franchise owners may edit permissions) | not queued | TEAM-FR-22 |
| **BE-TEAM-04** (proposed) name/email search on `GET /team` | not queued | TEAM-FR-04 |
| **BE-TEAM-05** (proposed) reject a manager assigning `accountant` with `TEAM_ROLE_ESCALATION` (Q24) | not queued; decided | TEAM-FR-11 |
| **BE-POS-03** manager PIN approval (PIN storage + approval token): hashed per-manager PIN, set/change/reset routes, audit; the till side is in PRD 03 | not queued; decided 2026-10-06 | TEAM-FR-52, 53 |
| SCH-19 also: accept overnight shifts (end ≤ start) on create (Q25) | queued | TEAM-FR-35 |
| **BE-DR-03** list of the business's active `StaffShift`s (who is on duty since when); also covers BE-new-ANL-03 | queued (FIX-LOG) | TEAM-FR-54, 56 |
| **BE-DR-04** breaks inside a clock shift (pause/resume, excluded from `durationMins`) | queued (FIX-LOG) | TEAM-FR-55 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q24 → managers assign staff only (VIEWER removed 2026-10-07), never accountant (TEAM-FR-11, BE-TEAM-05).
- Resolved: Q25 → overnight shifts are allowed with a warning; availability ignores them until SCH-19 (TEAM-FR-35).
- Resolved: Q26 → clock in/out stays under `team` (TEAM-FR-28).
- Also applied: Q41 (decided: manager PIN) → PIN set/reset surface (TEAM-FR-52, 53; BE-POS-03); Q63 → franchise owners reading permissions stays BE-TEAM-03.

## 12. Release criteria

- [ ] Role × target matrix e2e (owner, franchise owner, manager, staff, accountant, viewer × each target role and self): offered actions equal the backend outcome.
- [ ] Every `TEAM_*` code and `LAST_OWNER` triggers its message in e2e (forced via direct requests).
- [ ] Permission editor: revoke a default → member's request 403s; reset → allowed again; no request with `permissions: []` (contract test).
- [ ] Manager invite picker = staff, never accountant (Q24); direct accountant assignment by a manager is refused.
- [ ] Approval PIN: manager sets own PIN (hashed, never echoed), owner resets it, STAFF can't see it; audit rows exist.
- [ ] Overnight shift saves with the warning; clock in/out works with `scheduling` off.
- [ ] Schedule hidden with `scheduling` off; week boundaries correct with browser tz ≠ business tz (Playwright `timezoneId`).
- [ ] Restaurant-only launch: no Commissions nav entry, `/team/commissions` renders 404, and no `/commissions` or `/appointments` request from any team or schedule page; leave approval shows a plain confirm.
- [ ] (Post-launch, with the salon vertical) Commission month boundaries correct across a DST month; two-currency fixture never sums.
- [ ] a11y: roster keyboard navigation; permission editor screen-reader labels; axe clean.
