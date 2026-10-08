# Team, time clock and rota: design brief

- **Status:** proposal, 2026-10-08. This is the build spec for the PRD 11 web UI and the API work it needs on `feat/team-api`.
  - Behaviour comes from [PRD 11](../prd/11-team-scheduling-commissions.md); where they disagree, the PRD wins.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §14 and §15.
- **Evidence:**
  - An audit of `apps/api/src/modules/{team,schedule,commission,manager-approval}`, the guards, `packages/domain/src/roles.ts` and the Prisma models on `dev` (findings with file:line in §14).
  - References R12 (team status list, clock-in timer) and R08 (staff on duty) in [`design-refs/`](../design-refs/README.md).
  - Refero: Stripe "Invite team members" (role list with a description panel), Reown and Shuttle team tables (status badges, row menus, pending invites), Pastel (invite + members + pending in one column), Wrike workload (people as rows × days as columns). Used for structure only; nothing is copied.
- **Comes after Settings** (PRD 16, built in parallel). Settings → Features owns the `team` and `scheduling` toggles; this brief only links to it from the feature-disabled states.
- **Roles:** VIEWER was removed app-wide (decision 2026-10-07) and isn't designed for. Every VIEWER row, column and criterion in PRD 11 is void. ACCOUNTANT stays and is the read-only role here.
- **Inherits the till's, orders' and tables' visual language** ([pos.md](pos.md), [orders-kds.md](orders-kds.md), [tables-brief.md](tables-brief.md)):
  - the light, airy canvas with the inset page surface;
  - generous radius (panels 20, chips 12);
  - the owner's palette with one accent (`primary`);
  - hairline dividers and minimal cards;
  - Inter with tabular numbers for times and durations.
- **Rules that don't bend:**
  - per-business accent only (`primary`) and semantic tokens only. Categorical accents (template colours) only come from the shared categorical set, with their `dark:` pairs;
  - Solar icons via `<Icon>`, never Lucide;
  - cards only for discrete objects. Here that means **shift chips on the rota and the clock popover**, nothing else. The member list is a table, the member detail is a sheet with divided sections, and stats are an inline strip, not a row of KPI cards;
  - all dates and times are in the business timezone (default Asia/Kolkata). "Today" and week boundaries are business date keys (F§12), never `toISOString()` on a local `Date`;
  - targets ≥ 44 px, and ≥ 48 px for the clock control and rota cells;
  - light and dark on every screen; WCAG 2.2 AA; status always in words;
  - no money on any launch surface in this domain (commissions are deferred).

---

## 1. Scope

### 1.1 Goals (PRD 11 G1–G5, as the UI must prove them)
1. An owner invites a person, picks a role, revokes any default permission, and sees the change take effect. A brand-new person's invite actually lands them in the business (it doesn't today: BE-TEAM-06).
2. Nobody is offered an action the API will refuse. Every `TEAM_*` and `LAST_OWNER` code has its own words.
3. Every member clocks in and out from the shell, on any device, with `scheduling` off. Managers see who is on duty and can trust the hours, because double taps, forgotten clock-outs and removed members no longer leave phantom open shifts (BE-TEAM-12, -15, -11).
4. Managers build next week's rota from templates, copy last week, see conflicts in place, and approve leave. The week is the business's week whatever the browser's timezone.

### 1.2 Phases (proposed; **D2**)

| Phase | Ships | Needs from the API |
|---|---|---|
| **A. Members and access** (launch) | Members list, stats, invite with pending invitations, member sheet, role change, permission editor, suspend / reactivate / remove, leave business, approval PIN section, export | BE-TEAM-01, -03, -05, -06, -07, -09, -10, -11, -17 |
| **B. Time clock and attendance** (launch) | Shell clock control, on-duty status and count, the Attendance tab (history by day and member), clock correction | BE-TEAM-12, -13, -14, -15 |
| **C. Rota and leave** (launch, with `scheduling`) | Week rota, add / edit / cancel shift, templates, copy previous week, conflicts, today's attendance on the rota, leave requests and approvals | BE-TEAM-19 (launch blocker), -20..-25, -27 |
| **Later** | Breaks inside a clock shift (BE-DR-04), overtime, commissions (PRD 11 §5.7), payroll / timesheet export, staff quick-switch on a shared till (BE-TEAM-31), the appointment impact on leave | separate briefs |

Phases A and B are what a base restaurant needs on day one. C is in PRD 11's launch scope and is built in the same domain, but it lands as its own PR after A and B, so a slip in rota work never holds back access control.

### 1.3 In
- `/team` Members, `/team/attendance` Attendance, `/team/schedule` Rota, `/team/leave` Leave (route tabs under one Team header, **D1**).
- The shell clock control (top bar and the till rail), the invite accept page `/invite/[token]`.

### 1.4 Out
- **Commissions** (report, statements, staff rates), the leave-approval appointment impact, and per-service commission: deferred with the salon vertical (decision 2026-10-06). `/team/commissions` renders 404 and nothing requests `/commissions` (00 `FND-FR-114`).
- **Appointments / resource booking** (PRD 12) and **delivery riders** (PRD 07): deferred. No stylist, chair or rider concepts appear anywhere here.
- **Payroll**: wages, pay rates, payslips and timesheet export (GAPS §5 post-launch).
- **Overtime report**: the endpoint exists but nothing ever writes an `OvertimeLog`, so it is always empty (BE-TEAM-26). Hidden until it has data (**D10**).
- **Breaks** (TEAM-FR-55) until BE-DR-04.
- Ownership transfer, `POST /team/add` (to be removed, BE-TEAM-07), and managers assigning `accountant` (Q24).
- **Shared-till quick switch**: at launch each person signs in with their own account on the till; a personal operator PIN is a later phase (**D6**).

---

## 2. The decisions (design)

1. **One Team workspace.** Members · Attendance · Rota · Leave are route tabs (`PageTabs`) under one "Team" header. Tabs hide per role and feature (§3); with one tab left, the bar hides. The nav keeps a single "Team" entry (**D1**).
2. **People are rows, not cards.** The member list is a dense, calm table (R17's density, R12's per-person status): avatar, name and email, role, status in words, and for managers **"On duty since 09:05"**. On duty is the one saturated thing on the page, in the business accent, the way "seated" is on the floor.
3. **Open a person, see everything about them.** Selecting a row opens the member sheet (`?member=:id`, TEAM-FR-06): access (role and permissions), approval PIN, recent clock entries, upcoming shifts, and the status actions. The actions shown are exactly the ones the API will accept for this actor and this target (`canManage`, §3.2).
4. **Permissions read as "what they can do", not as keys.** One switch per role-default permission, grouped by area, labelled with the business's own words ("Orders: create"). Unticking revokes. Reset to role defaults is one button. You can never save "nothing"; the empty state points to Suspend instead (TEAM-FR-22..27).
5. **Clocking in is one tap from anywhere.** A pill in the top bar (and on the till rail) reads "Clock in", or "On shift · 2 h 14" with a live dot. Its popover shows the start time and elapsed time, plus Clock out with optional notes. It never sits only on the Team page (TEAM-FR-28).
6. **The rota is a week of people.** Members down the side, seven business-timezone days across, shifts as small chips with times and the template's colour bar, and leave as a hatched band across the days it covers. Today's column carries attendance: "In 08:55" or "Not in" once the rostered start has passed (TEAM-FR-56). Copy previous week and Apply template are one request each.
7. **Conflicts are shown where you made them.** A 409 keeps the dialog open and lists the clashing shifts in it. It is never a toast.

---

## 3. Role gating (PRD 11 §2 as UI, VIEWER removed)

### 3.1 Capability by role

The capability map (`can()`) decides visibility in server loads. ✗ means **not rendered**. "Disabled" is only for "allowed, but not now", and always carries a reason. `@BusinessRoles` lists are exact matches, not a hierarchy (`capabilities.ts`).

| Control | STAFF | ACCOUNTANT | MANAGER | BUSINESS_OWNER / FRANCHISE_OWNER |
|---|---|---|---|---|
| Members tab, list, member sheet (read) | ✓ (names, roles, status; **D8**) | ✓ (as STAFF) | ✓ | ✓ |
| Stats strip, export, on-duty column and count | ✗ | ✗ | ✓ | ✓ |
| Invite | ✗ | ✗ | ✓ (role: **staff only**, Q24) | ✓ (manager, staff, accountant) |
| Pending invitations (resend, cancel) | ✗ | ✗ | ✓ (the ones they sent, and any for staff) | ✓ |
| Change role, permissions, suspend / reactivate on a STAFF / ACCOUNTANT row | ✗ | ✗ | ✓ via `PATCH /team/:id` | ✓ via the owner routes |
| …on a MANAGER row | ✗ | ✗ | ✗ (`TEAM_OWNER_REQUIRED`) | ✓ |
| …on an owner or franchise-owner row | ✗ | ✗ | ✗ | ✗ if they rank higher; co-owner ✓ except the last active owner (disabled, "Add another owner first") |
| Remove member | ✗ | ✗ | ✗ | ✓ (per the same rank rules) |
| Leave business (own row) | ✓ | ✓ | ✓ | ✓ unless last active owner (BE-TEAM-10) |
| Approval PIN: set / change own | ✗ | ✗ | ✓ | ✓ |
| Approval PIN: reset someone's | ✗ | ✗ | ✗ | ✓ |
| Clock in / out (shell) | ✓ | ✓ | ✓ | ✓ (only with a direct membership here) |
| Attendance tab (everyone's history), correct a clock entry | ✗ (own last 5 in the clock popover) | ✗ | ✓ (not their own entries) | ✓ |
| Rota tab: read the roster and templates | ✓ | ✗ (no tab, forbidden by URL, no request) | ✓ | ✓ |
| Rota: add / edit / cancel shift, templates, bulk, conflicts | ✗ | ✗ | ✓ | ✓ |
| Leave tab: request leave, see own | ✓ | ✗ | ✓ | ✓ (franchise owner: only with a membership here) |
| Leave: see all, approve / reject | ✗ | ✗ | ✓ (never their own, BE-TEAM-25) | ✓ |

- **SUPER_ADMIN** (impersonating) is excluded from the schedule routes and from `team/stats` by the API. The capability map hides whatever the manifest denies; nothing extra is designed for it.
- **Grace read-only** (`FEATURE_GRACE_READONLY`): every write control stays visible but disabled, with one `ReadOnlyNotice` under the header and a billing link. Clock in and out stay enabled: attendance is not a paid write **[PRD]**.
- **Suspended business:** owners keep list, suspend and remove (`@AllowInactiveBusiness`, TEAM-FR-18); every other tab shows the shell's suspended state.
- **Feature-disabled:** with `team` off, every tab shows `FeatureDisabledState` (owners get a link to Settings → Features), and the clock control is absent. With `scheduling` off, the Rota and Leave tabs are absent and their URLs show the feature state; clock and attendance still work (Q26).

### 3.2 Target-aware rules (`packages/domain/src/team-rules.ts`)
`canManage(actor, target, change)` and `assignableRoles(actor, roles)` mirror `team.service.ts#assertCanManage` (lines 98–136), `#assertCanAssignRole` (167–179, plus BE-TEAM-05) and `#assertCanGrant` (186–201). They work on rank = max(direct role, franchise role here). A CI test runs the full actor × target × change matrix against the service functions, so the UI and the API can't drift.

---

## 4. Workspace frame

### 4.1 1280 × 800
```
┌ sidebar ┬──────────────────────────────────────────────────────────────────────────────┐
│         │ Team                                   [Export]*  [+ Invite]*   ⏱ On shift · 2 h 14 │ header 64 (clock pill lives in the top bar)
│         │ 12 members · 11 active · 3 on duty* · 1 suspended                          │ StatStrip, 13/18 muted, numbers tabular
│         │ [Members] [Attendance]* [Rota] [Leave 2]*                                  │ PageTabs 48; Leave count = pending (MGR+)
│         │────────────────────────────────────────────────────────────────────────────│
│         │ tab content                                                                │
```
- Title 24/32 semibold. The StatStrip comes from `GET /team/stats` plus BE-TEAM-13's count, never from the loaded page (TEAM-FR-03, -54). A failing stats call shows "—" with a retry tooltip and never blanks the list (TEAM-FR-02).
- `*` marks controls shown by capability.

### 4.2 768 and 1024
- 1024: as 1280. The member sheet overlays the list instead of pushing it.
- 768: the email moves under the name and the role and status columns merge ("Staff · Active"). The member sheet takes 100 % width minus a 48 px scrim.

### 4.3 375 × 812
- Tenant bottom nav stays. Header: "Team", `+` (Invite) and ⋯ (Export). The clock pill moves into the top bar as an icon plus elapsed time ("2 h 14").
- `PageTabs` scroll horizontally with a fade edge.
- The StatStrip wraps to two lines.

---

## 5. Members (`/team`)

### 5.1 List
```
│ [⌕ Search name or email   /]   [All 12] [Active 11] [Suspended 1] [Pending invites 2]*                        │
│────────────────────────────────────────────────────────────────────────────────────────────────────────────────│
│ (AK) Asha Kulkarni            Owner                     Active                                            ⋯  │
│      asha@…                                                                                                     │
│ (RM) Ravi Menon               Manager                   Active      ● On duty since 09:05                 ⋯  │
│ (PS) Priya S                  Staff                     Active        Off                                 ⋯  │
│ (JD) Jon D                    Staff                     Suspended                                         ⋯  │
│ (FO) Meera Rao   Franchise owner                        Active                                               │  (badge, no actions for non-owners)
```
- `DataTable` in server mode with URL state (`?status=&q=&page=`). Search runs on the server once BE-TEAM-04 lands; until then the client pages through the whole list (TEAM-FR-04).
- **Avatar:** the photo, or initials on `muted` with `foreground`. No generated gradients.
- **Role** in plain text. A franchise owner shows a `Badge` "Franchise owner".
- **Status** is a word with a small dot: `success` Active, `warning` Suspended, `muted-foreground` Inactive.
- **On duty** (MANAGER+, BE-TEAM-13): a `primary` dot plus "On duty since HH:mm" in the business timezone, or "Off" muted. The column is absent until BE-TEAM-13 ships.
- **Row menu** (⋯) holds only what `canManage` allows: Change role, Edit access, Suspend / Reactivate, Reset approval PIN (owners, on members who have one), Remove. Own row: only "Leave business".
- **Pending invites** filter (owners and managers, BE-TEAM-06): email, role, "Invited 2 days ago by Asha", "Expires in 5 days", and Resend / Cancel.
- **Empty:** "Only you so far" with Invite (if allowed).
- **375:** stacked rows (avatar, name, the role · status line, on-duty line), with the row menu on long-press or ⋯. No cards.

### 5.2 Member sheet (`?member=:id`, Sheet 480 px right; full-height sheet at 375)
Sections divided by hairlines, top to bottom:
1. **Header:** large avatar, name, email (hidden from STAFF and ACCOUNTANT, **D8**), "Manager · Active", "Joined 3 Mar 2026" in the business timezone, and a franchise badge if any.
2. **Access:** role (a `Select` of `assignableRoles`) and "N of M permissions" with **Edit access** (opens §5.3). Read-only for those who can't manage this target, with a one-line reason ("Only an owner can change a manager").
3. **Approval PIN** (§5.6).
4. **Attendance** (MANAGER+): the last five clock entries ("Mon 6 Oct · 09:02 – 17:31 · 8 h 29") and "See all" to Attendance filtered to this member.
5. **Upcoming shifts** (`scheduling`): the next five shifts, so Remove can state the consequence.
6. **Status actions:** Suspend / Reactivate as an outline button; Remove as a quiet `destructive` text button. The last active owner sees them disabled with "Add another owner first".

### 5.3 Permission editor (inside the sheet, replacing the Access section, with Back)
- **Groups** come from `GET /team/permissions` categories, using the business label ("Orders", not "Operations"; TEAM-FR-27). Each group is a heading with a count ("Orders · 4 of 5"). Each permission is a `Switch` row with its label and the server description.
- **Only the target role's defaults are listed.** Switch state = effective permissions (`getEffectivePermissions`, TEAM-FR-22). A revoked default shows "Revoked" in `muted-foreground` beside it.
- Permissions the **actor** doesn't hold are disabled, with "You don't have this yourself" (TEAM-FR-12).
- **Footer:** Reset to role defaults (secondary) and Save (primary).
  - The save payload follows TEAM-FR-24: if the set equals the defaults, send `{resetToRoleDefaults: true}`; for a non-empty subset, send `{permissions}`. **Never `[]`.**
  - With nothing on, Save is disabled and the footer says "A member needs at least one permission. Suspend them instead." with a Suspend link.
- Under the footer, muted: "Changes apply on their next request; open devices may take a few minutes."
- `TEAM_PERMISSION_ESCALATION`: inline above the footer, "You can't grant: Orders: cancel", using labels, never keys. The editor then re-syncs.

### 5.4 Invite (Dialog 560 px; full-height sheet at 375)
Layout borrowed from the Stripe invite dialog:
- **Email** (`Input` type email, trimmed and lower-cased).
- **Role** as radio cards (`RadioGroup`), one per assignable role, each with the server's one-line description. Managers see only Staff. Accountant carries a note: "Can issue refunds and see revenue".
- **Message** (optional `Textarea`, ≤ 500, with a counter).
- **"Customise access"** is a collapsed disclosure that opens the §5.3 switches for the chosen role, limited to the actor's own set (**D12**).
- **Footer:** Cancel and **Send invite**.
- **Result:** "Invitation sent to priya@…". Then the Pending invites filter shows the row; the dialog closes; the list refreshes. Once BE-TEAM-07 lands there is no "added instantly" branch (**D3**).
- **Errors, inline, with the dialog left open:**
  - `TEAM_FRANCHISE_OUTRANKS`: "This person already has a higher franchise role here; they don't need a separate role."
  - Already a member: "Already on the team".
  - `PLAN_LIMIT_REACHED` (BE-TEAM-01): "Team member limit reached (5/5)", with "Upgrade plan" for owners.
  - `TEAM_ROLE_ESCALATION`: "You can't assign the Accountant role."

### 5.5 Suspend, reactivate, remove, leave (ConfirmDialog)
- **Suspend:** an optional reason (≤ 500). Body: "Priya can't sign in to this business until reactivated. If she's clocked in, her shift is closed now. Her approval PIN stops working." (The last two depend on BE-TEAM-11.)
- **Remove:** "Priya loses access. Her 3 upcoming shifts are cancelled. Past shifts, leave and clock history are kept." (BE-TEAM-11; **D11**). There is no commission or appointment wording at launch.
- **Leave business** (own row): "You'll lose access to {business}. Your past shifts stay on its records." After leaving: `goto('/dashboard')`.
- All three patch or remove the row from the response and invalidate `team.*` (TEAM-FR-07).

### 5.6 Approval PIN (member sheet section)
- **Own sheet, MANAGER+:**
  - Status: "PIN set on 2 Oct" or "No PIN: you can't approve discounts at the till" (needs `pinSetAt`, BE-TEAM-28).
  - **Set PIN** opens a dialog: `OtpInput` with 4–6 digits, masked, entered twice, `autocomplete="off"`. Weak PINs (`1111`, `1234`, `4321`) are refused client-side with "Choose a less predictable PIN" (BE-TEAM-28 adds the server rule).
  - **Change** asks for the current PIN first.
  - The PIN is never stored, logged or prefilled (POS-FR-72).
- **Owner on someone else's sheet** (when they have a PIN): **Reset PIN** behind a confirm. Body: "Ravi must set a new PIN before approving discounts."
- **Routes:** `PUT …/manager-pin` and `DELETE …/manager-pin/:memberId` (already built under BE-POS-03; the PRD names other paths, see §15).

---

## 6. Time clock

### 6.1 Shell control (every member with `team` on and a direct membership here)
- **Off shift:** an outline pill "⏱ Clock in", 48 px tall at the till rail and 40 px in the top bar. One tap clocks in (no dialog). The pill then becomes "On shift · 0 m".
- **On shift:** "● On shift · 2 h 14". The dot is `primary`; elapsed time is tabular and ticks every 60 s, with no `aria-live` on the ticking text.
- **Popover (the one card):**
  - "Started 09:05 · Mon 6 Oct";
  - the large elapsed time;
  - an optional `Textarea` "Notes for this shift" (≤ 500);
  - **Clock out** (primary);
  - for STAFF, "Your last 5 shifts" below a hairline.
- **After clock-out:** toast "Clocked out · 7 h 52 worked", using the server's `durationMins`.
- **Double submit:** one request per tap (the button is busy while in flight). A 409 `SHIFT_ALREADY_OPEN` or `NO_OPEN_SHIFT` (BE-TEAM-12) refetches `shifts/current` silently and shows the true state (TEAM-FR-29).
- **Offline:** the pill is disabled with "Offline: clock in when you're back online". Clocking is never queued, because the time would be wrong.
- **An auto-closed shift** (BE-TEAM-15) shows a one-time notice in the popover: "Your shift on Sun 5 Oct was closed automatically at 01:05. Ask a manager to correct it."

### 6.2 Attendance tab (`/team/attendance`, MANAGER+)
```
│ ‹ Mon 6 Oct ›  [Today]   [Day | Week]   Member [All ▾]                                   3 on duty now* │
│────────────────────────────────────────────────────────────────────────────────────────────────────────│
│ Ravi Menon      09:05 – now          ● On duty · 2 h 14                                                │
│ Priya S         08:58 – 17:30        8 h 32                                                         ⋯ │
│ Jon D           22:10 – 06:02 +1     7 h 52   Auto-closed · check                                   ⋯ │
│ Week total (Week view): per member, worked hours for Mon–Sun                                           │
```
- Data: `GET team/shifts/history?from&to&businessUserId` with business-timezone `[dayStart, nextDayStart)` instants (BE-TEAM-14), plus the active list (BE-TEAM-13).
- The **Week view** sums worked minutes per member from the server's per-row durations. That is display arithmetic only, never pay.
- **Row ⋯ → Correct times** (MANAGER+, not on their own rows; BE-TEAM-15): two `TimeInput`s and a date for clock-out, plus a **required** reason. The row then shows "Edited by Asha", with the original times in a tooltip.
- **Empty:** "Nobody clocked in on Mon 6 Oct."
- **375:** Day view only, as stacked rows.

---

## 7. Rota (`/team/schedule`, `scheduling` on)

### 7.1 1280: week grid
```
│ ‹ 6 – 12 Oct 2026 ›  [This week]     [Templates]*  [Copy previous week]*  [+ Add shift]*                  │ toolbar 56
│──────────────┬──────────┬──────────┬───────────────┬──────────┬──────────┬──────────┬──────────┤
│              │ Mon 6    │ Tue 7    │ ▌Wed 8 today  │ Thu 9    │ Fri 10   │ Sat 11   │ Sun 12   │ sticky header
│ Ravi Menon   │▌09–17    │▌09–17    │▌09–17 In 08:55│          │▌14–22    │░ Annual leave ░░░░░░░│
│ Manager 40 h │ Morning  │ Morning  │               │          │ Evening  │                     │
│ Priya S      │          │▌22–02 +1 │▌17–23 Not in  │ …        │          │          │          │
│ Staff 24 h   │          │ Close    │  (warning)    │          │          │          │          │
```
- **Rows:** every active member, paged through with no 100 cap (TEAM-FR-34), sorted by role then name. Under the name: the role and the week's scheduled hours (display arithmetic over the shifts on screen). Suspended members are excluded.
- **Days:** seven columns from `?week=YYYY-MM-DD` (the Monday), computed with `todayInZone` and the business date utils (TEAM-FR-33). Today's header and column carry a `primary/6` tint and the word "today".
- **Shift chip** (the card):
  - times "09–17" (full "09:00–17:00" in the tooltip and for screen readers);
  - the template name;
  - a 3 px left bar in the template's categorical colour;
  - "+1" for overnight;
  - radius 12, min height 48.
- **Leave:** a hatched band across the covered days, with "Annual leave" (the type) and "Pending" in `warning` text until approved.
- **Today's attendance** (MANAGER+, BE-TEAM-13): "In 08:55" muted, or "Not in" in `warning` once the rostered start has passed (TEAM-FR-56).
- **Empty cell** (MANAGER+): a hover / focus "+" that opens Add shift prefilled with that member and date.
- **Empty week:** "No shifts this week" with Add shift and Copy previous week.

### 7.2 Add / edit shift (Sheet 420 right; full-height at 375)
- **Fields:**
  - member (`Combobox` of active members);
  - date (`DateInput`, a business date key);
  - template (optional; choosing one copies its times and break);
  - start and end (`TimeInput`, 24 h);
  - break (0–120 min);
  - notes (≤ 500).
- **Overnight** (end ≤ start): an inline `warning` Alert, "Overnight shift: it ends the next day." Start = end is refused with "A shift needs a start and an end" (Q25).
- **Conflict pre-check:** `GET schedule/conflicts`, debounced 300 ms as times change. On a 409 (or the pre-check) an Alert inside the sheet lists "Clashes with Tue 7 Oct 22:00–02:00". The sheet stays open, and Save becomes "Save anyway" only if BE-TEAM-20 allows an override (default: it doesn't, **D13**).
- **Edit and Cancel shift** need BE-TEAM-23. Until then a saved chip opens read-only.

### 7.3 Templates (Dialog, MANAGER+)
- A list of templates (name, times, break, colour dot), plus "New template":
  - name 1–100;
  - times;
  - break 0–120;
  - colour from 6 categorical swatches, each with a dark pair (**D14**).
- Edit and delete ship with BE-TEAM-23.

### 7.4 Bulk
- **Copy previous week:**
  - A confirm states "Copies 38 shifts from 29 Sep – 5 Oct to this week. Shifts for suspended members are skipped."
  - Sends one `POST schedule/shifts/bulk` (≤ 200).
  - The result Sheet lists created shifts and conflicts by row (BE-TEAM-22).
- **Apply template:** template × members (multi-select) × days (weekday chips). It shows the count before sending ("12 shifts") and returns the same result sheet.

### 7.5 375 and 768
- 375: a **day view** (**D9**) with ‹ Wed 8 Oct › and a Today button. Each member is a row with their shifts as chips; Add shift is a FAB-free header `+`.
- 768: the week grid with a 140 px name column and two-line chips; the grid scrolls horizontally with a sticky name column.

---

## 8. Leave (`/team/leave`, `scheduling` on)
- **STAFF:** "Request leave" (primary) and a list of their own requests with the status word (Pending `warning`, Approved `success`, Rejected `muted-foreground`).
  - The request sheet has: type (a free-text `Combobox` ≤ 50, suggesting Annual, Sick, Unpaid, Personal); start and end as business date keys with end ≥ start; reason ≤ 500.
  - Cancel own pending request needs BE-TEAM-25.
- **MANAGER+:** `SegmentedControl` Pending N · Approved · Rejected · All, plus a date range (overlap filter, BE-TEAM-25).
  - Rows show member, type, "Sat 11 – Sun 12 Oct · 2 days", reason, and requested time.
  - Approve and Reject each go through a confirm. At launch the confirm is plain; there is no appointments request (TEAM-FR-41).
  - Own requests show no Approve for a manager.
  - A 409 `LEAVE_NOT_PENDING` refreshes the row: "Already approved".
- The Leave tab count is the pending total (MANAGER+ only).

---

## 9. States (00 §6.1), per section

| Section | loading | error | forbidden | feature-disabled | empty | other |
|---|---|---|---|---|---|---|
| Stats strip | number skeletons 24 × 16 | "—" + Retry tooltip | absent for STAFF / ACCOUNTANT (no request) | `team` | zeros are data | — |
| Members list | `Shimmer` over 8 placeholder rows (avatar, two lines, role, status) | ErrorState in the table + Retry; filters kept | — | `team` | "Only you so far" | grace read-only; suspended business: owner actions only |
| Member sheet | header + 4 section skeletons | per-section ErrorState (permissions tree failed: role still editable) | actions absent with a reason line | — | — | target removed meanwhile: "No longer on the team" + close |
| Permission editor | switch row skeletons per group | inline Alert + Retry | not openable | — | — | escalation → inline re-sync |
| Invite | — | inline per field / code | absent | — | — | plan limit state |
| Clock control | pill skeleton (width of "Clock in") | pill "Clock unavailable" + Retry | — | absent with `team` off | — | offline disabled; auto-closed notice |
| Attendance | 6 row skeletons | ErrorState + Retry | ForbiddenState (STAFF by URL), no request | `team` | "Nobody clocked in on …" | stale indicator after a failed poll |
| Rota | sticky header + 8 row skeletons with 2 chip skeletons each | ErrorState in the grid + Retry, never an empty grid (TEAM-FR-44) | ForbiddenState for ACCOUNTANT, no request | `scheduling` | "No shifts this week" | conflicts; members list failed: grid shows "Couldn't load members" |
| Leave | 5 row skeletons | ErrorState + Retry | ForbiddenState for ACCOUNTANT | `scheduling` | STAFF "No leave requested"; MGR "Nothing waiting for approval" | — |
| Invite accept page | full-page skeleton | expired / cancelled / wrong account states | — | — | — | signed out → sign in or register with the email prefilled |

Codes: `TEAM_*` and `LAST_OWNER` are inline per §5 (handlers already in `client-core/errors/handlers.ts`). `RATE_LIMITED` disables the control with a countdown. `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` render the shell state. A codeless 403 renders ForbiddenState, never a toast.

## 10. Motion, freshness, keyboard

- **Motion:**
  - Sheets and popovers slide 16 px and fade over 200 ms ease-out (as the till).
  - A row whose status changed gets a 600 ms `primary/8` tint.
  - On clock-in the pill morphs width over 160 ms.
  - `prefers-reduced-motion`: fades only.
- **Freshness:**
  - No sockets in this domain.
  - Every mutation patches from the response and refetches uncached (the API's 60 s list cache must be gone first, BE-TEAM-09).
  - The on-duty column and Attendance "now" poll every 60 s while visible.
  - `shifts/current` refetches on focus and visibility.
  - The rota refetches on focus.
- **Keyboard:**
  - `1`–`4` switch tab (not in inputs); `/` focuses search; `I` opens Invite (if allowed); `C` toggles the clock popover; Esc closes the top-most sheet.
  - Rota: arrows move the cell cursor, Enter on an empty cell opens Add shift, Enter on a chip opens it, `[` / `]` move to the previous / next week, `T` jumps to this week (TEAM §8 a11y).
  - Permission editor: switches are labelled and grouped with headings; Space toggles.
  - Focus is always visible (3 px `ring`). `Kbd` hints show from 1024 with a fine pointer.

## 11. Components and modules

### Reuse as is (`packages/ui`)
`PageTabs`, `StatStrip`, `DataTable` (server mode, URL state, `cardRow` at 375), `Avatar`, `Badge`, `Sheet`, `Dialog`, `ConfirmDialog`, `DropdownMenu`, `Popover`, `Tooltip`, `Select`, `Combobox`, `RadioGroup`, `Switch`, `Input`, `Textarea`, `Field`, `OtpInput`, `TimeInput`, `DateStepper`, `SegmentedControl`, `EmptyState`, `ErrorState`, `Skeleton`, `Spinner`, `Kbd`, `Alert`, `Toaster`, `Icon`, `ConnectionIndicator` (offline only). App: `PageHeader`, `ReadOnlyNotice`, the account area's `SettingsSection` pattern for the sheet sections.

### Add to `packages/ui` (story, unit test and axe test each)
- **`MemberRow`:** the avatar, name / email, role, status word and on-duty line, with a `compact` variant for 375.
- **`PermissionGroup`:** a heading with a count, plus `Switch` rows with label, description and the revoked or disabled reason.
- **`ClockPill`** and **`ClockPopover`:** states `off | on | busy | offline | unavailable`. Props: `startedAt`, `now`, `onclockin`, `onclockout(notes)`.
- **`RosterGrid`:** a sticky name column and day header, row and day cells, the cell cursor, `oncell(memberId, dateKey)` and `onchip(shiftId)`. `Timeline` primitives are reused where they fit.
- **`ShiftChip`:** `times`, `template`, `tone` (categorical), `overnight`, `attendance` (`in HH:mm | not-in | none`).
- **`LeaveBand`:** hatched, spanning cells, with a type label and status. It shares the hatch with the tables "out" pattern.
- **`DateInput`** if it isn't already there from tables (business date keys).
- **Icons for the registry** (Solar): `team` (users-group-rounded, already there), `invite` (user-plus-rounded, alias of `user-add`), `clock-in` (play-circle), `clock-out` (stop-circle), `attendance` (checklist), `rota` (calendar), `leave` (sun-fog / beach), `template` (copy), `permission` (shield-check), `pin` (password / key-minimalistic-square), `leave-business` (logout-3), `suspend` (user-block-rounded).

### Add to `packages/client-core`
- **`team/`:**
  - keys `team.list(filters)`, `team.stats`, `team.member(id)`, `team.permissionTree`, `team.invitations`, `team.onDuty`;
  - fetchers and mutations for invite, resend / cancel invite, update (manager path), role, permissions, suspend, reactivate, remove, leave, and PIN set / reset;
  - `permissionsSavePayload(effective, defaults)`, which never returns `[]`;
  - the export URL builder.
- **`clock/`:** keys `clock.current(user)`, `clock.history(filters)`; clock-in / out / correct; a shared 60 s ticker.
- **`schedule/`:** keys `schedule.roster(week)`, `schedule.templates`, `schedule.leave(filters)`, `schedule.conflicts(args)`; shift / template / bulk / leave mutations; `copyWeekPayload(roster, fromWeek, toWeek, activeMemberIds)`.
- **tz helpers** (exist from orders and tables): `weekStartKey(dateKey)`, `zonedDayRange(dateKey, zone)` → `[from, to)` instants.
- **storage registry:** none persisted beyond `team.rota.view` (Day / Week on phones). No member data is persisted (PII, §8 of the PRD).

### Add to `packages/domain`
- `team-rules.ts`: `canManage`, `assignableRoles`, `targetRank`, `isLastActiveOwner(members, target)`, with the CI matrix test against the API service (§3.2).
- `TEAM_STATUS_META`, `INVITE_STATUS_META`, `LEAVE_STATUS_META` as `{label, tone, icon}`. `TEAM_INVITATION_STATUSES` already exists and is unused by the API today.
- `LEAVE_TYPE_SUGGESTIONS`, `SHIFT_BREAK_MAX` 120, `BULK_SHIFT_MAX` 200, `CLOCK_AUTO_CLOSE_HOURS` (**D7**), `PIN_LENGTH` {min 4, max 6}, `isWeakPin`.
- **Nav / registry fix:** `feature-registry.ts` gives `scheduling` the route `/schedule`; PRD 11 and this brief use `/team/schedule`. The capability map must map `/team/schedule` and `/team/leave` to `scheduling` (TEAM-FR-31).

### Add to `packages/validation`
`inviteSchema`, `permissionsSaveSchema` (minItems 1 or reset), `shiftSchema` (`HH:mm`, start ≠ end, break ≤ 120), `templateSchema`, `leaveSchema` (end ≥ start, date keys), `clockCorrectionSchema` (reason required), `pinSchema` (4–6 digits, not weak).

### Routes
- `team/+layout.server.ts`: capabilities, tabs, counts, the stats and on-duty loads (settled, per role).
- `team/+page.svelte` (Members, `?member=`), `team/attendance/+page.svelte`, `team/schedule/+page.svelte` (`?week=`), `team/leave/+page.svelte`.
- `team/commissions` stays a 404 (deferred).
- `(public)/invite/[token]/+page.svelte` (accept; BE-TEAM-06).
- The clock control goes in `TenantShell` (top bar) and `TillRail`.

### Screens harness
`apps/web/tests/screens/team.shots.ts` writes to `docs/frontend/design/screens/team/`. See §16.

## 12. Copy

- **Statuses:** Active, Suspended, Inactive; Pending invite, Expired, Cancelled; On duty since 09:05, Off; Pending, Approved, Rejected; Auto-closed.
- **Durations:** "2 h 14" in the pill, "8 h 32" in rows, "7 h 52 worked" in toasts. Hours are never shown as decimals.
- **Dates:** "Mon 6 Oct", "6 – 12 Oct 2026", "Joined 3 Mar 2026".
- **Roles** use display names: Owner, Franchise owner, Manager, Staff, Accountant. Raw keys never appear.
- **Permission labels** come from the tree with the business vocabulary.
- Sentence case, no exclamation marks, no "Oops", no "seat" or "stylist".

---

## 13. Test and screenshot plan

### 13.1 Unit and component
- **`packages/domain`:**
  - `canManage` / `assignableRoles` cover the full matrix (owner, franchise owner, manager, staff, accountant × each target role × self, and a franchise owner as the target) against fixtures generated from `team.service.ts`;
  - `isWeakPin`, plus the `permissionsSavePayload` cases (equal → reset; subset → list; empty → refused);
  - `weekStartKey` under Asia/Kolkata and America/New_York, plus a DST week.
- **`packages/ui`:** stories, unit tests and axe tests for `MemberRow`, `PermissionGroup`, `ClockPill` / `ClockPopover`, `RosterGrid` (keyboard cursor), `ShiftChip`, `LeaveBand`.
- **client-core:** contract tests that no request body ever has `permissions: []`, that the manager path uses `PATCH /team/:id` and owners use the owner routes, and that bulk payloads are ≤ 200.

### 13.2 API (each BE-TEAM fix ships with its spec)
- `team.service.spec.ts`:
  - BE-TEAM-05 (manager → accountant refused with `TEAM_ROLE_ESCALATION`, including with custom permissions);
  - -06 / -07 invitation lifecycle (create, accept by matching verified email, expire, cancel, resend; seat counted at accept);
  - -10 leave; -11 remove closes the open clock shift and cancels future shifts but keeps the past;
  - -12 concurrent clock-in creates one row (unique-violation path);
  - -15 correction audited, own entry refused.
- `schedule.service.spec.ts`:
  - **BE-TEAM-19 cross-tenant member refused** (a member of business B on business A's shift → 400, and no row);
  - start = end refused; date-only parsing;
  - the 409 payload shape; bulk cap and per-row results;
  - leave self-approval refused; double approve → `LEAVE_NOT_PENDING`; overlap filter.
- A tenant-isolation pass (`tenant-isolation-auditor`) on the diff.
- No money path in phases A–C. The existing `commission.calculator.spec.ts` and `commission.service.spec.ts` stay green, and commission changes wait for their own brief (money-path rules apply then).

### 13.3 E2E (Playwright)
- **Role × target matrix:** the offered actions equal the backend outcome; forced requests trigger each code's message (PRD §12).
- **Invite:**
  - a new email accepts via the link, signs up, and lands in the business with the role;
  - an existing account accepts via the link (**D3**);
  - the plan limit state appears.
- **Permission editor:** revoke `operations:create` → that member's order create 403s; reset → it succeeds again.
- **Clock:**
  - STAFF clocks in from the shell with `scheduling` off;
  - a double tap makes one shift;
  - a manager sees "On duty since";
  - a correction shows "Edited by".
- **Rota:**
  - `timezoneId: 'America/Los_Angeles'` with business Asia/Kolkata at 06:00 IST Monday → that Monday is today;
  - an overnight shift saves after the warning;
  - a conflict is listed in the sheet;
  - Copy previous week sends one request;
  - ACCOUNTANT gets forbidden with no roster request.
- **Deferred:** no `/commissions` or `/appointments` request anywhere, and `/team/commissions` is a 404.
- **axe:** clean on every tab and dialog. The rota is fully keyboard-operable.

### 13.4 Screenshots: 375 × 812, 768 × 1024, 1024 × 768, 1280 × 800; light and dark each
| Shot | 375 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| tm01 Members (owner, with on-duty) | ✓ | ✓ | ✓ | ✓ |
| tm02 Members as STAFF (read-only, no stats) | ✓ | | | ✓ |
| tm03 Pending invites filter | ✓ | | | ✓ |
| tm04 Member sheet (manager viewing staff) | ✓ | ✓ | ✓ | ✓ |
| tm05 Permission editor with a revoked default and an escalation error | ✓ | | ✓ | ✓ |
| tm06 Invite dialog (owner) and manager variant (staff only) | ✓ | ✓ | | ✓ |
| tm07 Suspend / remove / last-owner disabled | ✓ | | | ✓ |
| tm08 Approval PIN set dialog, weak-PIN error, owner reset confirm | ✓ | | | ✓ |
| tm09 Clock pill off / on / popover / offline / auto-closed notice | ✓ | ✓ | ✓ | ✓ |
| tm10 Attendance day and week, correction dialog | ✓ | ✓ | ✓ | ✓ |
| tm11 Rota week with leave band, overnight chip, today's attendance | (day view) ✓ | ✓ | ✓ | ✓ |
| tm12 Add shift sheet with overnight warning and conflict list | ✓ | ✓ | | ✓ |
| tm13 Templates dialog; Copy previous week result sheet | ✓ | | | ✓ |
| tm14 Leave as STAFF and as manager (pending) | ✓ | ✓ | | ✓ |
| tm15 States: loading, error, forbidden (ACCOUNTANT on rota), `team` off, `scheduling` off, grace read-only | ✓ | | | ✓ |
| tm16 Invite accept page: signed out, expired, wrong account | ✓ | ✓ | | ✓ |

---

## 14. Backend gaps (BE-TEAM-NN)

Compared PRD 11 (minus the VIEWER and deferred parts) with `apps/api` on `dev`. BE-TEAM-01..05 keep the meanings PRD 11 §11 gave them. Priority: **P0** blocks a launch goal or is a security defect, **P1** is needed for a launch requirement, **P2** is polish or a follow-up. Phase as in §1.2.

| ID | Gap (evidence) | PRD | Pri | Phase |
|---|---|---|---|---|
| BE-TEAM-01 | Member-limit refusal is a codeless 403 with a prose message (`team.service.ts:438-445`, `:530-536`). Add `PLAN_LIMIT_REACHED` with `details {current, limit}`. | TEAM-FR-17 | P1 | A |
| BE-TEAM-02 | Order status on commission statement lines (only if BE-42 slips). | TEAM-FR-49 | — | Later (deferred) |
| BE-TEAM-03 | `GET team/permissions` is `@BusinessRoles(RESTAURANT_OWNER, MANAGER)` (`team.controller.ts:156`), yet franchise owners can edit permissions. Add FRANCHISE_OWNER. | TEAM-FR-22 | P1 | A |
| BE-TEAM-04 | No name / email search on `GET team` (`team.controller.ts:68-96`; `findAll` / `findByStatus` duplicate each other at `team.service.ts:245-329`). Add `q` (case-insensitive on user name / email) and merge the two methods. | TEAM-FR-04 | P2 | A |
| BE-TEAM-05 | **Managers can still create accountants.** `assertCanAssignRole` allows any role ranked below the actor (`team.service.ts:170-172`); ACCOUNTANT ranks 2 < MANAGER 3 (`packages/domain/src/roles.ts:395-402`). It is only refused by accident, when the accountant defaults include `billing:refund`, which the manager lacks. Sending `customPermissions: ['operations:read']` (invite) or `{role: 'accountant', permissions: [...]}` (`PATCH /team/:id`, `team.service.ts:670-677`) succeeds, and the member then passes `canSeeRevenue` by role (`roles.ts:414-419`). Refuse non-owners assigning anything but `staff` with `TEAM_ROLE_ESCALATION` (Q24). | TEAM-FR-11, Q24 | **P0** (privilege) | A |
| BE-TEAM-06 | **Invitations to new people go nowhere.** For an email with no account, `inviteByEmail` writes an audit row and emails a register link (`team.service.ts:605-643`), but no invitation is stored (there is no invitation model in `schema.prisma`, and `TEAM_INVITATION_STATUSES` in `packages/domain/src/statuses.ts:183-189` is unused). Signing up never joins the business. Add a `TeamInvitation` model (hashed token, normalised email, role, permissions, invitedBy, expiresAt), `GET team/invitations`, resend / cancel, and `POST /invitations/:token/accept` for the signed-in user whose **verified** email matches. The seat is counted at accept, and the accept is audited. Absorbs the invitations half of BE-48. | TEAM-FR-19..21, G1 | **P0** | A |
| BE-TEAM-07 | **Silent add and two account oracles.** (a) An invite to an existing account adds them at once without consent (`team.service.ts:553-602`), and `status: 'added'` vs `'pending'` tells any manager whether an email has a platform account. (b) `POST team/add` (`team.controller.ts:203-227` → `team.service.ts:412-506`) adds any user by id, and "User not found" vs "already a member" probes user ids. Route existing accounts through the BE-TEAM-06 accept link (**D3**) and remove `POST team/add` (already out of scope in PRD 11). | TEAM-FR-20 | P1 (security) | A |
| BE-TEAM-08 | Invite email isn't normalised: `@IsEmail()` only (`dto/invite-member.dto.ts:12-15`) and an exact `user.findUnique({email})` (`team.service.ts:555`), so "Priya@x.com" misses "priya@x.com". Trim and lower-case in the DTO. | TEAM-FR-19 | P2 | A |
| BE-TEAM-09 | Team reads are cached server-side by role + path: list 60 s, stats 30 s, permission tree 300 s (`team.controller.ts:70, 130, 155`; key built in `lib/common/interceptors/http-cache.interceptor.ts`). After a suspend or role change, the next list read can serve the old row for up to a minute (BE-46). Drop the TTL on list, stats and `:id`, or bust on every team write. | TEAM-FR-07 | P1 | A |
| BE-TEAM-10 | No "leave business" for non-owners. `DELETE team/:id` is owner-only (`team.controller.ts:342-345`) although the service allows self-removal (`team.service.ts:1010-1019`). Add `POST team/me/leave` for any member, with `LAST_OWNER` enforced. | TEAM-FR-08, edge 1 | P1 | A |
| BE-TEAM-11 | **Remove is a cascading hard delete.** `businessUser.delete` (`team.service.ts:1021`) cascades to `Shift` (`schema.prisma:2245`), `LeaveRequest` (`:2270`), `OvertimeLog`, `StaffCommission` (`:1286`) and `ManagerPin`, so the past rota and leave history vanish. Meanwhile the member's open `StaffShift` (keyed by `userId`, `:1018-1036`) stays `active` forever, inflating on-duty counts and `account.service.ts:1042-1047`. On suspend and remove: close the open clock shift (`closedBy: system`, audited) and cancel future shifts. On remove: keep the past rows (soft-remove the membership, or `SetNull` plus a name snapshot). Overlaps SCH-09. | TEAM-FR-16, edge 6 | P1 | A |
| BE-TEAM-12 | **Clock-in race.** `clockIn` does `findFirst` then `create` (`team.service.ts:1105-1122`), and `staff_shifts` has no partial unique index (`migrations/20260404000000_add_staff_shifts/migration.sql:18-21`), so a double tap makes two open shifts. `clockOut` closes one (`:1133-1149`) and `shifts/current` keeps returning the other. Add a unique index on `(restaurant_id, user_id) WHERE status = 'active'`, map P2002 to 409 `SHIFT_ALREADY_OPEN`, and replace the 404 on clock-out (`:1137-1139`) with 409 `NO_OPEN_SHIFT`. | TEAM-FR-29 | P1 | B |
| BE-TEAM-13 | No list of who is on duty (BE-DR-03). `getOnDutyCount` exists (`team.service.ts:1202-1206`) but isn't exposed. Add `GET team/shifts/active` (MANAGER+): `{count, shifts: [{businessUserId, userId, clockInAt}]}`. | TEAM-FR-54, -56 | P1 | B |
| BE-TEAM-14 | Clock history can't be filtered by date: `GetShiftHistoryDto` has only `userId` / `limit` / `offset` (`dto/update-member.dto.ts:79-91`; `team.service.ts:1170-1197`). Add `from` / `to` instants (the client sends business-timezone day bounds) and a `businessUserId` filter; return `edited` / `autoClosed` flags. | TEAM-FR-30 | P1 | B |
| BE-TEAM-15 | Forgotten clock-outs can't be fixed. There is no correction route, so a missed clock-out becomes a multi-day `durationMins`. Add `PATCH team/shifts/:id` (MANAGER+, never one's own; times plus a required reason; audited with before / after) and a sweep that auto-closes shifts open longer than `CLOCK_AUTO_CLOSE_HOURS` (**D7**) with `autoClosed: true`. | TEAM-FR-29, -30 | P1 | B |
| BE-TEAM-16 | Unbounded strings: `SuspendMemberDto.reason` (`dto/update-member.dto.ts:67-71`) and `ClockOutDto.notes` (`:73-77`). Cap at 500. | TEAM-FR-16, -29 | P2 | A/B |
| BE-TEAM-17 | Team and schedule responses are untyped in the contract (`content?: never`, e.g. `TeamController_findAll` in `packages/contract/src/schema.d.ts` ~19384), and `limit` / `offset` are marked required. Add response DTOs (`@ApiOkResponse`) and optional query params so client-core is typed. | §6 contracts | P1 | A |
| BE-TEAM-18 | Export dates in UTC: `joinedAt` and the filename use `toISOString()` (`team.controller.ts:118, 124`). Use the business timezone. | TEAM-FR-05 | P2 | A |
| BE-TEAM-19 | **Cross-tenant member on a shift (SCH-02).** `createShift` never checks that `dto.businessUserId` belongs to this business (`schedule.service.ts:63-121`). The row is written with this tenant's `restaurantId`, and `getRoster` then returns the foreign member's name and email (`:159-166`). Suspended members can be rostered too. Check `businessUser {id, restaurantId, status: 'active'}`, else 400 `SHIFT_MEMBER_INVALID`; same in `detectConflicts`. | TEAM-FR-35, §8 tenancy | **P0** (launch blocker, tenant leak) | C |
| BE-TEAM-20 | The conflict 409 is a joined string (`schedule.service.ts:75-82`), so the UI can't list clashes; and check-then-create isn't atomic (`:66-114`), so two managers can double-book. Return `{code: 'SHIFT_CONFLICT', conflicts: [{shiftId, date, startTime, endTime}]}` and serialise per member (a transaction plus advisory lock). | TEAM-FR-36 | P1 | C |
| BE-TEAM-21 | Shift input holes: start = end is saved (it is only skipped by conflict detection, `schedule.service.ts:552`); `date` is `@IsDateString()` (`dto/index.ts:56-58`), which accepts full datetimes that `new Date()` shifts across midnight for non-UTC offsets; `breakMinutes` has no maximum (`dto/index.ts:35-39, 74-78`). Require `YYYY-MM-DD`, refuse start = end, and cap break at 120 and below the shift length. | TEAM-FR-35, -37, Q25 | P1 | C |
| BE-TEAM-22 | Bulk has no cap (`dto/index.ts:86-91`) and runs sequentially with string errors by index (`schedule.service.ts:123-148`). Add `@ArrayMaxSize(200)` and per-row `{index, code, conflicts}`. | TEAM-FR-39, SCH-26 | P1 | C |
| BE-TEAM-23 | No shift or template edit / cancel / delete (BE-48), and the roster doesn't filter cancelled shifts (`schedule.service.ts:150-170`). Add `PATCH` / `DELETE schedule/shifts/:id` (cancel = `status: 'cancelled'`) and `PATCH` / `DELETE schedule/templates/:id`. | TEAM-FR-37, -38 | P1 | C |
| BE-TEAM-24 | Roster and overtime parse raw query strings with `new Date()` (`schedule.controller.ts:144-148, 340-344`): garbage → Invalid Date → 500, and the range is uncapped. Use a DTO with date keys and ≤ 42 days. | TEAM-FR-33, -44 | P2 | C |
| BE-TEAM-25 | Leave: a manager can approve their own request (SCH-21; `schedule.service.ts:309-348` never compares the approver with the requester). Approve and reject are check-then-update (`:314-343`, `:355-384`); use a conditional update → 409 `LEAVE_NOT_PENDING`. The date filter matches `startDate` only, so leave spanning into the range is missed (`:408-416`, SCH-26). There is no cancel-own-pending, and the `status` query is unvalidated (`schedule.controller.ts:232`). | TEAM-FR-40, -41 | P1 | C |
| BE-TEAM-26 | The overtime report is always empty: nothing writes `OvertimeLog` (only read at `schedule.service.ts:440`). Either compute overtime from `StaffShift` vs `Shift`, or keep it hidden (**D10**). | TEAM-FR-42 | P2 | Later |
| BE-TEAM-27 | Audit gaps. No audit rows for templates, shifts, bulk, leave approve / reject (all of `schedule.service.ts`) or clock in / out. `UPDATE_MEMBER` records only field names, not before / after (`team.service.ts:718-727`). Add them (actor, target, before / after; never PINs or notes bodies). | §8 security, TEAM-FR-53 | P1 | A–C |
| BE-TEAM-28 | Approval PIN vs PRD (BE-POS-03 is built). The PIN regex allows 4–8 digits (`manager-approval/dto/manager-approval.dto.ts:14`) where the PRD says 4–6; there is no weak-PIN rule and no own-PIN status (`pinSetAt`) read; a forgotten PIN can only be reset by an owner (no password path); and `resetPin` (`manager-approval.service.ts:122-145`) has no rank check, so any owner can clear a franchise owner's PIN. | TEAM-FR-52, -53 | P2 | A |
| BE-TEAM-29 | Every member, STAFF included, gets every colleague's email and stored permission list from `GET team` and `GET team/:id` (`team.service.ts:245-284, 334-361`); the roster and leave payloads include emails too (`schedule.service.ts:164, 296, 425`). For staff-tier callers, return name, avatar, role, status only (**D8**). | §8 PII | P2 | A |
| BE-TEAM-30 | Breaks inside a clock shift (BE-DR-04). | TEAM-FR-55 | — | Later |
| BE-TEAM-31 | Shared-till quick switch: a personal operator PIN per member so orders and clock events on one signed-in till are attributed to the person at it. Not built; a new model, a session-less operator token and attribution on orders. | **D6** | — | Later |

Commission items (BE-42 reversals, SCH-09 rows surviving removal, SCH-12 flat-rate bound, BE-TEAM-02) stay with the deferred commissions work. `StaffCommission` also cascades on member delete (`schema.prisma:1286`), which BE-TEAM-11's soft remove would fix for when that work returns.

---

## 15. Decisions and PRD 11 amendments

### 15.1 Decisions for the user (recommended default first)
- **D1, one Team workspace** (default — confirm). Members · Attendance · Rota · Leave as tabs under one Team nav entry, gated per role and feature. Alternative: separate "Team" and "Schedule" nav entries, as the registry's `/schedule` route implies.
- **D2, phasing** (default — confirm). A (members and access) and B (clock and attendance) first, then C (rota and leave) in a second PR. Breaks, overtime, commissions, payroll and quick-switch come later. Alternative: build A–C in one go.
- **D3, inviting someone who already has an account** (default — confirm). They get the same accept link as a new person; nobody is added without consent, and the inviter can't tell whether an email has an account. Alternative: keep today's instant add with a notification email.
- **D4, invitation expiry** (default — confirm). 7 days; resend issues a new link and restarts the clock; cancel kills the link.
- **D5, clock control placement** (default). A top-bar pill for every member and on the till rail; not on the Team page only.
- **D6, shared till** (default — confirm). At launch each person signs in to the till with their own account (or signs the shared one out and in). A personal operator PIN to switch the person at the till without signing out is a later phase (BE-TEAM-31). Alternative: build quick-switch now, which is a sizeable API change.
- **D7, forgotten clock-outs** (default — confirm). Auto-close after **16 h** open, flagged "Auto-closed", and corrected by a manager with a reason. Alternative: no auto-close; managers fix them by hand.
- **D8, what STAFF see of colleagues** (default — confirm). Name, photo, role and status only; emails and permission lists only for managers and owners (BE-TEAM-29). Alternative: everyone sees emails, as today.
- **D9, rota on phones** (default). A day view with a stepper; the week grid from 768.
- **D10, overtime** (default). Hidden at launch because the API never records any. Alternative: build overtime from clock data vs the rota (BE-TEAM-26) now.
- **D11, removing a member** (default — confirm). Keep their past shifts, leave and clock history; cancel future shifts; close an open clock shift. Alternative: delete everything (today's behaviour).
- **D12, custom permissions at invite** (default). Behind a collapsed "Customise access"; most invites just pick a role.
- **D13, conflict override** (default — confirm). No "Save anyway": a clash must be resolved. Alternative: allow managers to save overlapping shifts with a warning (split shifts and double cover).
- **D14, template colours** (default). Six categorical swatches with dark pairs; the colour is a 3 px bar, never a filled chip.
- **D15, approval PIN length** (default). 4–6 digits as the PRD says; tighten the API from 4–8 (BE-TEAM-28).

### 15.2 Amendments to write into PRD 11
1. **§2, §5.2, §12:** drop every VIEWER row, column and criterion (role removed 2026-10-07). TEAM-FR-11's picker becomes owner: manager, staff, accountant; manager: staff.
2. **TEAM-FR-19..21:** invitations are stored and accepted by a link for new and existing accounts (BE-TEAM-06, -07; D3, D4). TEAM-FR-20's `status: 'added'` branch goes; the Pending invites view ships at launch.
3. **TEAM-FR-08:** "Leave business" uses `POST team/me/leave` (BE-TEAM-10).
4. **TEAM-FR-16:** the remove consequences are "future shifts cancelled; past shifts, leave and clock history kept; open clock shift closed" (BE-TEAM-11, D11).
5. **New FR, clock correction (D7):** managers correct a member's clock entry with a reason (audited, not their own); shifts open longer than 16 h auto-close, flagged.
6. **New FR, Attendance tab:** day and week views of clock history in the business timezone, with on-duty now (TEAM-FR-30, -54).
7. **§3 / TEAM-FR-31:** the routes are `/team/schedule` (Rota) and `/team/leave` (Leave), both gated on `scheduling`; align `feature-registry.ts` (`/schedule`).
8. **TEAM-FR-42:** hidden at launch (D10, BE-TEAM-26).
9. **§6 / TEAM-FR-52, -53:** the PIN routes are `PUT …/manager-pin` and `DELETE …/manager-pin/:memberId` (as built), plus a status read (BE-TEAM-28).
10. **§8 PII:** staff-tier callers don't receive colleagues' emails (D8, BE-TEAM-29).
11. **§7 grace read-only:** clock in / out stay enabled in grace read-only.

### 15.3 Blockers
- **BE-TEAM-19** (cross-tenant shift member) blocks phase C, as SCH-02 already did.
- **BE-TEAM-05** and **BE-TEAM-06** block phase A's goals (the role picker rule and invitations that work).
- Phase B's on-duty UI waits on BE-TEAM-13. Without it, the on-duty column, the count and today's attendance don't render (as PRD 11 allows), but the clock itself works.
