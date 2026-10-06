# Staff schedule

- **Route:** `/[business]/[slug]/team/schedule` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/team/schedule/+page.svelte` (+ `+page.ts`)
- **Area:** Team / rostering

## Purpose
A weekly roster (Mon–Sun) of shifts per active team member, plus leave requests: submit your own, and approve or reject others'. The roster also feeds appointment availability: no shift means no bookable time.

## Access
- **Who:** staff session.
- **Feature gate:** the frontend gates on `team` (prefix `/team`). The backend schedule controller requires **`scheduling`** (`@RequireBusinessFeature('scheduling')`). A business with `team` enabled but not `scheduling` gets the page with every call 403'd, which `allSettled` turns into an empty grid.
- **Backend roles:**

| Endpoint | Roles |
|---|---|
| `GET /schedule/templates`, `GET /schedule/roster`, `GET`/`POST /schedule/leave-requests` | owner, franchise owner, manager, staff |
| `POST /schedule/templates`, `POST /schedule/shifts`, `POST /schedule/shifts/bulk`, `GET /schedule/conflicts`, `PATCH …/leave-requests/:id/{approve,reject}`, `GET /schedule/overtime` | owner, franchise owner, manager |

STAFF see only their own leave requests. MANAGER+ see all.
- **UI check:** `canModify(userRole)` (not viewer/accountant) shows New Template, Add Shift, cell click-to-add, and Approve/Reject. STAFF see these but the backend refuses with 403. "Request Leave" is shown to everyone.
- See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `week=YYYY-MM-DD` (any date in the week; the Monday-based week is derived). Defaults to today (browser-local `Date`).
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:id/schedule/roster?startDate&endDate` (`schedule.ts#getRoster`) | Per-member `{businessUserId, businessUser, days: {YYYY-MM-DD: RosterShift[]}}`. Days with no shifts are omitted. | `Promise.allSettled`; each failure becomes `[]` |
| load | `GET /business/:id/schedule/templates` (`#getShiftTemplates`) | Shift templates (name, start/end, colour, break) | |
| load | `GET /business/:id/schedule/leave-requests` (`#getLeaveRequests`) | All leave requests visible to the caller | no filter sent |
| load | `GET /business/:id/team?status=active&limit=100` (`team.ts#getTeamMembers`) | Grid rows | Capped at 100 members |

`depends('app:schedule')`. All GETs go through the 30 s client cache.

## Client state
- `roster`, `templates`, `leaveRequests`, `teamMembers`, `startDate`, `endDate`, re-synced from `data` by an effect.
- `activeTab`: `roster` | `leave`.
- Shift form: `shiftBusinessUserId` (**the `BusinessUser.id`**, not `user.id`), `shiftDate`, `shiftTemplateId`, `shiftStartTime` (09:00), `shiftEndTime` (17:00), `shiftNotes`.
- Template form: `name`, `startTime`, `endTime`, `color` (blue/green/orange/purple/red/teal/yellow/pink/gray), `breakMinutes` (30).
- Leave form: `type` (annual/sick/personal/unpaid/other), `startDate`, `endDate`, `reason`.
- Derived:
  - `rosterRows`: one row per active member, filled from the roster; roster entries for people no longer on the team are appended as "Former member".
  - `approvedLeaveMap`: businessUserId → set of dates.
  - `pendingLeaveRequests` count (shown on the Leave tab).
- Persistence: week is in the URL.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Prev/next week, Today | | `goto('?week=…')` / `goto('?')` | reload | |
| Click a cell | `canModify` | opens Add Shift prefilled with member and date | | |
| Add shift | member and date chosen | `POST /schedule/shifts` `{businessUserId, date, startTime, endTime, templateId?, notes?}` | toast, `invalidate('app:schedule')` | toast (409 on conflict) |
| Pick template in shift form | templates exist | none; copies the template's start and end times | | |
| New template | name non-empty | `POST /schedule/templates` `{name, startTime, endTime, color, breakMinutes}` | appended locally | toast |
| Request leave | start and end set | `POST /schedule/leave-requests` `{type, startDate, endDate, reason?}` (for the caller) | toast, invalidate | toast |
| Approve leave | pending, `canModify` | `PATCH /schedule/leave-requests/:id/approve` | row replaced, invalidate | toast |
| Reject leave | pending, `canModify` | `PATCH /schedule/leave-requests/:id/reject` | row replaced (no invalidate) | toast |

## UI states
- **Empty roster:** "No schedule data". This only happens when there are no active members, since rows come from the team. Add Shift action if `canModify`.
- **Cells:** "on leave" when an approved leave covers the date, otherwise the shift chips (template colour, times) or an empty, clickable cell.
- **Leave tab:** list with status (Pending/Approved/Rejected) and reason; "No leave requests" when empty. Unknown leave `type` strings are shown raw.
- **Error:** any failed load is silently empty.
- **Busy:** a shared `isSubmitting` flag disables the dialog buttons.

## Realtime
None. `invalidate('app:schedule')` after shift and leave writes, but `schedule.ts` never clears the 30 s client GET cache. A freshly added shift or leave request therefore doesn't appear until the cache entry expires (FE §4).

## Validation rules
- Client:
  - Shift: member and date required.
  - Template: name required; break `0..120` (HTML min/max only).
  - Leave: both dates required.
- Server:
  - Times must match `HH:mm` (24 h). Template name ≤ 100 characters; colour ≤ 20 characters; break is an int ≥ 0.
  - Shift conflicts with an existing shift → 409 with the list of conflicts.
  - Leave: end date must be on or after start date.
  - Only `pending` requests can be approved or rejected (400).
  - Leave `type` is a free string (≤ 50 characters), not an enum.

## Navigation
- **Reached from:** sidebar Team → Schedule; the appointments booking dialog's "Open the roster" when a day has no availability.
- **Links / goes to:** none.

## Design references
See [design-refs](../../../../../../../design-refs/README.md): [R12](../../../../../../../design-refs/R12-dashboard-team-time-tracker.png) (clock-in/out time tracker, team status list), [R08](../../../../../../../design-refs/R08-pos-dashboard-kpis-low-stock.jpg) (staff on duty).
- **Two different records:** the roster here is `Shift` (planned, `HH:mm` strings, `scheduling` feature); R12's time tracker and R08's on-duty count are `StaffShift` (actual clock-in/out, `team` feature). Keep them visually distinct; never infer "on duty" from a rostered shift.
- **R08 staff on duty → today's column** → for MANAGER+, today's cells can mark each rostered member as clocked in / not yet clocked in, comparing the roster (`GET /schedule/roster`) with active clock shifts. Requires both `scheduling` and `team`; no API lists active clock shifts per business yet (`TEAM-SCHEDULE-SA-06`).
- **R12 time tracker** → not on this page. The self clock-in/out widget lives in the shell (TEAM-FR-28) and works with `scheduling` off; this page doesn't duplicate it.
- **R12 team status list** → the roster rows already list every active member; leave status ("on leave" from approved requests) is the per-person status here, not R12's task progress.

## Known issues and rebuild notes
- **Feature slug mismatch:** gate this page on `scheduling`, not `team`.
- **Role gating:** hide shift, template and approval actions from STAFF (backend is manager+). Viewer/accountant can't read the roster at all.
- **Stale after save:** clear or bypass the client cache for roster and leave after writes.
- Weeks are computed in **browser-local time with `toISOString()`**, which can shift the date for users east or west of UTC. Use the outlet timezone, as appointments does (`shiftDateKey`/`todayInZone`).
- No edit or delete of shifts or templates, in the UI **or the backend** (the controller has no PATCH/DELETE for shifts or templates).
- Client functions used here: `schedule.ts#createShift`, `#createShiftTemplate`, `#createLeaveRequest`, `#approveLeaveRequest`, `#rejectLeaveRequest`. Uncalled anywhere in the app: `#bulkCreateShifts` (`POST /schedule/shifts/bulk`), `#getShiftConflicts` (`GET /schedule/conflicts`), `#getOvertimeReport` (`GET /schedule/overtime`). (An earlier version of this doc said the dashboard uses overtime; it doesn't.)
- **Backend (open, queued):** SCH-02, a shift's `businessUserId` is not checked against the tenant (`schedule.service.ts:62` goes straight to conflict detection), so a foreign member can be rostered and their name/email returned. SCH-14, approving leave does not list or block on that member's existing appointments.
- The team list is capped at 100 members.
- Template colours use raw palette classes, not design tokens. In the rebuild, treat colour as categorical data.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TEAM-SCHEDULE-MF-01` | P1 | Page gated on `team`; backend needs `scheduling`. With `scheduling` off every call 403s and the grid is silently empty. | Gate the page and nav on `scheduling`; handle `FEATURE_DISABLED`. | `schedule.controller.ts:35`; layout `ROUTE_FEATURE_MAP` |
| `TEAM-SCHEDULE-MF-02` | P1 | `canModify` shows shift, template and approve/reject actions to STAFF; backend is owner/franchise owner/manager. Viewer/accountant reach a page whose reads all 403. | STAFF: roster read + own leave requests only. Viewer/accountant: no access. | `schedule.controller.ts:43-324` |
| `TEAM-SCHEDULE-MF-03` | P1 | Every load failure (403, 500, feature off) is an empty grid. | Distinct error/forbidden/feature-disabled states. | `+page.ts` `Promise.allSettled` |
| `TEAM-SCHEDULE-MF-04` | P1 | New shifts and leave don't appear after save (30 s client GET cache survives `invalidate`). | Bypass/clear the cache on post-write reloads. | FE §4 |
| `TEAM-SCHEDULE-MF-05` | P1 | Week bounds use browser-local `Date` + `toISOString()`, so dates shift for users away from UTC. | Compute week and "today" in the outlet timezone. | `+page.ts` |
| `TEAM-SCHEDULE-MF-06` | P1 | 409 shift conflicts surface as a generic toast; the conflict list in the response is dropped. | Show the conflicting shifts; optionally pre-check with `GET /schedule/conflicts`. | `schedule.service.ts` `createShift` |
| `TEAM-SCHEDULE-MF-07` | P2 | Grid rows capped at 100 active members. | Paginate or load all. | `+page.ts` |
| `TEAM-SCHEDULE-MF-08` | P2 | Reject doesn't invalidate (approve does); a shared `isSubmitting` covers every dialog. | Consistent refresh; per-action busy state. | `+page.svelte` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TEAM-SCHEDULE-SA-01` | P1 | Edit and delete shifts and templates. | needs backend work (no endpoints) | `schedule.controller.ts` |
| `TEAM-SCHEDULE-SA-02` | P1 | On leave approval, list the member's appointments in the range and force reassign/cancel. | needs backend work (SCH-14) | `06-scheduling.md` SCH-14 |
| `TEAM-SCHEDULE-SA-03` | P2 | Bulk shift creation (copy a week / apply a template across days). | existing endpoint `POST /schedule/shifts/bulk` (`#bulkCreateShifts`, unused) | `schedule.controller.ts:103` |
| `TEAM-SCHEDULE-SA-04` | P2 | Overtime report for managers. | existing endpoint `GET /schedule/overtime` (`#getOvertimeReport`, unused) | `schedule.controller.ts:323` |
| `TEAM-SCHEDULE-SA-05` | P2 | Leave `type` as a fixed list shared with the backend. | needs backend work (free string ≤ 50) | `schedule` DTO |
| `TEAM-SCHEDULE-SA-06` | P2 | Today's attendance against the roster (MANAGER+, `scheduling` and `team` on): each rostered member shown as clocked in or not yet clocked in. | `GET /schedule/roster` exists; needs backend work: a per-business list of active `StaffShift`s (no route exposes `team.service.ts#getOnDutyCount`, and `GET /team/shifts/history` has no status filter); same dependency as `TEAM-SA-08` | design-refs R08, R12 |

Backend dependency the rebuild relies on: SCH-02 (tenant-check `businessUserId` on shift create) must land before launch; the UI only ever sends in-tenant ids.
