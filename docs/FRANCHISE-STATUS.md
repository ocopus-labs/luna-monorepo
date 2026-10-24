# Franchise — Status & Known Gaps

**Audited:** 2026-07-19 · **Scope:** `apps/api/src/modules/franchise/`, `apps/api/src/lib/common/guards/`, `frontend/src/routes/(protected)/franchise/`

The franchise feature reads as finished because nothing in the code says otherwise — there are **zero TODO/FIXME markers** across the whole surface. The gaps below were all unmarked. This file is the marker.

---

## 1. Fixed on 2026-07-19

### Cross-tenant authorization holes (was: live exposure)

`franchise.controller.ts` carried no `@Roles`, `@BusinessRoles`, or `@UseGuards`. Authorization was delegated entirely to the service, and the service skipped it on 7 of 21 endpoints. The global `RolesGuard` needs a `@Roles` decorator to act, and `BusinessAccessGuard` keys off a `businessId` param while these routes use `:id` for the _franchise_ — so both no-opped.

Any authenticated user who knew a franchise UUID could:

| Endpoint                                              | Exposure                                 |
| ----------------------------------------------------- | ---------------------------------------- |
| `GET /franchise/:id` · `/slug/:slug`                  | Read any franchise                       |
| `GET /franchise/:id/businesses`                       | Enumerate its locations                  |
| `GET /franchise/:id/staff`                            | Read staff names + emails                |
| `GET /franchise/:id/analytics` · `/analytics/compare` | Read revenue per location                |
| `GET /franchise/:id/audit-trail`                      | Read audit logs for every business in it |
| `POST /franchise/:id/sync-menu`                       | **Overwrite the menu at every location** |

**Fix:** added `FRANCHISE_ROLES` (`OWNER` / `MEMBER`), made `validateFranchiseAccess` public, and threaded `userId` into `getBusinesses`, `getStaff`, `getAggregatedAnalytics`, `getLocationComparison`, `getAuditTrail`, and `pushMenuToLocations`. Reads gate on `MEMBER`; menu sync gates on `OWNER`. `getById`/`getBySlug` now 403 when `getUserRole` returns null instead of returning the franchise anyway.

`pushMenuToLocations` additionally: takes `userId`, always re-scopes caller-supplied `locationIds` by `franchiseId` (so the list can't reach outside the franchise), excludes deleted locations, and runs all location writes in **one transaction** instead of a sequential loop that could half-apply.

`POST /franchise/:id/sync-menu` now has a real `SyncMenuDto` — the body was previously an inline type, so the `ValidationPipe` validated nothing.

> CAT-8b (2026-10-24): `sync-menu` and `PATCH menu-template` are deprecated aliases of "link the outlets to the brand catalog" (bump each outlet's catalog revision; nothing copied). See `docs/catalog/README.md` › CAT-8b.

### First franchise tests

There were none. Added:

- `franchise.service.spec.ts` (19 tests) — every previously-unguarded method rejects a non-member and admits a viewer; menu sync is owner-only; `locationIds` gets re-scoped; writes land in one transaction. Verified these fail when a guard is removed.
- `business-access.guard.spec.ts` (9 tests) — the franchise fallback at `business-access.guard.ts:68-102`, which is what lets a franchise owner reach locations with no `BusinessUser` row. It was the highest-risk authz path in the system and had zero coverage. Pins that franchise membership grants access **only** within the same franchise, and that `@BusinessRoles` still applies to franchise-derived access.

### Frontend defects

- `franchise/+layout.svelte` passed `businesses={[]}` hardcoded — the sidebar showed "0 businesses" throughout the franchise section. The layout loader now fetches businesses + subscription alongside franchises.
- **Audit-trail page was orphaned** — fully built and paginated, with nothing linking to it. Added to the overview quick-nav (now 5 cards).
- **"Add Location" created a standalone business.** It sent you to `/business/setup`, which called plain `createBusiness` — the franchise context was silently dropped, and the only real attach path was the retroactive "Transfer Existing" dialog. Now passes `?franchise=&franchiseSlug=&franchiseName=`; setup shows franchise context, attaches via `addBusinessToFranchise` after creation, and Cancel returns to the franchise. _Attach happens after create rather than via `createBusinessUnderFranchise` because that endpoint's body doesn't accept `logo` or `subType`._ If the attach fails the business still exists, and the toast points at the transfer path.
- Team page used raw `alert()`/`confirm()` while the rest of the section used `toast` + `AlertDialog`. Now consistent.

---

## 2. Known gaps — not fixed

### Scaffolding that looks real

- **`getLocationComparison` is a one-line alias of `getAggregatedAnalytics`.** `/analytics/compare` returns byte-identical data to `/analytics` — no ranking, no period-over-period, no benchmarking. Now carries a docstring saying so.
- **`pushMenuToLocations` is semantically wrong even with auth fixed.** It overwrites `MenuItem.categories` on every existing row at each location. It creates nothing, so a location with no `MenuItem` rows receives nothing, and one with N rows gets the template written N times. `Franchise.menuTemplate` is an untyped `Json?` with no defined relation to `MenuItem` — a correct sync needs that schema pinned down first. Now carries a docstring saying so.
- **`getEffectiveSettings` is dead code** in the franchise module and is reimplemented inline in `payment-credentials.service.ts` (~L97-115, ~L214-231). Consolidate onto the service method.
- **Franchise `manager` / `viewer` roles are accepted at the invite boundary and honored nowhere for writes** — every write path allows `franchise_owner` only. `FranchiseUser.permissions` is stored and copied around but **never read for authorization**.
- **`business-access.guard.ts:85-88` is a no-op ternary** (both branches identical) — leftover from an intended franchise→business role-mapping layer that was never written. Consequence: a franchise `manager` maps straight to business `manager` across every location, with no mapping table to constrain future role names.
- **`auth.service.ts:127` checks `'franchise_admin'`**, which is not a value in `USER_ROLES` (the real one is `'franchise_owner'`). That short-circuit never fires for franchise owners.

### Correctness / scale

- **Revenue aggregation loads every order row into memory and sums a JSON field in JS** (`getAggregatedAnalytics`). No `groupBy`, no SQL aggregate, no pagination. It will OOM on real volume. It also treats a missing/malformed `pricing.total` as `0` and ignores refunds, taxes, tips, and cancelled/voided statuses — so `totalRevenue` is **not a trustworthy number**. This must be fixed before any financial feature reads it (see the revenue-share spec).
- **`findById` / `findBySlug` don't filter `status: 'deleted'`** — a soft-deleted franchise is still fully readable and mutable.
- **The `biz-access` cache has no invalidation on franchise membership change** (`business-access.guard.ts:111`, 300s TTL). `removeStaff` doesn't bust it, so a removed franchise staffer keeps access for up to 5 minutes.
- **`updateSettings` is a shallow merge** — writing a nested settings key clobbers its siblings.
- **`syncSettingsToLocations` silently skips `configSource: 'hybrid'` locations** while the controller still reports "Settings synced to N locations".
- **`createBusiness` never calls the franchise `maxLocations` check** that `usage-tracking.service.ts:163-198` already implements. The cap is written but unenforced on the franchise path.

### Not built at all

- **Revenue share / royalties / franchise fees — the entire commercial model.** No schema, no endpoints. `Subscription.franchiseId` exists but no franchise billing consumes it. See `docs/FRANCHISE-REVENUE-SHARE-SPEC.md`.
- No franchise-level audit logging — `AuditLog` has no `franchiseId`, so creating a franchise, inviting staff, and syncing menus are **not audited**. Only per-business logs are fanned in.
- No territory / franchise-agreement / contract-date concept.
- **No geocoding.** `BusinessAddress.lat`/`lng` exist and are optional, but nothing ever populates them — the setup wizard collects street/city/country and stops there. The franchise `LocationMap` therefore renders its empty state for most real businesses. Fixing this means geocoding on address save (Nominatim is free with attribution + rate limits; a paid geocoder if volume justifies it) and backfilling existing rows.
- No admin-side franchise management (`/admin/franchises` doesn't exist), though admins can assign the `franchise_owner` role.
- No enums — `Franchise.status`, `FranchiseUser.role/status`, `Restaurant.configSource` are bare `String` with allowed values only in comments.
- Frontend: no way to change a staff member's role (`updateFranchiseStaff` unused), delete a franchise (`deleteFranchise` unused), edit branding/logo, or edit the menu template you can push. Analytics accepts a date range the UI never supplies.
- `business-switcher.svelte`'s franchise grouping (~50 lines) is unreachable — its only consumer, `dashboard-sidebar.svelte:79`, never passes the `franchises` prop.

---

## 3. Suggested order

1. **Revenue aggregation → SQL `groupBy` over a real money column**, not a JSON field. Prerequisite for anything financial.
2. `findById`/`findBySlug` deleted-filter, and cache invalidation on franchise membership change. Both small, both correctness.
3. (2026-10-07: business VIEWER removed; franchise `manager`/`viewer` now grant franchise-console reads only, no location access.) Decide whether franchise `manager`/`viewer` are real roles. If yes, build the mapping layer and honor `permissions`; if no, drop them from `InviteFranchiseUserDto` so the UI stops offering them.
4. Pin down the `menuTemplate` schema, then rewrite menu sync as an upsert.
5. Revenue share — greenfield, scoped separately in its own spec.
