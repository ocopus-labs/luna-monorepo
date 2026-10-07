# PRD 17 — Franchise

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update). Period-over-period comparison beyond two client calls is out (BE-49 decision). **India-only launch** (FIX-LOG Decision 2026-10-06): locations are in India, money is INR formatted `en-IN`, tax is GST per location; other countries, currencies and regimes are hidden at launch while the code stays generic.
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced sections: §4 capability map, §6 data fetching, §7 errors, §15 exports & URLs.

## 1. Problem and goals

A franchise groups locations under one brand. Today a suspended franchise can't be opened even by its founding owner (the slug lookup 403s with no code), co-owners can't be managed, founding-owner and last-owner codes aren't handled, revenue is summed across currencies and counts cancelled/unpaid orders, and "Push menu" corrupts every item at every location.

| # | Goal (measurable) |
|---|---|
| G1 | The founding owner can always reach and reactivate a suspended franchise (GAPS-12, BE-33). |
| G2 | Every ownership rule (`FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED`, `LAST_FRANCHISE_OWNER`, `FRANCHISE_INACTIVE`) has a dedicated UI state; actions that would be refused are not offered (`FRANCHISE-FRANCHISESLUG-TEAM-MF-01/02`). |
| G3 | No money is summed, shared or charted across currencies (GAPS-47). At launch every location is INR (India-only launch), so one `en-IN` figure is shown; the per-currency code path stays generic and unit-tested. |
| G4 | No franchise action can write a menu template into item categories (BE-13). |
| G5 | Franchise read-only members are one role, `viewer` (`manager` merged into it, Q38), (they no longer get location access: business `VIEWER` removed 2026-10-07). |

## 2. Personas and roles

> **Business VIEWER removed (decision 2026-10-07).** Franchise `viewer` (and legacy `manager`) stays as the read-only *franchise console* role, but it no longer maps to a business role at locations: a franchise viewer has **no location access** unless they also hold a direct membership there. Rows below that say "business `VIEWER`" at locations (§2 "Access at locations", FRN-FR-32, edge case 5, the location e2e) are void.

Franchise roles: `franchise_owner` (founding owner = `Franchise.ownerId`, plus co-owners) and `viewer`. Franchise `manager` is **merged into `viewer`** (Q38, BE-new-FRN-02): it was already read-only and resolved to business `VIEWER` at locations; existing `manager` rows are shown and treated as Viewer, and `manager` is never offered. Backend: reads any active member; **every mutation `franchise_owner` only**. Franchise owners may enable/disable features and preview type changes at their locations (Q63, FRN-FR-35).

| Capability | Endpoint | Founding owner | Co-owner | Viewer (incl. legacy manager) |
|---|---|---|---|---|
| List my franchises | `GET /franchise` | ✓ | ✓ | ✓ |
| Create franchise (plan gate `checkMultiLocationAccess`) | `POST /franchise` | any signed-in user on a multi-location plan | | |
| Open overview / locations / team / analytics / audit trail / settings (read) | `GET /franchise/slug/:slug`, `/:id/{businesses,staff,analytics,audit-trail}` | ✓ (also while suspended, BE-33) | ✓ (active only) | ✓ (active only) |
| Add / transfer in / remove location | `POST /:id/businesses/create`, `POST /:id/businesses`, `DELETE /:id/businesses/:bid` | ✓ | ✓ | — |
| Push menu | `POST /:id/sync-menu` | blocked until BE-13 | | — |
| Push settings | `POST /:id/sync-settings` | hidden (FRN-FR-24) | | — |
| Enable/disable features, type-change preview at a location | the three feature routes (PRD 16) | ✓ (Q63) | ✓ (Q63) | — |
| Edit name/description/logo | `PATCH /:id` | ✓ | ✓ | — |
| Suspend / reactivate / delete franchise | `PATCH /:id {status}`, `DELETE /:id` | ✓ | — (`FOUNDING_OWNER_REQUIRED`) | — |
| Invite / change role / remove members | `POST /:id/staff`, `PATCH|DELETE /:id/staff/:userId` | ✓ (incl. co-owners) | ✓ (non-owners only) | — |
| Demote / deactivate / remove a co-owner | as above | ✓ | — (`FOUNDING_OWNER_REQUIRED`) | — |
| Demote / remove the founding owner | — | never (`FOUNDING_OWNER_PROTECTED`) | | |
| Access at locations | business guard fallback | business `FRANCHISE_OWNER` | `FRANCHISE_OWNER` | none (VIEWER removed 2026-10-07) |

Ownership transfer is support-only (FIX-LOG Decision 2026-10-05). Sources: [franchise README](../current/pages/(protected)/franchise/README.md) (backend role model), [team](../current/pages/(protected)/franchise/[franchiseSlug]/team/page.md#access).

## 3. Scope

- **In:** `/franchise` ([doc](../current/pages/(protected)/franchise/page.md)), `/franchise/create` → redirect ([doc](../current/pages/(protected)/franchise/create/page.md)), `/franchise/setup` ([doc](../current/pages/(protected)/franchise/setup/page.md)), `/franchise/[franchiseSlug]` overview ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/page.md)), `/locations` ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/locations/page.md)), `/analytics` incl. compare ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/analytics/page.md)), `/audit-trail` ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/audit-trail/page.md)), `/settings` ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/settings/page.md)), `/team` ([doc](../current/pages/(protected)/franchise/[franchiseSlug]/team/page.md)), and the franchise layout/header.
- **Out / non-goals:**
  - Menu template authoring and push until BE-13 lands and a template schema exists.
  - Editing `configSource` after transfer (needs backend).
  - Franchise settings editing (`PATCH /:id/settings`) beyond what FRN-FR-25 allows; settings push.
  - Server-side audit-trail filters (GAPS §5 P2) — client labels only.
  - Ownership transfer (support-only).
  - Franchise revenue share (FRANCHISE-REVENUE-SHARE-SPEC) — not built.
  - Email invitations for non-existent accounts (backend invites existing accounts only).
  - Locations outside India, non-INR currencies and non-GST tax regimes: hidden at launch, code stays generic (FIX-LOG Decision 2026-10-06, India-only launch; Q71).
  - A distinct franchise `manager` role: merged into `viewer` (Q38).

## 4. User stories

| ID | Story |
|---|---|
| FRN-US-01 | As a founding owner, I want to reactivate my suspended franchise from my franchise list, so that I'm never locked out. |
| FRN-US-02 | As a founding owner, I want to promote a trusted partner to co-owner and later demote or remove them, so that I keep control. |
| FRN-US-03 | As a co-owner, I want to be told plainly when an action needs the founding owner, so that I know who to ask. |
| FRN-US-04 | As a franchise owner, I want to compare locations' revenue this period vs last period (per currency; INR at launch), so that I can spot under-performers. |
| FRN-US-05 | As a franchise viewer, I want to see the network without controls I can't use. |
| FRN-US-06 | As an owner, I want to set up a franchise with its first location including tax and payment methods, without creating duplicates on reload. |
| FRN-US-07 | As an owner, I want an audit trail across locations that never exposes customer personal data. |

## 5. Functional requirements

### 5.1 List, create, setup

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-01 | `/franchise` lists franchises where the user is an active member with name, status, location count and the caller's `userRole`. Deleted franchises are hidden. Suspended ones show a "Suspended" badge and no dead link: the founding owner gets **Reactivate**; others see "Suspended — contact <founding owner name>". | Suspended franchise: founding owner sees Reactivate; co-owner sees no link. | `FRANCHISE-MF-01`, `FRANCHISE-SA-01`, `-SA-02`, GAPS-12 |
| FRN-FR-02 | Reactivate = `PATCH /franchise/:id {status:'active'}` after a confirm; on success open the overview. `FOUNDING_OWNER_REQUIRED` → "Only the founding owner can reactivate". | Founding owner reactivates and lands on the overview; co-owner attempt (forced) shows the code message. | `FRANCHISE-SA-01`, FIX-LOG access batch |
| FRN-FR-03 | Load error shows error + retry, distinct from "no franchises". | Force `GET /franchise` 500: error state. | `FRANCHISE-MF-02`, GAPS-13 |
| FRN-FR-04 | Create CTA shown only when the plan allows multi-location (pre-check `GET /subscription/me` + `GET /subscription/usage`); otherwise an upgrade CTA into the plan-change flow (18-platform-admin BIL). The plan-gate 403 from `POST /franchise` renders the same upgrade state. | Free plan: "Upgrade to create a franchise" → billing change-plan. | `FRANCHISE-MF-03`, `FRANCHISE-CREATE-MF-01`, `FRANCHISE-SETUP-SA-01` |
| FRN-FR-05 | `/franchise/create` redirects to `/franchise/setup` (no separate form). | GET `/franchise/create` → 308 to setup. | `FRANCHISE-CREATE-MF-02` |
| FRN-FR-06 | Setup wizard: brand → first location → payment & tax (as business setup: `PATCH /business/:id/settings`, `PUT …/qr/settings`, `PUT …/tax/settings`, with regime/currency/country from `packages/domain`). **India-only launch:** country is India (not a choice), currency INR, timezone defaults to Asia/Kolkata, the address uses state + 6-digit pincode, and the regime is GST with the location's state as place of supply and an optional GSTIN validated against that state; other options are hidden at launch. The franchise is created once and the draft is **server-side** (Q38): it carries an `incomplete` flag until the wizard finishes, so a reload or another device resumes it and never creates a second. Payment methods use the shared tender set (`cash`, `card`, `upi`, `digital`, Q66). The menu-template step is removed. | Reload after step 1, or open setup on a second device: the wizard resumes the same franchise (`incomplete: true`); `GET /franchise` lists one. Finishing clears `incomplete`. The first location has GST, INR, Asia/Kolkata and the chosen payment methods; no country/currency/regime picker is rendered; a GSTIN whose state code doesn't match the location's state is rejected inline. | `FRANCHISE-SETUP-MF-01`, `-MF-02`, `-MF-03`, `-SA-02`, GAPS-44, GAPS-51, Q38, Q66, Q71, BE-new-FRN-03, FIX-LOG 2026-10-06 |
| FRN-FR-07 | Field limits from `packages/validation` (name ≤ 100, description ≤ 500, …); server 400 messages shown per field. | Typing 101 chars blocks Next. | `FRANCHISE-CREATE-MF-03`, `FRANCHISE-SETTINGS-MF-03` |
| FRN-FR-08 | Setup errors handled by code: plan gate (upgrade), location limit (upgrade/usage), validation. | Location-limit 403 shows the usage-based upgrade copy. | `FRANCHISE-SETUP-MF-04` |

### 5.2 Franchise shell and status handling

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-09 | The `[franchiseSlug]` layout resolves `GET /franchise/slug/:slug` → `{franchise, userRole}` and branches: 404 → not-found page; codeless 403 → "You don't have access to this franchise"; **`FRANCHISE_INACTIVE`** → suspended or deleted state (from `franchise.status` or the code's details). | Each response renders its own screen; no generic error page. | `FRANCHISE-FRANCHISESLUG-MF-01`, BE-33 |
| FRN-FR-10 | **Suspended state:** founding owner sees the franchise header plus "This franchise is suspended" with **Reactivate** (FRN-FR-02); other members see the suspended notice with no data calls. Requires BE-33 (founding owner can read a suspended franchise). | With BE-33: founding owner opens a suspended franchise by URL and reactivates. | `FRANCHISE-FRANCHISESLUG-SA-01`, GAPS-12, BE-33 |
| FRN-FR-11 | `FRANCHISE_INACTIVE` returned by any call after the layout loaded (status changed meanwhile) re-reads the layout and shows the suspended state. | Suspend in another tab, then click a tab here: suspended state, no raw message. | locations/team/analytics Access |
| FRN-FR-12 | Section nav is role-filtered: mutation-only affordances hidden for viewers (incl. legacy managers, Q38); every page shows a "Read-only" marker for them. Header shows name, status, location count, member count and role label ("Viewer (read-only)"; a legacy `manager` row shows the same label, Q38). | Viewer: no Add/Remove/Invite controls anywhere. | `FRANCHISE-FRANCHISESLUG-MF-05`, `-TEAM-MF-03` |
| FRN-FR-13 | Every mutation invalidates the layout data (header counts, name, logo) and the page's own list (00 §6). | Add a location: header count +1 without reload. | `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-03`, `-SETTINGS-MF-02`, `-TEAM-MF-04` |

### 5.3 Overview and analytics

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-14 | All money is **per-currency**: KPIs show one figure per currency (never summed), ranking and share are computed within each currency, and charts are grouped by currency (one chart or axis per currency). At launch every location is INR (India-only launch), so the UI shows one INR bucket formatted `en-IN` (lakh grouping); the generic multi-currency path stays. | E2E: an INR franchise shows `₹1,23,456.00`-style figures and one chart. Unit test (`moneyEntries`): INR + USD inputs give two buckets and no mixed axis. | `FRANCHISE-FRANCHISESLUG-MF-02`, `-ANALYTICS-MF-01`, GAPS-47, Q73, FIX-LOG 2026-10-06 |
| FRN-FR-15 | Revenue labelled "Gross order value (incl. unpaid and cancelled)" until the franchise aggregate uses net revenue (BE-new-FRN-01); then "Revenue (net of refunds)". | Label matches backend semantics in a seeded test with a cancelled order. | `FRANCHISE-FRANCHISESLUG-MF-03`, `-ANALYTICS-MF-03`, GAPS-29 |
| FRN-FR-16 | Analytics period in the URL (`7d|30d|90d|ytd|custom`), ≤ 366 days. **Each location's range is in its own business timezone** and franchise aggregates sum per-location calendar dates (Q38); the page states "Dates are each location's local date". At launch locations default to Asia/Kolkata, but the per-location rule is kept. | Reload keeps the period. Seeded locations in Asia/Kolkata and another zone: an order at 23:30 local is counted on that location's local date; the timezone note is visible. | `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-02`, `-MF-04`, GAPS-46, Q38, BE-new-FRN-01 |
| FRN-FR-17 | **Compare (decision BE-49): two client calls** to `GET /franchise/:id/analytics` — current range and the immediately preceding range of equal length — joined per location; deltas (revenue, orders, AOV) shown per location within its currency. `analytics/compare` is not used. | Network log: two `/analytics` calls with adjacent ranges; a location with no prior data shows "new". | `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-01`, BE-49 decision |
| FRN-FR-18 | Overview loads businesses and analytics independently; a failed businesses call shows a partial-data notice, not a silently missing map. Reads uncached. | Force businesses 500: KPIs render, map area shows error + retry. | `FRANCHISE-FRANCHISESLUG-MF-04`, GAPS-13, GAPS-15 |
| FRN-FR-36 | **Revenue and orders over time** on franchise analytics: a daily series (weekly when the range exceeds 90 days) for the URL period, one chart per currency (FRN-FR-14), each location's orders bucketed on its own local date (FRN-FR-16), with the revenue label of FRN-FR-15. Charts per 00 `FND-FR-115` (EvilCharts) with a table alternative and tooltips giving the exact `en-IN` amount and order count. Needs BE-DR-11 (franchise analytics time series per currency); until it ships the chart is not rendered and no series is assembled from per-location totals or extra calls. | With BE-DR-11, an INR franchise on "Last 30 days" shows one chart with 30 daily points whose sum equals the revenue KPI. A 180-day custom range shows weekly points. Without BE-DR-11 no time-series chart and no extra requests. | `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02`, BE-DR-11, design-refs R09, R10 |
| FRN-FR-37 | **Recent-activity card** on franchise analytics (any franchise member): the latest 5 entries from `GET /franchise/:id/audit-trail?limit=5&offset=0`, rendered by the FRN-FR-33 per-action renderer (actor, action label, location, time in the location timezone, PII-free summary; raw `details` never shown), with "View all" → `…/audit-trail`. Loads independently of the analytics widgets. | Seeded customer-update audit row: the card shows the action and location but no phone or email. Force the audit call 500: the card shows retry and the charts still render. "View all" opens the audit-trail page. | `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-03`, FRN-US-07, design-refs R09 |

### 5.4 Locations

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-19 | List locations (non-deleted) with type, `configSource`, city/state/pincode (Indian address format at launch) and map. Owners: Add new location (`POST /:id/businesses/create`, location-limit aware), Transfer in, Remove. | Viewer: list and map only. | locations User actions |
| FRN-FR-20 | Transfer-in picker lists only businesses the caller **owns** that have no franchise (needs per-business role/owner in `GET /business`, BE-34; until then filter `ownerId === user.id`). Optional `configSource` choice (`franchise`/`hybrid`/`local`, default `hybrid`) with an explanation of each. | Business where the caller is manager isn't listed. | `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-02`, `-SA-01`, BE-34 |
| FRN-FR-21 | Remove confirm states: the business becomes standalone (`configSource: local`), isn't deleted, and franchise members lose access to it. | Confirm copy contains all three facts. | `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-05` |
| FRN-FR-22 | **Push menu is not shipped** until BE-13 (no template written into item categories) and a template schema exist; the capability map marks it unavailable. | No "Push menu" control in the build; `sync-menu` never called. | `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-01`, `FRANCHISE-SETUP-MF-03`, BE-13 |
| FRN-FR-23 | `FRANCHISE_INACTIVE`, location-limit and plan 403s handled by code (FRN-FR-11, upgrade CTA). | Location-limit: upgrade CTA with current usage. | `-LOCATIONS-MF-04` |
| FRN-FR-35 | **Franchise owners manage location features** (Q63): from a location row, founding owners and co-owners open that location's features page (PRD 16) and can enable/disable features and preview a business-type change. Viewers get no entry point. Depends on `FRANCHISE_OWNER` being added to the three feature routes (BE-new-FRN-04). | Given a co-owner whose resolved role at the location is `franchise_owner`, when they disable a feature, then the feature routes return 2xx and the toggle persists after reload, and the type-change preview loads. Given a viewer, no features entry is rendered. | Q63, PRD 02 ONB-FR-12, PRD 16 SET-FR-54, BE-new-FRN-04 |

### 5.5 Settings

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-24 | Push settings hidden until settings are editable and a preview lists affected locations (`configSource = franchise` only). | No push control at launch. | `FRANCHISE-FRANCHISESLUG-SETTINGS-MF-01` |
| FRN-FR-25 | Owners edit name, description, logo (`PATCH /:id`); viewers see a read-only form with "You can view but not change these settings". | Manager: inputs disabled with the notice. | settings Access |
| FRN-FR-26 | Danger zone (founding owner only): **Suspend** (`PATCH /:id {status:'suspended'}`) with a confirm explaining all locations lose franchise-granted access and only the founding owner can reactivate from `/franchise`; **Delete** (`DELETE /:id`, soft delete) with a typed-name confirm and accurate copy (locations become standalone; not "permanent" if the backend soft-deletes). Co-owners don't see the zone; a forced call shows `FOUNDING_OWNER_REQUIRED`. | Co-owner: no danger zone. Founding owner suspends → redirected to `/franchise` with the suspended badge. | `-SETTINGS-SA-01`, `-SA-02`, GAPS-22 |

### 5.6 Team and founding-owner rules

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-27 | Member list with role and status; the founding owner's row is labelled "Founding owner" and never has demote/deactivate/remove actions. | Founding owner row: no action menu for anyone. | `-TEAM-MF-01`, FIX-LOG Decision 2026-10-05 |
| FRN-FR-28 | Founding owner sees demote/deactivate/remove on **co-owner** rows; co-owners see actions only on viewer rows. | Co-owner viewing another co-owner: no actions. | `-TEAM-MF-01`, `-SA-01`, IDT-14 |
| FRN-FR-29 | Invite (existing accounts only; copy says so and that no email is sent) with role `franchise_owner` (founding owner only) or `viewer` (read-only, same as business viewer at locations). `manager` is not offered (merged into `viewer`, Q38); existing `manager` members are listed as Viewer. | The co-owner's role picker has only `viewer`; the founding owner's has `franchise_owner` and `viewer`; no picker contains `manager`. A seeded `manager` member renders as "Viewer". Copy present. | `-TEAM-MF-03`, `-MF-04`, `-SA-01`, Q38, BE-new-FRN-02 |
| FRN-FR-30 | Activate/deactivate a member (`PATCH …/staff/:userId {status}`) for owners, subject to the same rules. | Deactivate a viewer: status shows Inactive after invalidation. | `-TEAM-SA-02` |
| FRN-FR-31 | Code handlers: `FOUNDING_OWNER_REQUIRED` → "Only the founding owner can do this"; `FOUNDING_OWNER_PROTECTED` → "The founding owner can't be demoted or removed"; `LAST_FRANCHISE_OWNER` → "A franchise needs at least one active owner"; `FRANCHISE_INACTIVE` → FRN-FR-11. Each re-reads the list. | One test per code via mocked responses. | `-TEAM-MF-02`, GAPS-19 |
| FRN-FR-32 | **Void (VIEWER removed 2026-10-07):** franchise viewers have no location access. Was: franchise viewers (incl. legacy managers) reaching a location see it as business VIEWER: read-only banner, no write actions (capability map from the effective business role, BE-35 when available). | Franchise viewer opens a location's menu: no edit controls; no 403 toasts. | team Role semantics, IDT-13 (fixed), BE-35 |

### 5.7 Audit trail

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FRN-FR-33 | Paginated (`limit` ≤ 50 client-capped, `offset`) audit list across locations, rendered by a **per-action renderer** that shows actor, action label, location, time (location timezone) and a PII-free summary; raw `details` is never rendered. Unknown actions show the action key only. | Seeded customer-update audit row: no phone/email visible. | `-AUDIT-TRAIL-MF-02`, `-MF-03`, GAPS-57 |
| FRN-FR-34 | No client-side search/filter over the loaded page; a note says filters are not available yet. Entries for removed locations: note "Entries from removed locations aren't shown". | No filter control; note present. | `-AUDIT-TRAIL-MF-01`, `-MF-03` |

## 6. Data and contracts

| Flow | Endpoint (`/api/v1`) | Contract types |
|---|---|---|
| List / create | `GET /franchise`, `POST /franchise` | `FranchiseSummary {id, slug, name, status, userRole, ownerId, incomplete, _count}` (`incomplete` = server-side setup draft, BE-new-FRN-03) |
| Resolve | `GET /franchise/slug/:slug` | `{franchise, userRole}`; error `FRANCHISE_INACTIVE` (BE-33) |
| Update / status / delete | `PATCH /franchise/:id {name?, description?, logo?, status?}`, `DELETE /franchise/:id` | `FranchiseStatus = active|suspended|deleted` |
| Locations | `GET /franchise/:id/businesses`, `POST /franchise/:id/businesses/create`, `POST /franchise/:id/businesses {businessId, configSource?}`, `DELETE /franchise/:id/businesses/:businessId` | `FranchiseLocation {configSource: franchise|hybrid|local, address{city,state,pincode,country,lat,lng}, timezone, currency}` |
| Staff | `GET /franchise/:id/staff`, `POST /franchise/:id/staff`, `PATCH/DELETE /franchise/:id/staff/:userId` | `FranchiseMember {userId, role: franchise_owner|viewer, status, isFoundingOwner (derived from ownerId)}` |
| Analytics | `GET /franchise/:id/analytics?startDate&endDate` ×2 for compare | `FranchiseAnalytics` with per-location `currency` |
| Audit | `GET /franchise/:id/audit-trail?limit&offset` | `FranchiseAuditEntry` (renderer by action) |
| Location features (Q63) | the three feature routes owned by PRD 16 | see PRD 16 |
| Setup reuse | `GET /subscription/me`, `GET /subscription/usage`, `PATCH /business/:id/settings`, `PUT /business/:id/qr/settings`, `PUT /business/:id/tax/settings`, `GET /business` | see settings/billing PRDs |

- **Domain constants:** franchise roles (`franchise_owner`, `viewer`), statuses, `configSource` values with descriptions, audit action labels (generated), countries/regimes/currencies (launch set: India / GST / INR; others hidden).
- **Validation:** franchise name ≤ 100, description ≤ 500, logo URL/data; invite email; location pincode (6 digits); optional GSTIN (15 chars, state code matches the location's state).
- **Client state:** keys `franchise:list`, `franchise:<id>` (layout), `franchise:<id>:locations|staff|analytics:<range>|audit:<page>`; the setup draft is server-side (`incomplete` flag, Q38) and the local registry only caches its id (scope user, cleared on finish or sign-out).
- **Realtime:** none.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Suspended | Offline |
|---|---|---|---|---|---|---|
| List | skeleton | "No franchises yet" + create/upgrade CTA | retry | n/a | badge + Reactivate (founder) | banner |
| Shell / any page | skeleton | per page | retry | no-access screen | FRN-FR-10 | banner; mutations disabled |
| Analytics | skeleton | "No location data for this period" | retry | — | — | — |
| Team | skeleton | "Only you so far" | retry | — | — | — |

| Code | Behaviour |
|---|---|
| `FRANCHISE_INACTIVE` | FRN-FR-09/10/11. |
| `FOUNDING_OWNER_REQUIRED` / `FOUNDING_OWNER_PROTECTED` / `LAST_FRANCHISE_OWNER` | FRN-FR-31. |
| Plan gate / location limit 403 | Upgrade CTA (FRN-FR-04/08/23). |
| `RATE_LIMITED` | Retry countdown. |

## 8. Non-functional requirements

- **Currency:** per-currency buckets via the client-core `moneyEntries` helper; never sum across currencies. Launch: INR, `en-IN` formatting.
- **Timezone:** location-local times in audit and analytics labels (default Asia/Kolkata at launch).
- **PII:** audit renderer is PII-free by construction (allowlist of fields per action); member emails shown only to franchise members.
- **Accessibility:** destructive confirms (suspend, delete, remove co-owner) require explicit confirmation with focus on Cancel; map has a list alternative.
- **Performance:** overview ≤ 2 s with 50 locations; analytics compare's two calls in parallel.

## 9. Edge cases

1. Founding owner is the only owner and tries to leave → `LAST_FRANCHISE_OWNER`/`FOUNDING_OWNER_PROTECTED`; copy points to support for ownership transfer.
2. Co-owner promoted by the founding owner tries to demote the founder (forced request) → `FOUNDING_OWNER_PROTECTED`.
3. Franchise suspended while a member is on the team page → next call `FRANCHISE_INACTIVE` → suspended state.
4. A location's own business is suspended but the franchise is active → location row shows "Business suspended"; opening it shows the business-suspended screen (`BUSINESS_SUSPENDED`).
5. Direct `BusinessUser` row suspended at a location for a franchise viewer → viewer fallback blocked; location opens to "no access".
6. Locations in three currencies (not possible at launch; unit-tested on the generic path), period with one currency empty → only non-empty buckets shown, empty currencies omitted.
7. Compare where the previous range predates the franchise → deltas show "new" not "+∞%".
8. Setup draft resumed on another device → server draft found via `GET /franchise` (`incomplete: true`, Q38) and the wizard reopens at the first unfinished step.
9. Transfer-in of a business already in another franchise → server error shown; picker excludes it.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Suspended franchise unreachable, founder locked out (`FRANCHISE-FRANCHISESLUG-MF-01`) | Status-aware list and shell; reactivate (BE-33) | GAPS-12 |
| Co-owners can't be managed (`-TEAM-MF-01`) | Founding-owner rules in UI | FIX-LOG 2026-10-05 |
| Codes shown raw (`-TEAM-MF-02`, `-LOCATIONS-MF-04`) | Handlers per code | GAPS-19 |
| Manager presented as editor (`-TEAM-MF-03`) | `manager` merged into `viewer`; "Read-only" everywhere | Matches backend; Q38 |
| Cross-currency sums and axes (`-MF-02`, `-ANALYTICS-MF-01`) | Per-currency | GAPS-47 |
| Push menu corrupts menus (`-LOCATIONS-MF-01`) | Not shipped | BE-13 |
| Wizard creates duplicates; first location untaxed (`FRANCHISE-SETUP-MF-01/02`) | Resumable; tax/payment step | Correct setup |
| Raw audit `details` (`-AUDIT-TRAIL-MF-02`) | PII-free renderer | PII rules |
| `/franchise/create` duplicate form (`FRANCHISE-CREATE-MF-02`) | Redirect | One path |
| Analytics shows totals and per-location sums only (`FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02/03`) | Design-reference additions: revenue and orders over time per currency once BE-DR-11 ships (FRN-FR-36); a PII-free recent-activity card linking to the audit trail (FRN-FR-37) | design-refs R09, R10 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Need | Status |
|---|---|---|
| BE-33 | Founding owner can read a suspended franchise; `FRANCHISE_INACTIVE` code on the slug lookup | queued (blocks FRN-FR-10) |
| BE-13 | Push menu must not write the template key into item categories | queued (FRN-FR-22 hides the action regardless) |
| BE-34 | Caller's role per business in `GET /business` | not queued (fallback: `ownerId`) |
| BE-35 | Context returns effective permissions and `franchiseAccess` | not queued |
| BE-49 | Compare via two client `/analytics` calls | **decided** |
| BE-new-FRN-01 | Franchise aggregated analytics use net revenue (`sumNetRevenue`) and exclude cancelled/unpaid; extend BE-26; bucket each location by its own timezone (Q38) | not queued |
| BE-new-FRN-02 | Merge franchise `manager` into `viewer` in the role list (invites reject `manager`; existing rows migrated or read as viewer) | **decided** (Q38), not queued |
| BE-new-FRN-03 | Server-side setup draft: `incomplete` flag on the franchise, cleared on finish | **decided** (Q38), not queued |
| BE-new-FRN-04 | Add `FRANCHISE_OWNER` to the three feature routes (enable, disable, type-change preview) | **decided** (Q63), not queued; blocks FRN-FR-35 |
| BE-TEAM-03 | Franchise owners may read `GET /team/permissions` at their locations (PRD 11) | proposed, not queued |
| BE-40 | Validate tax regime and currency ids (launch set GST/INR) | queued |
| BE-DR-11 | Franchise analytics time series, per currency (`FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02`) | queued (FIX-LOG) — FRN-FR-36 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q38 (manager role) → franchise `manager` merged into `viewer` (FRN-FR-29, FRN-FR-12, §2).
- Resolved: Q38 (analytics timezone) → each location's own timezone, aggregates by calendar date per location (FRN-FR-16).
- Resolved: Q38 (setup draft) → server-side draft with an `incomplete` flag, resumable across devices (FRN-FR-06, edge case 8).
- Resolved: Q63 → franchise owners can enable/disable features and preview type changes; `FRANCHISE_OWNER` added to the three feature routes (FRN-FR-35).
- Resolved: Q71 → India only at launch: INR, `en-IN`, GST per location (FRN-FR-06, FRN-FR-14).

## 12. Release criteria

- [ ] E2E: founding owner suspends, sees the badge, reactivates from `/franchise` and by URL (with BE-33).
- [ ] E2E: founding owner promotes, demotes and removes a co-owner; co-owner can't act on owners; founding owner row has no actions.
- [ ] E2E: each ownership code renders its message (mocked).
- [ ] E2E: franchise viewer opens a location — no access state (business VIEWER removed 2026-10-07).
- [ ] E2E: INR franchise shows `en-IN` figures; compare makes two adjacent-range calls. Unit: multi-currency input never sums across currencies.
- [ ] E2E: setup reload and second-device resume (server `incomplete` draft); one franchise created; first location has GST, INR and Asia/Kolkata; no country/currency/regime picker.
- [ ] E2E: co-owner toggles a feature at a location (with BE-new-FRN-04); invite pickers never offer `manager`.
- [ ] Build check: no `sync-menu` / `sync-settings` call sites.
- [ ] PII test: audit trail with seeded customer changes renders no phone/email.
- [ ] a11y: axe clean; danger-zone confirms keyboard-only.
