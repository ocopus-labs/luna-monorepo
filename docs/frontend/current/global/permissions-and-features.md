# Permissions and feature gating

The frontend gates on **role strings** and **feature slugs**. It never sees per-member custom `permissions`: the business context doesn't return them ([business-context.md](business-context.md) §2). The backend is the authority on everything here. UI gating is cosmetic and drifts from it in many places. Paths are relative to `frontend/src/`. For every enum value, see [domain-constants.md](domain-constants.md).

## 1. Roles

| Role | Label (`lib/constants/domain.ts:20-28`) | Scope | Backend |
|---|---|---|---|
| `super_admin` | Super Admin | platform (`user.role`) | `backend/src/lib/auth/roles.constants.ts` `USER_ROLES` |
| `franchise_owner` | Franchise Owner | platform and franchise | same |
| `restaurant_owner` | Owner (filters: "Business Owner", `domain.ts:41`) | business | same |
| `manager` | Manager | business and franchise | same |
| `staff` | Staff | business | same |
| `viewer` | Viewer | business and franchise | same |
| `accountant` | Accountant | business | same |
| `owner` | — | **does not exist on the backend** | used in `SidebarRole` (`constants/sidebar-data.ts:34-35`) and in about 10 checks. Dead weight. |
| `user` | "User" in `ADMIN_ROLE_OPTIONS` (`domain.ts:31-35`) | Better Auth's default platform role | `UpdateUserRoleDto` rejects it, so the admin "demote to User" returns 400 ([domain-constants.md](domain-constants.md), drift #2). |

Helpers (`lib/utils/permissions.ts`): `isReadOnlyRole(role)` is true for `viewer` and `accountant`, and `canModify = !isReadOnlyRole`. `canModify` is used on 13 pages (appointments, resources, coupons, the delivery pages, purchase orders, stock, menu items, pending orders, reviews, team, schedule). `ReadOnlyBanner` uses the same rule (`components/global/read-only-banner.svelte:7`).

**Hardcoded role literals:** 77 occurrences across 24 files outside `domain.ts` and `sidebar-data.ts`. The biggest offenders are `team/+page.svelte` (14), `bottom-nav.svelte` (10), `franchise/[franchiseSlug]/team/+page.svelte` (9) and `admin/users/[id]` (5). The rebuild needs one capability map shared with the backend.

## 2. Every UI gate on role

| Location | Rule | Backend reality / drift |
|---|---|---|
| `hooks.server.ts:76,100`; `(auth)/+layout.server.ts:8`; `login/+page.svelte:100`; `admin/+layout.server.ts:18` | `user.role === 'super_admin'` → admin area. Exempt from maintenance. | match |
| Sidebar `allowedRoles` (`sidebar-data.ts`, filter in `nav-main.svelte:36-40`) | See [app-shell.md](app-shell.md) §4 | `franchise_owner` (and franchise managers) are never listed, so a franchise owner can't see Settings, Team, Menu, Coupons, Reviews, Customers or Cash Drawer, all of which the backend allows. |
| `nav-main.svelte:32-34` `canManageSubscription` | No role, `owner` or `restaurant_owner` | Others have plan-locked items hidden, not shown as locked. |
| `bottom-nav.svelte:57,94-96` | Manager tab set, `MANAGE_ROLES`, `OWNER_ROLES`, `TILL_ROLES` | Cash Drawer has no role filter (viewers see it), while the sidebar restricts it. Analytics and Reports are manager-only here but open to everyone in the sidebar. |
| `pos/new-order/+page.svelte:344-346` `isManager` | owner, restaurant_owner, manager → "Manage tabs" | Excludes franchise_owner. |
| `team/+page.svelte:124` | owner, restaurant_owner or manager can manage | The invite and edit role pickers (`:678-681`, `:740-742`) offer **manager, staff, accountant and viewer to managers too**. The backend rejects that with `TEAM_ROLE_ESCALATION`. Required: managers get only staff and viewer. Permission editing is hidden for `restaurant_owner` targets (`:558`). There's no handling for `TEAM_SELF_EDIT` or `TEAM_TARGET_SENIOR`. |
| `team/commissions/+page.svelte:32-37` `canSetRates` | owner, restaurant_owner, franchise_owner, super_admin | — |
| `coupons/+page.svelte:33` `canEdit = canModify` | Staff can edit | The backend's coupon `MANAGE_ROLES` excludes staff (`backend/src/modules/coupon/coupon.controller.ts:17-22`), so staff hit a 403. |
| `settings/api-keys/+page.svelte` | **No role or plan gate** | The backend requires `KEY_MANAGER_ROLES` (owners and managers, `mcp/api-key.controller.ts:23-52`) and the `api` plan feature. Required: owner and manager on `api` plans only. |
| `settings/*` | Only the sidebar entry is gated (owner, restaurant_owner). The settings layout has no guard, so a manager can open settings by URL. | The backend checks per endpoint. |
| `franchise/[franchiseSlug]/{locations,settings,team}` | `isOwner = userRole === 'franchise_owner'` | — |
| `admin/users*` | Role badge colours and options from `ADMIN_ROLE_OPTIONS` | `user` is invalid, see above. |
| `assistant-usage`, `assistant/empty-state`, `account-dashboard.ts`, `commission.ts`, `team.ts` | Role literals in types and copy | — |

## 3. Features: slugs and tiers

The backend registry is `backend/src/modules/business/config/feature-registry.ts:17-250`. The frontend's marketing and billing copy is `lib/config/pricing.ts:169-358` (`MODULE_CATALOGUE`).

| Slug | Backend min tier | `pricing.ts` | Route gate (`ROUTE_FEATURE_MAP`) | Nav gate |
|---|---|---|---|---|
| pos, orders, customers | FREE | FREE (core) | — | `orders` gates Coupons and Reviews |
| tables | FREE | FREE | `/tables` | Tables |
| menu / services | FREE | FREE | `/menu` (by vertical), `/services` | Menu/Services |
| appointments | FREE | FREE | `/appointments`, `/team/commissions` | Appointments, Commission |
| memberships, classes | FREE | FREE | — | — |
| reservations (needs tables) | FREE | FREE | `/tables/reservations`, `/tables/waitlist` | tables tab bar (`tables/+layout.svelte:28-30`, which treats an empty list as "all on") |
| qr-ordering (needs tables) | FREE | FREE | — | — |
| inventory | FREE | FREE | `/inventory` | Inventory |
| expenses | FREE | FREE | `/expenses` | Expenses |
| loyalty | FREE | FREE | **missing** (`/settings/loyalty`) | — |
| team | FREE | FREE | `/team` | Team |
| analytics | FREE | FREE | — | — |
| delivery | FREE | FREE | **missing** (`/delivery`) | — |
| scheduling (needs team) | FREE | FREE | — | — |
| kds | PRO | PRO | `/kitchen-display` | KDS + `requiredPlan: 'PRO'` |
| ai-assistant | PRO | **missing** | `/assistant` | **Assistant nav entry ungated** |
| api | ENTERPRISE | ENTERPRISE | — | — |
| white-label | ENTERPRISE | ENTERPRISE | — | — |

Feature management: `lib/api/features.ts` provides `getBusinessFeatures`, `enableFeature` and `disableFeature` (`GET/POST/DELETE /business/:id/features…`). They're used by `settings/features/+page.svelte`.

Gating inconsistencies the rebuild must not carry over:
1. An empty `enabledFeatures` **disables** the route gate (`[slug]/+layout.server.ts:74`) and the tables tab filter, but **hides** every gated sidebar item (`nav-main.svelte:44`). The rebuild should treat it as "none" everywhere.
2. Plan locks look at `subscription.plan.slug` (`free` vs anything else, `nav-main.svelte:89-95`). The backend maps unknown slugs to FREE.
3. Page-level gates check only the role; nothing checks the feature. Disabled features reached by URL (`/delivery`, `/settings/loyalty`, `/coupons`) show a 403 as an error or as empty data.

## 4. Upgrade prompts and grace period

| Mechanism | Behaviour |
|---|---|
| `UpgradePromptDialog` (`components/global/upgrade-prompt-dialog.svelte`) | Opened by clicking a plan-locked nav item (only KDS today). Shows hardcoded per-tier bullet lists, with "View Plans" → `/dashboard/billing`. |
| `?feature_disabled=<slug>` | Toast: "The "<slug>" feature is not enabled. Enable it in Settings > Features." (`[slug]/+layout.svelte:13-24`). The raw slug is shown, not the label. |
| Subscription banner | Past-due, cancel-pending and usage ≥80/95% warnings ([errors.md](errors.md) §4). |
| Dashboard upgrade prompt | Dismissible per tab via sessionStorage `dismiss-upgrade-prompt` (`dashboard/+page.svelte`). |
| Grace period | The backend's `FeatureAccessGuard` lets GET through and blocks writes with **`FEATURE_GRACE_READONLY`** while `featureGraceExpiresAt` is in the future (`backend/src/lib/common/guards/feature-access.guard.ts:43-52`). The frontend only **displays** `graceActive`/`graceExpiresAt` on `settings/features/+page.svelte:216-223`, and the assistant maps the code (`components/assistant/agent-errors.ts:57`). No other page disables writes or explains the 403. |
| `FEATURE_DISABLED` / `PLAN_FEATURE_REQUIRED` | Handled only by the assistant. Elsewhere they're a generic 403 message ([errors.md](errors.md)). |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-01` | P0 | No shared capability map: 77 role literals, invented `owner`, no `franchise_owner`, `ai-assistant` missing from the catalogue, plan logic is `free` vs anything | One capability map generated from `roles.constants.ts`, `feature-registry.ts` and the tier map, used by routes, nav and page actions | §1-3 |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-02` | P1 | Franchise owners and managers lose Settings, Team, Menu, Coupons, Reviews, Customers and Cash Drawer | Resolve franchise roles exactly like the backend | `sidebar-data.ts`; `business-membership.util.ts:185-218` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-03` | P1 | Manager invite picker offers manager and accountant, which return `TEAM_ROLE_ESCALATION` | Managers get staff and viewer only | `team/+page.svelte:678-681` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-04` | P1 | API-keys page has no role or plan gate | Owner and manager on `api` plans only; handle `API_KEY_ROLE_REQUIRED` and `PLAN_FEATURE_REQUIRED` | `mcp/api-key.controller.ts:23-52` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-05` | P1 | Coupons editable by staff; the backend 403s | Gate on the coupon manage roles | `coupon.controller.ts:17-22` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-06` | P1 | Grace period only displayed; writes elsewhere 403 with `FEATURE_GRACE_READONLY` | Grace means read-only: disable writes and explain on every gated page | `feature-access.guard.ts:43-52` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-07` | P1 | Empty `enabledFeatures` means all on for the route gate but all off for the sidebar | "None enabled" everywhere | `[slug]/+layout.server.ts:74`; `nav-main.svelte:44` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-MF-08` | P2 | Settings layout has no guard, so managers reach settings by URL | Route-level capability check | settings layout |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-PERMISSIONS-AND-FEATURES-SA-01` | P0 | Capability map shared with the backend: roles incl. franchise, features incl. `ai-assistant`, tiers FREE/PRO/ENTERPRISE, unknown plan slug = FREE | existing sources; share as a package | `feature-registry.ts`; `business.service.ts:767-772` |
| `GLOBAL-PERMISSIONS-AND-FEATURES-SA-02` | P1 | Permission editor can revoke role defaults | existing team permission endpoints | README rebuild requirements |
| `GLOBAL-PERMISSIONS-AND-FEATURES-SA-03` | P1 | Feature-disabled and plan-required boundary states on every gated page | existing codes `FEATURE_DISABLED`, `PLAN_FEATURE_REQUIRED` | [errors.md](errors.md) |
