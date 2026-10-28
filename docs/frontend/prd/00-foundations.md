# PRD 00 — Foundations

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** nothing. Every other PRD builds on this one and cites it as `00 §n` (for example "00 §7 errors"). Section numbers 1–18 are stable; don't renumber them.
- **Inputs:** [GAPS.md](../GAPS.md) (GAPS-xx, BE-xx, "Decisions resolved"), [FIX-LOG Decisions](../../api-audit/FIX-LOG.md#decisions), [order-item contract](_inputs/order-item-contract.md), and the `## Must fix in the rebuild` / `## Should add` tables in [current/global/](../current/global/) (`GLOBAL-*-MF/SA`).

**Template mapping.** This PRD follows [_TEMPLATE.md](_TEMPLATE.md) with one change: the topic sections that other PRDs reference sit at §1–§18, so the template's "Problem and goals" and "Scope" are §0, and its user stories, NFRs, edge cases, changes, dependencies and release criteria are §19–§24. The template's "Functional requirements", "Data and contracts" and "States and errors" are spread across §2–§18, one FR table per topic.

**Stack (decided 2026-10-06, FIX-LOG):** SvelteKit 2 + Svelte 5 runes in a pnpm + Turborepo monorepo: `apps/web` (new app), `apps/api` (backend), `packages/domain`, `packages/contract`, `packages/validation`, `packages/client-core`, `packages/ui` (own components on Bits UI, Tailwind v4 tokens, no shadcn). Launch waits for the rebuild.

---

## 0. Problem, goals and scope

### Problem
The current frontend disagrees with the backend on who may do what, discards error codes, caches data it must not cache, keeps one user's data for the next, and can write money twice (GAPS §1 "10 problems"). These are structural, so they are fixed once here, in shared packages, and every area PRD inherits the fix.

### Goals (measurable at launch)
| # | Goal | Measured by |
|---|---|---|
| G1 | No order, payment, split or checkout is ever recorded twice by a client retry | E2E: forced timeout + retry on each money write yields exactly one server row (§8) |
| G2 | No action is offered that the backend will refuse for role, feature or plan | CI diff of the capability map against the backend is clean; zero hardcoded role literals in `apps/web` (§4) |
| G3 | Every backend error code in §7 has a handler, and no server message is replaced by generic copy | Contract test enumerates the code enum against the handler map (§7) |
| G4 | User B on a shared device sees nothing of user A after A signs out | E2E logout-hygiene scenario (§11) |
| G5 | A failed or forbidden load never renders as empty data and never enables a save | E2E: forced 500/403 per section (§6) |
| G6 | Every route meets WCAG 2.2 AA with zero serious/critical axe violations | axe in CI on every route (§13, §18) |

### Scope
- **In:** cross-cutting behaviour for `apps/web` and the shared packages: identity, roles, tenancy, gating, routing, data fetching, errors, money-path rules, realtime, offline, storage, formatting, design system, package boundaries, URLs, PWA, security, testing.
- **Out / non-goals:** per-page behaviour (area PRDs); visual design; translations other than English (`GLOBAL-FORMATTING-MF-04`, GAPS-49); push notifications and notification centre; anonymous realtime for trackers (`GLOBAL-REALTIME-SA-01`); cold offline boot; everything in GAPS §5 "Out of scope" except campaigns and suppliers, which are in launch scope (BE-20, BE-21).
- **Out at launch (decision 2026-10-06 India-only launch, Q71, Q73):** every country other than India, every tax regime other than GST, every currency other than INR, and non-Indian address formats are **hidden at launch** (not removed): the code, the generated domain lists and the formatters stay generic, and a launch config in `packages/domain` limits what is offered (`FND-FR-113`).
- **Out at launch (decision 2026-10-06 SMS deferred):** no SMS anywhere; customer phone-OTP sign-in, phone binding and `requirePhoneVerification` are hidden (customers use Google sign-in or guest checkout); SMS STOP handling (Q8) is deferred with it. Campaigns are email-only (PRD 10).
- **Out at launch (Q44, Q72):** offline cash-payment intent; offline orders queue without payment and are paid after sync (`FND-FR-72` deferred).
- **Out at launch (decision 2026-10-06: restaurant-only launch):** only the food business types `restaurant`, `cafe`, `bar` and `food_truck` are offered; `salon`, `spa`, `gym`, `retail`, `clinic` and `other` are hidden (`FND-FR-113`). The service-vertical features are hidden by the capability map (`FND-FR-114`): appointments and resources (PRD 12, all FRs deferred), commissions (PRD 11), the services vocabulary, service booking fields and `services` gate (PRD 08), and per-vertical copy. The backend keeps every type and feature; nothing is removed from the generated domain lists.

---

## 1. Personas

| Persona | Identity system | Backend role (business scope) | Main surfaces | Device | Key needs |
|---|---|---|---|---|---|
| **Owner** | Staff (Better Auth `/api/auth`) | `restaurant_owner` (the creator of a business; the *founding* owner of a franchise is `Franchise.ownerId`) | Account dashboard, business setup, every tenant page, settings, billing | Desktop, tablet, phone | Full control; can't be locked out (`LAST_OWNER`); sees plan and grace state |
| **Manager** | Staff | `manager` | POS, orders, KDS, tables, menu edit, inventory, team (staff only), most settings | Tablet, desktop | Day-to-day operations; clear "owner only" states, not 403 toasts |
| **Staff / cashier** | Staff | `staff` | POS (incl. own-shift transactions, PRD 03), orders, tables, KDS, cash drawer (appointments post-launch) | Touch tablet, phone | Fast, touch-first, offline-tolerant ordering; never charges twice |
| **Kitchen** | Staff | `staff` (no separate role; a staff account on a KDS device) | KDS orders queue, hall display | Wall-mounted touch screen | Always-live queue, audible alerts, survives reconnects |
| **Accountant** | Staff | `accountant` | Reports, GST summary, accounting exports, expenses (approve/reject), payments read, refunds | Desktop | Read-mostly finance views; exports; no operational controls |
| **Franchise owner** | Staff + `FranchiseUser` | `franchise_owner` (resolved over every location of an *active* franchise; outranks a direct row) | Franchise console, every location's tenant app | Desktop | Same powers as an owner at each location; founding-owner rules in the console |
| **Franchise viewer** | Staff + `FranchiseUser` (franchise `manager` or `viewer`) | none: no location access (business VIEWER removed 2026-10-07); a location needs a direct membership | Franchise console (read) | Desktop | Read-only across the network |
| **Super admin** | Staff, platform `user.role = super_admin` | none (not a business member; context returns 403). Reaches a tenant only through impersonation | `/admin/*` | Desktop | Platform operations; always sees that they are impersonating |
| **End customer** | Customer (Better Auth `/api/customer-auth`, `EndCustomer`) | n/a | `/order-online/[slug]/**` account, checkout, order history, GDPR | Phone | Signs in with Google (or checks out as a guest) without ever meeting the staff login; phone-OTP sign-in is hidden at launch (decision 2026-10-06 SMS deferred); recovers a paid order in any tab (PRD 06) |
| **Guest** | none (anonymous) | n/a | Marketing pages, QR table ordering, guest checkout, order/delivery/waitlist trackers, public display board | Phone, TV | Works with no cookies; sees the same total the server charges |

Sources: `GLOBAL-PERMISSIONS-AND-FEATURES-MF-02`, `GLOBAL-BUSINESS-CONTEXT-MF-01`, `current/global/business-context.md` §6, `apps/api/src/lib/common/utils/business-membership.util.ts`.

---

## 2. Roles and permissions model

`packages/domain` generates every value below from `apps/api/src/lib/auth/roles.constants.ts` and `business-membership.util.ts`. The rebuild never hand-writes a role string (GAPS-35).

### 2.1 Roles
| Role | Scope | Rank | Owner role? | Assignable through Team? |
|---|---|---|---|---|
| `super_admin` | platform (`user.role`) | 6 | yes | no |
| `franchise_owner` | platform and franchise | 5 | yes | no (franchise invite only) |
| `restaurant_owner` | business | 4 | yes | no (ownership transfer) |
| `manager` | business, franchise | 3 | no | yes |
| `accountant` | business | 2 | no | yes |
| `staff` | business | 2 | no | yes |
| `viewer` | franchise only (business VIEWER removed 2026-10-07) | — | no | franchise invite only |
| `user` | platform default (Better Auth) | — | — | no; valid platform role for the admin role picker once BE-37 lands |
| unknown | — | 0 (fail closed: no permissions) | — | — |

Removed: the invented `owner` and every `canModify`/`isReadOnlyRole` helper (`GLOBAL-DOMAIN-CONSTANTS-MF-01`, GAPS-48).

### 2.2 Role default permissions (`ROLE_PERMISSIONS`)
`●` all actions of the resource · listed actions only · `—` none. Platform (`platform:*`) is super-admin only; `franchise:create/delete` are super-admin only.
(VIEWER removed, decision 2026-10-07: no `viewer` column.)

| Resource | super_admin | franchise_owner | restaurant_owner | manager | staff | accountant |
|---|---|---|---|---|---|---|
| `franchise:*` | ● | read, update, manage_businesses, manage_franchise_staff, view_franchise_analytics, manage_franchise_billing | — | — | — | — |
| `user:*` | ● | create, read, update, ban, unban | — | — | — | — |
| `business:*` | ● | ● | read, update, manage_settings, view_analytics, manage_staff, manage_inventory | read | — | — |
| `operations:*` | ● | ● | ● | create, read, update, complete, cancel | create, read, update, complete | read |
| `billing:*` | ● | ● | ● | create_invoice, read_invoice, process_payment | read_invoice | read_invoice, view_reports, process_payment, refund |
| `catalog:*` | ● | ● | ● | read, update | read | — |
| `inventory:*` | ● | ● | ● | read, update, manage_stock | read | — |
| `scheduling:*` | ● | ● | ● | read, update, reserve | read, reserve | — |
| `expense:*` | ● | ● | ● | read, create | — | read, create, approve, reject |
| `analytics:*` | ● | ● | ● | view | — | view, export |
| `staff:*` | ● | ● | ● | view_attendance, assign_to_operation | — | — |
| `restaurant:*` / `salon:*` / `gym:*` | ● | ● | ● | manage_tables, manage_appointments, manage_attendance | same as manager | — |

### 2.3 Effective-permission rules
| # | Rule (mirrors `getEffectivePermissions` / `resolveBusinessMembership`) |
|---|---|
| R1 | A banned user (unexpired `banExpires`) resolves to no membership anywhere. |
| R2 | A business that doesn't exist grants nothing (`BUSINESS_NOT_FOUND`). |
| R3 | Franchise access counts only through an **active** franchise and an active `FranchiseUser`. Franchise `franchise_owner` → business `franchise_owner` (keeps the franchise-level permission list); franchise `manager` or `viewer` → no location access (business VIEWER removed 2026-10-07). |
| R4 | Active direct row **and** franchise access: the higher-ranked role wins (`franchiseAccess: true` when the franchise role wins). |
| R5 | A suspended/inactive direct row does not block franchise *owner* access. (The franchise-viewer half is moot: VIEWER removed 2026-10-07.) |
| R6 | Owner roles always hold their full role defaults; a stored list on an owner row is ignored. |
| R7 | Non-owner with an empty stored list → role defaults. Non-empty → stored list ∩ role defaults (a stored string can never lift a member above their role). |
| R8 | `@BusinessRoles` checks are **exact-match lists, not a hierarchy**: `manager` does not imply `staff`. The capability map (§4) therefore records the literal role list of each endpoint. |

### 2.4 Team and ownership rules the UI must pre-empt
| Rule | Server code | UI rule |
|---|---|---|
| No self-edit of role/status/permissions | `TEAM_SELF_EDIT` | Own row shows no edit controls |
| Can't act on a more senior member | `TEAM_TARGET_SENIOR` | Controls hidden on rows with rank ≥ caller (except owners acting on owners where allowed) |
| Only owners act on MANAGER+ | `TEAM_OWNER_REQUIRED` | Managers see manager+ rows read-only |
| Can't hand out a role above your own | `TEAM_ROLE_ESCALATION` | Managers' invite/edit pickers offer `staff` only (GAPS-39, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-03`) |
| Granted permissions ⊆ caller's effective permissions | `TEAM_PERMISSION_ESCALATION` | Permission editor lists only the caller's effective permissions |
| Franchise role outranks the edit | `TEAM_FRANCHISE_OUTRANKS` | Row badged "franchise owner", not editable at location level |
| Last active owner is protected | `LAST_OWNER`, `LAST_FRANCHISE_OWNER` | Demote/remove/leave disabled with reason |
| Revoking role defaults | — | Permission editor sends the remaining subset, or `resetToRoleDefaults: true`; never `[]` (rejected) (GAPS-39, `GLOBAL-PERMISSIONS-AND-FEATURES-SA-02`) |
| Franchise founding owner | `FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED` | Only `Franchise.ownerId` can demote/remove co-owners, delete or change franchise status; nobody can remove the founding owner (FIX-LOG Decision 2026-10-05) |

### 2.5 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-01` | `packages/domain` exports `USER_ROLES`, `ROLE_RANK`, `OWNER_ROLES`, `ASSIGNABLE_ROLES`, `PERMISSIONS`, `ROLE_PERMISSIONS`, `getEffectivePermissions()` and `mapFranchiseRoleToBusinessRole()`, generated from the backend files. | CI regenerates and fails on any diff; a unit test replays the backend `roles.constants` spec cases against the package. | GAPS-35, GAPS-48, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-01`, `GLOBAL-DOMAIN-CONSTANTS-MF-01` |
| `FND-FR-02` | The UI resolves the caller's role and effective permissions from the business context, never from the URL or a cached guess. Until BE-35 lands, effective permissions = role defaults and the UI treats a 403 as authoritative. | Given a manager with `catalog:update` revoked, when BE-35 is live, then menu edit controls are absent; before BE-35, a 403 renders the forbidden state (§6). | `GLOBAL-BUSINESS-CONTEXT-MF-01`, BE-35 |
| `FND-FR-03` | Franchise roles map exactly per R3–R5; a franchise owner sees every location capability an owner sees. | E2E: franchise owner opens a location and sees Settings, Team, Menu, Coupons, Reviews, Customers and Cash Drawer; a franchise manager sees them read-only. | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-02` |
| `FND-FR-04` | Team controls follow §2.4 before submit, and each listed code also has a handler (§7) for races. | Each row of §2.4 has a component test proving the control state and an API-mock test proving the code handler. | GAPS-39, README "Role-gated UI" |
| `FND-FR-05` | No string literal equal to a role, permission or feature slug appears in `apps/web` outside generated imports. | ESLint rule `no-domain-literals` passes in CI. | GAPS-35 |

---

## 3. Tenancy and business context

### 3.1 Resolution
| Step | Rule |
|---|---|
| URL | Tenant routes are `/{business.type}/{slug}/…`. `[business]` is the type and is display-only. |
| Load | `GET /business/slug/:slug/context` once per slug change → `{business, role, subscription (the business owner's), enabledFeatures, status}` plus, once landed, `effectivePermissions`, `franchiseAccess` (BE-35) and impersonation state (BE-08). |
| Canonical URL | If `params.business !== business.type`, redirect (308) to `/{business.type}/{slug}{rest}{query}`. |
| Timezone | `business.timezone` (promoted column) is authoritative over `settings.timezone`. New businesses default to `Asia/Kolkata` at launch (decision 2026-10-06 India-only launch). |
| Vocabulary | Labels come from `packages/domain` (`getFeatureLabel(slug, type)`, `RESOURCE_LABELS`), never from the URL type. |

### 3.2 Context outcomes (one screen each)
| Outcome | Detected by | Screen |
|---|---|---|
| OK | 200 | Tenant shell |
| Suspended | 403 `BUSINESS_SUSPENDED` (HTTP or socket ack) | "Business suspended" with the server message, support contact (`PUBLIC_SUPPORT_EMAIL`), and for owners the routes the backend still allows (`@AllowInactiveBusiness`: features read, billing, team remove, API-key list/revoke). No other tenant pages. |
| Deleted | 403 `BUSINESS_DELETED` | "Business deleted"; link to `/dashboard`. Removed from the switcher. |
| No access | 403 without code, 404, `BUSINESS_NOT_FOUND` | "You don't have access to this business"; link to `/dashboard`. |
| Retryable | network error, timeout, 5xx | Retry screen that keeps the URL; never `/login`, never `?error=business-unavailable`. |
| Super admin, not impersonating | 403 for a platform admin | "Admins open businesses through impersonation" with a link to `/admin/businesses`. |

### 3.3 Switching
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-06` | Business resolution and canonical redirect per §3.1. | `/cafe/<restaurant-slug>/orders?x=1` redirects to `/restaurant/<slug>/orders?x=1`; so does `/salon/<restaurant-slug>/orders?x=1` (hidden types still redirect, never 404). | GAPS-10, `GLOBAL-APP-SHELL-MF-04`, `GLOBAL-BUSINESS-CONTEXT-MF-02` |
| `FND-FR-07` | Each context outcome in §3.2 renders its own screen. | Mocked 403 `BUSINESS_SUSPENDED`, 403 `BUSINESS_DELETED`, 403 codeless, 404 and a network error each render a distinct screen; none redirects to `/login`. | GAPS-10, `GLOBAL-APP-SHELL-MF-05`, `GLOBAL-BUSINESS-CONTEXT-MF-03`, `SETTINGS-MF-04` |
| `FND-FR-08` | The switcher lists `GET /business`, grouped by franchise (from `GET /franchise`), with the caller's role per business once BE-34 lands, and hides deleted businesses. | Two businesses in one franchise render under its name; an independent one renders separately. | `GLOBAL-BUSINESS-CONTEXT-MF-04`, BE-34 |
| `FND-FR-09` | Switching business releases every business-scoped resource: socket rooms (§9), business-keyed queries (§6), in-memory stores (assistant, POS cart memory). The offline queue (§10) is untouched because it is keyed by business. | After switching A → B, no request or socket room for A is active and no A data renders on B. | `GLOBAL-BUSINESS-CONTEXT-MF-05`, GAPS-51 |
| `FND-FR-10` | When a mutation or `subscription:plan_changed` changes features, plan, status or role, the context reloads and the capability map re-evaluates without a full page reload. | After enabling `loyalty` in Settings → Features, the Loyalty nav item and route appear without reload. | GAPS-16 |
| `FND-FR-11` | The franchise console resolves its own context (`GET /franchise/slug/:slug`). A suspended franchise shows a status screen with reactivation for the founding owner (needs BE-33, `FRANCHISE_INACTIVE`); the franchise list is status-aware. | A suspended franchise is listed as suspended with no dead links; the founding owner can reactivate once BE-33 is live. | GAPS-12, BE-33 |

---

## 4. Capability map

One map, in `packages/domain`, used by routing, both navs (sidebar and bottom nav) and every action. It replaces every role literal, `canModify`, `ROUTE_FEATURE_MAP`, `sidebar-data.ts` role lists and plan checks.

### 4.1 Shape
| Part | Content | Source (generated) |
|---|---|---|
| Capability | `id` (e.g. `settings.tax.edit`), `roles` (exact list), optional `permission`, optional `feature` slug(s), optional `planFeature` (`api`, `kitchenDisplay`, …), `write` (true = blocked in grace), `allowInactiveBusiness`, `backed` (false = no working backend flow) | Controller `@BusinessRoles` / `validateBusinessAccess` lists (via `docs/api-audit/routes.json` or a generated route manifest), `@RequireBusinessFeature`, `@RequireFeature`, `@AllowInactiveBusiness` |
| Features | slug, labels per type, `minimumTier`, `dependsOn`, routes | `feature-registry.ts` `FEATURE_REGISTRY` |
| Vertical availability | `coreFeatures`, `availableFeatures`, `defaultExtras`, `freeExtraSlots` per type | `BUSINESS_TYPE_CONFIGS` |
| Tiers | FREE < PRO < ENTERPRISE; plan slug → tier (`free`, `pro`, `enterprise`; **unknown slug = FREE**) | `business.service.ts` tier map |
| Route table | route pattern → capability id | maintained in `packages/domain`, tested against `apps/web` routes |

### 4.2 Evaluation
`can(ctx, capabilityId) → { allowed: true } | { allowed: false, reason }` where `ctx = {role, effectivePermissions, enabledFeatures, tier, graceActive, businessStatus, businessType}` and `reason ∈ role | permission | feature_disabled | feature_unavailable_for_type | plan | grace_readonly | business_blocked | unbacked | deferred`.

| Rule | Behaviour |
|---|---|
| Empty `enabledFeatures` | Means **none enabled** everywhere (route, nav, actions). |
| Tier | Resolved from the **business owner's** subscription in the context, never the caller's (BE-15 aligns the backend). |
| Grace | `graceActive` → every `write: true` capability on a feature-gated surface is `grace_readonly`; reads allowed. |
| Business blocked | Suspended/deleted → only `allowInactiveBusiness` capabilities. |
| Unbacked | `backed: false` (GAPS-40 list: campaign scheduled send, AI create-order tool, push toggle, unenforced admin switches, account language/timezone/date-format until BE-36) → hidden; never fake success. |
| Codeless 403 | Treated as reason `role` (GAPS-20). |
| Deferred at launch | A capability whose feature is in the launch config's `deferredFeatures` (`FND-FR-114`) → reason `deferred`, evaluated **before** `enabledFeatures`, so it applies even to a business that has the feature enabled. Consumers treat `deferred` exactly like `unbacked` (§4.3): hidden, routes 404. |

### 4.3 How consumers use it
| Consumer | `reason = role/permission` | `feature_disabled` | `plan` | `grace_readonly` | `unbacked` |
|---|---|---|---|---|---|
| Route guard | Forbidden state in place (no redirect) | Feature-disabled state: label, and for those who can toggle features a link to Settings → Features; others "ask an owner" | Upgrade state naming the required tier; owners link to billing | Route renders; writes disabled | 404 |
| Sidebar and bottom nav (built from one list) | Hidden | Hidden | Owners: shown with lock, opens upgrade; others hidden | Shown | Hidden |
| Action (button, menu item, form) | Hidden, or disabled with reason where its absence would confuse | Hidden | Disabled with upgrade link | Disabled with "read-only until <date>" + billing link | Hidden |

### 4.4 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-12` | The capability map in §4.1 is generated from Nest-exported route metadata at build time (Q64, monorepo plan), and CI diffs it against the backend on every build. | Changing a backend `@BusinessRoles` list without regenerating fails CI. | GAPS-35, `GLOBAL-README-SA-01`, `GLOBAL-PERMISSIONS-AND-FEATURES-SA-01`, Q64 |
| `FND-FR-13` | Every tenant route declares exactly one capability; the route guard evaluates it per §4.3. | A test enumerates `apps/web` tenant routes and fails on any route without a capability. `/delivery`, `/settings/loyalty`, `/coupons`, `/reviews`, `/settings/kitchen-stations`, `/settings/assistant-usage` are gated. | GAPS-36, `GLOBAL-APP-SHELL-MF-03`, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-07`, `-MF-08` |
| `FND-FR-14` | Sidebar and bottom nav are built from one nav list filtered by `can()`; they can't disagree. | Snapshot test: for each role × tier × feature fixture, the visible item sets of both navs are equal (bottom nav may hide items for space but never shows one the sidebar hides). | `GLOBAL-APP-SHELL-MF-10`, GAPS-35 |
| `FND-FR-15` | Every mutating control calls `can()`; none gates on role strings. | Lint (`FND-FR-05`) plus a per-PRD release check that every write action names its capability. | GAPS-35, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-05` |
| `FND-FR-16` | Grace read-only applies on every feature-gated page: writes disabled with the grace end date and a billing link; a `FEATURE_GRACE_READONLY` race shows the same state. | With `graceActive`, the Loyalty save, kitchen-station add and assistant send are disabled with the banner. | GAPS-37, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-06` |
| `FND-FR-17` | Plan gating uses the business owner's tier; `PLAN_FEATURE_REQUIRED` renders the upgrade state naming `minimumTier`. | A manager on a PRO business can open kitchen stations (with BE-15); on FREE they see "Requires PRO". | GAPS-38, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-04`, BE-15 |
| `FND-FR-18` | The feature catalogue (labels, tiers, `ai-assistant` included) comes only from `packages/domain`, including marketing and billing copy. | `MODULE_CATALOGUE` doesn't exist in `apps/web`; pricing lists `ai-assistant` as PRO. | GAPS-38, GAPS-48 |
| `FND-FR-19` | `?feature_disabled=` and every feature state show the feature's label for the business type, not its slug. | A cafe sees "Bookings is not enabled", not `reservations`; a restaurant sees "Reservations is not enabled". | `GLOBAL-APP-SHELL-SA-02` |
| `FND-FR-116` | **Plan state in the shell (owners).** For a caller who holds the billing capability for the business (its owners), the top bar shows a plan badge with the business owner's plan name (`GET /subscription/business/:businessId`; unknown slug = FREE, §4.1), and the sidebar footer shows a plan card only when the plan needs attention: `past_due` ("Payment failed" with the customer-portal link), `cancelAtPeriodEnd` ("Cancels on <`currentPeriodEnd`>" in the business timezone) or feature grace (`graceActive` from `GET /business/:businessId/features`, "Read-only from <`graceExpiresAt`>"). Every state links to `/dashboard/billing`. Callers without the billing capability see neither badge nor card, and the subscription read isn't made for them. No trial or "Renew" copy (trials don't exist). The shell banners for the same states stay as PRD 18 `BIL-FR-15`; badge, card and banners read the same data and update together on `subscription:plan_changed` (`FND-FR-10`). | <ul><li>Owner on an active PRO business: badge "Pro", no plan card.</li><li>`past_due` fixture: card with a working portal link.</li><li>`cancelAtPeriodEnd` with `currentPeriodEnd` 2026-11-01: card reads "Cancels on 1 Nov 2026".</li><li>`graceActive` fixture: card shows the grace end date.</li><li>A manager on the same business sees no badge and no card, and the network log has no `/subscription/business/` request.</li><li>A `subscription:plan_changed` event updates the badge without a reload.</li></ul> | `GLOBAL-APP-SHELL-SA-03`, design-refs R01, R14; PRD 18 `BIL-FR-15` |
| `FND-FR-117` | **Nav counts from the server only.** Nav items that need attention show a count badge in the sidebar and the More sheet (`FND-FR-119`): Orders (orders pending approval), Delivery (active deliveries) and Waitlist (parties waiting). Counts come only from the nav-counts endpoint (BE-DR-07), which is capability-filtered: a count is requested and shown only for an item the caller's nav shows. A count of 0 shows no badge. Counts refresh on the matching order, delivery and waitlist realtime events (§9) and on navigation. The browser never derives a count by fetching or counting a list (`…/delivery/active`, `…/waitlist/active`, paged orders). Until BE-DR-07 ships, no count badges render. | <ul><li>Fixture `{pendingApproval: 3, activeDeliveries: 2, waitlist: 0}`: Orders shows 3 and Delivery shows 2 in both the sidebar and the More sheet; Waitlist has no badge.</li><li>A caller whose nav hides Delivery gets no Delivery count.</li><li>With the endpoint returning 404, no badge renders.</li><li>In every case the network log has no list request made to compute a count.</li><li>A new order awaiting approval raises the Orders count without a reload.</li></ul> | `GLOBAL-APP-SHELL-SA-04`, design-refs R06, R12, BE-DR-07 |
| `FND-FR-118` | **Bottom nav on small screens.** Below the `md` breakpoint (768 px) the sidebar is replaced by a bottom nav of **at most 4 slots, the last always "More"** (`FND-FR-119`). The other slots are the first three items the caller may see (`can()`, `FND-FR-14`) from an ordered per-role preference list kept with the nav list in `packages/domain` (e.g. STAFF: POS, Orders, Tables, …; MANAGER: Dashboard, Orders, POS, …). An item the capability map hides is skipped and the next allowed item takes its slot, so a slot is never something the sidebar hides. There is no Search slot (search stays in the top bar). The active slot is marked with `aria-current="page"` and a filled style; each slot has a visible label and a 44 px minimum touch target. The customer storefront isn't affected (PRD 06 may use a cart bar). | <ul><li>At a 375 px viewport, STAFF on a restaurant with `tables` enabled sees exactly POS, Orders, Tables, More.</li><li>With `tables` disabled, Tables isn't a slot and the next allowed item in the STAFF list takes its place.</li><li>MANAGER sees Dashboard, Orders, POS, More.</li><li>No role × tier × feature fixture renders more than 4 slots or a last slot other than More, and every slot is in that fixture's sidebar set (extends the `FND-FR-14` snapshot).</li><li>At 1024 px no bottom nav renders.</li></ul> | design-refs R05, R06; `GLOBAL-APP-SHELL-MF-10` |
| `FND-FR-119` | **"More" sheet.** "More" opens a full-height `Sheet` that holds: the user's identity (name, email and role in this business from the context `userRole`), the business switcher (`FND-FR-08`), and the **full** nav built from the same capability-filtered list as the sidebar, grouped and ordered as the sidebar groups are, including the items already in the bottom slots, with counts per `FND-FR-117`. Plan-locked items follow §4.3 (lock for owners, hidden for others). The sheet traps focus, has a labelled close button, and closes on Escape, on the browser back gesture and when an item is chosen; focus returns to "More". Switching business from the sheet closes it and follows `FND-FR-09`. | <ul><li>For each role × tier × feature fixture, the sheet's item set and group order equal the sidebar's (same snapshot as `FND-FR-14`).</li><li>The sheet shows the caller's name, email and role, and the switcher.</li><li>Escape closes it and focus is back on More.</li><li>Choosing Orders navigates and closes the sheet.</li><li>Switching business from the sheet lands on the new business with no request or socket room for the old one.</li><li>axe passes with the sheet open.</li></ul> | design-refs R05, R06; `GLOBAL-APP-SHELL-MF-10` |
| `FND-FR-114` | **Hiding deferred features (restaurant-only launch).** The launch config (`FND-FR-113`) lists `deferredFeatures: ['appointments', 'services', 'memberships', 'classes']`. Every capability tied to one of them (diary, resources, commissions, appointment checkout, service booking fields, per-service commission, the `services` catalog gate) evaluates to reason `deferred` (§4.2), regardless of `enabledFeatures`, role or plan. They never appear in either nav, in the Settings → Features list, in the onboarding features step, in pricing or billing feature lists, or as actions; their routes (`/appointments`, `/appointments/resources`, `/team/commissions`, `/services/*`) render 404; and no launch surface requests their endpoints. Removing a slug from `deferredFeatures` restores the feature with no other code change. | Given a test fixture business of type `restaurant` whose `enabledFeatures` includes `appointments`, when any tenant page renders, then no Appointments, Resources or Commissions nav item exists, `/appointments` returns 404, and the network log has no `/appointments`, `/resources` or `/commissions` request. Given a fixture with `deferredFeatures: []`, the same business shows Appointments. A unit test asserts every capability whose feature is deferred returns `deferred`. | decision 2026-10-06 restaurant-only launch, FIX-LOG 2026-10-06; PRD 08, 11, 12 |

---

## 5. Routing and access

### 5.1 Route classes
Every route in `apps/web` declares `access`:

| Access | Session consulted | No session → | Routes |
|---|---|---|---|
| `public` | **none** (no staff or customer session call during SSR or on mount) | renders | `/`, `/pricing`, `/about`, `/contact`, `/blog/**`, `/privacy`, `/terms`, `/integrations`, `/display/[slug]`, `/delivery/track/[token]`, `/waitlist/track/[token]`, `/order/[slug]/[tableNumber]/**`, `/order/track/[trackingToken]`, `/maintenance` |
| `customer` | customer session only (`/api/customer-auth`) | storefront sign-in in place or guest state (PRD 06) | `/order-online/[slug]/**` |
| `auth` | staff session (to bounce signed-in users) | renders | `/login`, `/register`, `/verify-email`, `/forgot-password` |
| `staff` | staff session | `/login?returnTo=<safe path+query>` | `/dashboard/**`, `/business/setup`, `/franchise/**`, `/[business]/[slug]/**` |
| `admin` | staff session + platform `super_admin` | login; non-admin → `/dashboard` | `/admin/**` |

### 5.2 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-20` | Route access per §5.1; the `public` and `customer` classes never call the staff session. | E2E with no cookies: every `public` and `customer` route returns 200 and the network log has no `/api/auth/get-session`. | GAPS-09, `GLOBAL-APP-SHELL-MF-01`, `GLOBAL-README-MF-01` |
| `FND-FR-21` | Two API clients in `packages/client-core`: `staffClient` (401 → `/login?returnTo=&reason=session-expired`) and `customerClient` (401 → customer sign-in or guest state, never `/login`). Each route class uses only its client. | An expired customer session at checkout stays on `/order-online/:slug` and reopens customer sign-in. | GAPS-01, `GLOBAL-AUTH-AND-SESSION-MF-01`, `GLOBAL-API-CLIENT-MF-01`, `GLOBAL-APP-SHELL-MF-02` |
| `FND-FR-22` | One `safeReturnTo(value)`: accept only a same-origin path that starts with exactly one `/`, contains no `\`, no scheme, no `//` after decoding, and isn't an `auth` route; otherwise `/dashboard`. Used by every guard, login, register, Google `callbackURL` (`window.location.origin + path`) and email verification. Guards pass path **and** query. | `//evil.com`, `/\evil.com`, `https://evil.com`, `%2F%2Fevil.com` and `/login` all resolve to `/dashboard`; `/franchise/x?tab=team` round-trips. | GAPS-02, `GLOBAL-AUTH-AND-SESSION-MF-02`, `GLOBAL-APP-SHELL-MF-07`, `LOGIN-MF-02`, `LOGIN-MF-06` |
| `FND-FR-23` | Post-sign-in routing is one function used after password, TOTP, backup code, Google and email OTP: `super_admin` → `returnTo` if it is under `/admin`, else `/admin`; everyone else → `returnTo` or `/dashboard`. | A super admin signing in with TOTP lands on `/admin`. | `LOGIN-MF-03` |
| `FND-FR-24` | Sign-in handles Better Auth `twoFactorRedirect: true` by showing the second-factor step (detail in PRD 01). | E2E: enable 2FA, sign out, sign in with TOTP, land on `returnTo`. | GAPS-03, `GLOBAL-AUTH-AND-SESSION-MF-03`, `GLOBAL-README-MF-03` |
| `FND-FR-25` | A session check that fails with network/5xx shows a retry screen, not `/login`. `/login` explains `reason=session-expired` and the banned state. | Kill the API: a protected route shows "Can't reach the server — Retry". | GAPS-07, `GLOBAL-APP-SHELL-MF-09`, `GLOBAL-AUTH-AND-SESSION-MF-07`, `-SA-02` |
| `FND-FR-26` | Maintenance: the server probes `${PUBLIC_API_BASE}/ping` (503 = maintenance; any other response = up) with a short per-process cache; non-admins go to `/maintenance?returnTo=`; the page re-probes with backoff (5 s → 60 s) and returns to the safe `returnTo`. Signed-in non-admins may stay on `auth` routes during maintenance (to switch account); `super_admin` and `/admin/**` are exempt. A 503 `{maintenance: true}` from any API call routes to `/maintenance`. | With the API in maintenance, `/restaurant/x/orders` → `/maintenance`; when it recovers the page returns to `/restaurant/x/orders`. | GAPS-11, `GLOBAL-APP-SHELL-MF-06`, `-MF-08`, `MAINTENANCE-MF-01` |
| `FND-FR-27` | Impersonation state comes from the server (session `impersonatedBy` or a context field, BE-08). Every `staff` and `admin` shell shows a persistent, non-dismissible banner with the impersonated user and a Stop action. Start and stop both run the identity-switch purge (§11) and then hard-navigate (start → `/dashboard`, stop → `POST /admin/impersonate/stop` → `/admin/users`). | E2E: impersonate, banner visible on dashboard, tenant, franchise and admin shells; Stop returns to the admin with no cached data from the impersonated user. | GAPS-05, `GLOBAL-AUTH-AND-SESSION-MF-04`, `-MF-08`, `GLOBAL-BUSINESS-CONTEXT-SA-01`, BE-08 |
| `FND-FR-28` | Each route group has an error page: staff shows status, message and Retry/Dashboard; customer and public show a friendly message with the status class and Retry (no stack, no raw message for 5xx). | Thrown 404 and 500 in each group render the group's page. | `current/global/app-shell.md` §2 |
| `FND-FR-29` | One keyboard-shortcut registry (single Cmd/Ctrl+K listener; shortcuts ignored while typing; per-page registration with cleanup). Search errors show an error state, not "no results"; search requests are uncached. | Two mounted search entry points register one listener; a 500 from search shows "Search failed — Retry". | `GLOBAL-APP-SHELL-MF-11`, `GLOBAL-APP-SHELL-SA-01` |

---

## 6. Data fetching and freshness

### 6.1 Section states
Every independently loaded section (a card, table, form or page region) renders **exactly one** of:

| State | When | Rendering |
|---|---|---|
| `loading` | first load in flight | structure-mirroring skeleton (§13) |
| `error` | network, timeout, 5xx, unexpected 4xx | message + Retry; previous data kept if any (stale badge) |
| `forbidden` | 403 role/permission/codeless | "You need <role> to see this" |
| `feature-disabled` | `FEATURE_DISABLED` or capability `feature_disabled` | §4.3 feature state |
| `plan-required` | `PLAN_FEATURE_REQUIRED` or capability `plan` | §4.3 upgrade state |
| `read-only` | grace, read-only role on a form | data shown, writes disabled with reason |
| `empty` | 2xx with no rows | empty state with the primary action if `can()` |
| `data` | 2xx with rows | content |

`plan-required` is a sub-case of the template's "feature-disabled"; both must exist.

### 6.2 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-30` | **No shared GET cache.** `client-core` queries are uncached by default; caching is opt-in per query with an explicit key and TTL. Pollers, realtime refetches and post-write reads always hit the network and send `Cache-Control: no-cache`. | A poll's result changes within one interval after a server change; there is no module-level URL→response map. | GAPS-15, `GLOBAL-API-CLIENT-MF-03`, `GLOBAL-REALTIME-MF-04`, `GLOBAL-README-MF-04`, FE §4 |
| `FND-FR-31` | Server HTTP cache entries (`@HttpCacheTTL`) are busted on writes (BE-46). Until then, any screen that polls or reads after a write against a TTL-cached route is listed in its PRD as a known dependency. | BE-46 tracked; release check lists affected routes. | GAPS-15, BE-46 |
| `FND-FR-32` | Real invalidation: every load declares its keys (`depends('biz:<id>:<resource>')` / query keys); every mutation names the keys it refreshes, including layout data (business context, account layout). No key is invalidated that nothing depends on. | A test fails when `invalidate()` is called with a key no load declares; saving General settings refreshes the shell's business name. | GAPS-16, `GLOBAL-API-CLIENT-MF-04` |
| `FND-FR-33` | View state is derived from load data (`$derived`), never snapshotted. Forms seed from reactive data and re-seed on reload when not dirty; when dirty and the source changes, show "updated elsewhere — reload / keep editing". | Lint bans `$state(data.`; a reports page re-renders after a date change; a re-seeded form keeps unsaved edits only after the user chooses. | GAPS-16, `SETTINGS-MF-06`, set X8 |
| `FND-FR-34` | Settled per-call loads: each section's request is independent (`allSettled` semantics). One failing call never blanks the page or other sections. | A 403 on one of three calls leaves the other two rendered and the failed section in `forbidden`. | GAPS-13, `GLOBAL-API-CLIENT-MF-05`, `GLOBAL-ERRORS-MF-03` |
| `FND-FR-35` | A `Section` boundary (packages/ui) renders §6.1 from a `SectionState<T>`; `.catch(() => empty)` is banned. | Lint bans catch-to-empty in loads; every section in every PRD maps to `Section`. | GAPS-13 |
| `FND-FR-36` | A form whose load failed (or is forbidden) can't be submitted. | Force the settings GET to 500: Save is disabled and the form shows the error state with Retry. | GAPS-14 |
| `FND-FR-37` | Requests have a default timeout (15 s, overridable) with `AbortSignal`; navigation aborts in-flight loads; automatic retry (exponential, max 3) only for GETs and writes carrying an idempotency key; `Content-Type: application/json` only with a JSON body; `FormData` uploads supported. | Unit tests per rule; an un-keyed POST is never retried automatically. | GAPS-18, `GLOBAL-API-CLIENT-MF-06`, `-MF-07` |
| `FND-FR-38` | Search, filters, pagination and aggregates are server-side; the UI never sums, averages or searches over a loaded page. | A match on page 2 is found by search; totals equal the server aggregate. | GAPS-17, BE-47 |
| `FND-FR-39` | Where a mutation response returns the resource, the UI uses it instead of re-reading. | Notification preferences show the PATCH response immediately. | `DASHBOARD-NOTIFICATIONS-MF-03` |

---

## 7. Errors

### 7.1 Model
`packages/contract` exports `ApiError { status: number; code?: ErrorCode; message: string; details?: unknown; retryAfterSeconds?: number }`, built from `err.data` (the parsed body: `code`, `message` string or `string[]` joined with "; ") and the `Retry-After` header. `ErrorCode` is a generated enum of every backend `code: '…'` literal.

**Precedence:** (1) a registered handler for `code`; (2) the server `message` for any 4xx that has one (validation detail on 400, conflicts on 409, etc.); (3) a status sentence (network, timeout, 5xx only). `userFriendlyError`-style replacement of server messages is banned.

### 7.2 Required codes and behaviour
| Code | Behaviour |
|---|---|
| **Business** | |
| `BUSINESS_SUSPENDED` | Business-blocked screen (§3.2); on a socket ack, the same screen |
| `BUSINESS_DELETED` | Deleted screen; drop from switcher |
| `BUSINESS_NOT_FOUND` | No-access screen |
| **Team** | |
| `TEAM_SELF_EDIT` | Inline on the row: "You can't change your own role or access" |
| `TEAM_TARGET_SENIOR` | Inline: "Only someone more senior can change this member" |
| `TEAM_OWNER_REQUIRED` | Inline: "Only an owner can change managers or owners" |
| `TEAM_ROLE_ESCALATION` | Inline on the role picker; reset the picker |
| `TEAM_PERMISSION_ESCALATION` | Inline on the permission editor; re-sync to the caller's grantable set |
| `TEAM_FRANCHISE_OUTRANKS` | Inline: "This person is a franchise owner; manage them in the franchise" + link |
| **Ownership / franchise** | |
| `LAST_OWNER`, `LAST_FRANCHISE_OWNER` | Inline: "Add or promote another owner first"; action stays disabled |
| `FOUNDING_OWNER_REQUIRED` | Inline: "Only the founding owner can do this" |
| `FOUNDING_OWNER_PROTECTED` | Inline: "The founding owner can't be removed or demoted" |
| `FRANCHISE_INACTIVE` | Franchise status screen; founding owner sees reactivation (BE-33) |
| **Access** | |
| `API_KEY_ROLE_REQUIRED` | Role-required state on the API-keys page (same as a codeless 403 there) |
| `PLAN_FEATURE_REQUIRED` | Upgrade state naming the tier/feature from `details.feature`; owners link to billing |
| `FEATURE_DISABLED` | Feature-disabled state (§4.3) |
| `FEATURE_GRACE_READONLY` | Read-only state with grace end date and billing link; re-evaluate capability map |
| `RATE_LIMITED`, HTTP 429 | "Too many attempts — try again in N s"; disable resubmit until `Retry-After` elapses (default 30 s if absent) |
| `OTP_RATE_LIMITED` | Same as `RATE_LIMITED` on the OTP resend control |
| **Orders and payments** | |
| `PAID_ORDER_EDIT_REQUIRES_MANAGER` | Inline on the order: "A manager must edit a paid order"; offer manager hand-off where the order PRD defines it |
| `DISCOUNT_REQUIRES_MANAGER` | Inline on the discount control: "Discount needs a manager" |
| `ORDER_HAS_PAYMENTS` | Inline: "This order has payments; refund or void them first" |
| `REFUND_REQUIRED` | Inline: "Refund the excess first" with the refund action |
| `REFUND_IN_PROGRESS` | Inline: "A refund is already running"; no retry; poll the order uncached |
| `GATEWAY_REFUND_PENDING` | "Refund submitted, awaiting the gateway"; show as pending, never re-submit |
| `GATEWAY_REFUND_FAILED` | "The gateway refused the refund" with the server message; offer manual refund path per payments PRD |
| `PAYMENT_NOT_APPLIED` | Payment-blocked state with the server message; never mark paid |
| `PAYMENTS_UNAVAILABLE` | Payment-blocked state; staff surfaces link to Settings → Payment credentials |
| `GATEWAY_METHOD_NOT_MANUAL` | "This method must be paid through the gateway"; hide manual record for it |
| `GATEWAY_NOT_CONFIGURED` | Hide/disable the gateway method; staff link to credentials |
| **Customer** | |
| `PHONE_VERIFICATION_REQUIRED` | Not expected at launch: `requirePhoneVerification` is out of launch scope (decision 2026-10-06 SMS deferred). If received, show the server message with guest/Google sign-in options; never render a phone OTP step (read from `err.data.code`) |
| `INVALID_ORIGIN` | "This store can't be reached from this address"; log; no retry |
| **Socket acks** | |
| `UNAUTHENTICATED` | Treat as session expired for the staff socket (re-auth flow); for display, ignore (anonymous) |
| `FORBIDDEN` | Release the room; section `forbidden`; polling fallback stops |
| `NOT_FOUND` (display) | Display "board not found" |
| **Codeless** | |
| 401 | Per-client policy (§5) |
| 403 without code | Forbidden state, reason `role` (GAPS-20) |
| 404 | Not-found state for the resource |
| 409 without code | Server message inline; refetch the resource |
| 503 `{maintenance:true}` | `/maintenance` (§5) |
| 5xx, network, timeout | Error state with Retry; never "logged out", never "no data" |

Area PRDs own code families that only they emit (assistant `NO_PROVIDER`, `QUOTA_EXCEEDED`, `NOTHING_TO_RESUME`…; customer-auth); they plug into the same handler map.

### 7.3 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-40` | `ApiError` and the generated `ErrorCode` enum per §7.1. | Contract test: every `code:` literal in `apps/api/src` exists in the enum. | GAPS-19, `GLOBAL-API-CLIENT-SA-03`, `GLOBAL-ERRORS-MF-01` |
| `FND-FR-41` | A per-code handler map in `client-core` implements §7.2; precedence per §7.1. | Test: every code in README "Rebuild requirements", errors.md §2 and §7.2 has a handler; a 400 with `message` shows that message verbatim. | GAPS-19, `GLOBAL-ERRORS-MF-01`, `-SA-02`, `GLOBAL-README-MF-05` |
| `FND-FR-42` | Retry timing for 429/`RATE_LIMITED`/`OTP_RATE_LIMITED` per §7.2. | Mock 429 with `Retry-After: 12`: the control is disabled for 12 s with a countdown. | GAPS-21, `GLOBAL-ERRORS-MF-04`, `LOGIN-MF-07` |
| `FND-FR-43` | Validation 400s map `details` field paths onto form fields; anything unmapped shows above the form. | A 400 for `name` marks the name field. | GAPS-41 |
| `FND-FR-44` | Dialogs are two-way bound and reset on failure; a failed action keeps the dialog open with the error; every destructive action confirms; copy matches backend semantics (soft delete, grace, restore). | A failed delete leaves the dialog open with the message; reopening shows a clean state. | GAPS-22 |
| `FND-FR-45` | Server dismissal is the source of truth for announcements; critical subscription banners (past-due) return per billing event. | Dismiss past-due, a new billing event re-shows it. | `GLOBAL-ERRORS-MF-05`, `GLOBAL-CLIENT-STORAGE-MF-03` |

---

## 8. Money paths and idempotency

### 8.1 Idempotency attempts
An **attempt** is one user intent to create money state. `client-core` owns an attempt store.

| Rule | Detail |
|---|---|
| Key | UUIDv4 minted when the user commits (presses Place / Charge / Pay / Approve), not per HTTP call |
| Reuse | Every retry of the same attempt (timeout, network error, 5xx, tab reload, offline replay) sends the same key |
| Rotate | Only when the payload changes (cart edited, amount changed) **and** the previous attempt is known not to have succeeded, or the attempt reaches a terminal state |
| Persist | In memory; plus IndexedDB for offline orders (§10) and pending online/QR checkouts (recoverable in any tab, keyed by server order id once known) |
| Transport | The field/header each endpoint's contract defines (`idempotencyKey` on `CreatePaymentDto`, `CreateSplitPaymentDto`; BE-01 adds it to order create, online checkout and QR place; BE-22 for approval resume) |

| Money write | Endpoint | Key status |
|---|---|---|
| POS order create | `POST /business/:businessId/orders` | needs BE-01 |
| Online checkout | `POST /order-online/:slug/checkout` | needs BE-01 |
| QR place | `POST /public/order/:slug/place` | needs BE-01 |
| Payment record | `POST …/payments` | exists (one key per attempt, not per call) |
| Split payment | `POST …/payments/split` | exists (`CreateSplitPaymentDto.idempotencyKey`; confirm contract match, BE-01) |
| Offline replay | as POS order create | needs BE-01 |
| AI approval resume | assistant approve/resume | needs BE-22 |

### 8.2 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-46` | Attempt store and key rules per §8.1 for every write in the table. | For each write: force a timeout after the server commits, retry → exactly one row server-side; the two requests carry the same key. | GAPS-23, `GLOBAL-API-CLIENT-SA-01`, `GLOBAL-OFFLINE-MF-01`, `-SA-01`, BE-01, BE-22 |
| `FND-FR-47` | **Server totals only.** Every displayed total, tax, service charge, discount and delivery fee comes from a server quote (staff `POST /business/:businessId/orders/quote`; public online/QR quote BE-02) or from the created order. `TaxCalculator`, `calculateOrderTotal` and any client tax maths don't exist. | Grep finds no tax maths in `apps/web`/packages; a cart total equals the quote response. | GAPS-24, `GLOBAL-FORMATTING-MF-03`, `GLOBAL-API-CLIENT-SA-02`, FIX-LOG Decision 2026-10-06 (quote), BE-02, BE-51 |
| `FND-FR-48` | Quotes are debounced (≥ 300 ms after the last cart change) and respect the throttle (20/s, 150/10s). Placement is blocked while the quote is loading, failed or stale (cart changed since it was issued); a failed quote shows "Total unavailable" — never the subtotal. Charge the created order's `balanceDue`. | Mock a quote 500: Place is disabled and no subtotal is shown as total. | GAPS-24, order-item contract "Money" |
| `FND-FR-49` | Cart lines hold only order-item-contract fields (`menuItemId`, `basePrice`, option objects `{id,name,price}` copied from the menu, `removals`, `preparation`, `specialInstructions`, qty). No generated or name-only option ids. | Contract test: cart → request payload matches the contract fixture; `randomUUID` isn't used for option ids. | GAPS-25, order-item contract, BE-03, BE-04 |
| `FND-FR-50` | Saved, restored, reordered and queued carts are re-resolved against the current menu before use; changed lines (price, removed option, unavailable item) are surfaced for confirmation; server 400 messages (e.g. `Unknown size modifier "Large" for "Burger"`) are shown verbatim. | Edit an option price, restore a saved cart: the changed line is flagged and nothing is sent until confirmed. | GAPS-25, `GLOBAL-CLIENT-STORAGE-SA-01` |
| `FND-FR-51` | Gateway state machine in `client-core`: `creating → awaiting_customer → confirming → settled | delayed | failed`. The gateway response is persisted before verify; verify retries with backoff (1, 2, 4, 8, 16 s, then `delayed`); once the gateway reported success or returned a payment id, **Pay is never offered again for that attempt** ("Payment received — confirming"); `delayed` polls the order uncached and its Close never cancels the order; Escape/close are disabled during `confirming`. | E2E with a mocked gateway: verify fails 3× then succeeds → one settled payment; closing during `delayed` leaves the order intact; Pay isn't rendered after capture. | GAPS-26, README "Gateway payment results", FIX-LOG C2 |
| `FND-FR-52` | One "payments readiness" summary from `GET …/payment-credentials` (per provider: configured, enabled, mode, webhook secret present, verified) is reused wherever online payment, prepayment or card/digital tenders are configured or offered. | The same component renders on online ordering, gateways & UPI, payment methods and credentials settings (PRD 16). | GAPS-26, set X4, ORD-15 |
| `FND-FR-53` | Self-reported payments: QR "I've paid" posts `POST /public/order/track/:token/payment`; trackers show "Awaiting confirmation"; staff confirm/reject send `expectedUpdatedAt`; Add Payment is hidden while a report is open. STAFF may confirm (FIX-LOG Decision 2026-10-05). | E2E: self-report → staff confirm → order paid once. | GAPS-27, FIX-LOG C3 |
| `FND-FR-54` | Payment and refund request builders are typed from `packages/contract` and round-trip tested (card ref, UTR, tip, refund reason and method); loyalty redemption is bound to the order (applied at create, reversed on abandon). | Round-trip test per builder. | GAPS-28 |
| `FND-FR-55` | Balance and refund display follows the decision: `balanceDue = max(0, total − gross settled)`; refunds never reopen a balance; statuses `partial`, `partially_refunded`, `refunded`, `refundRequired`, cancelled-prepaid are modelled; revenue shows gross, refunds and net from server aggregates. | Fixture orders in each state render the right label and balance. | GAPS-29, FIX-LOG Decision 2026-10-05 (refunds), BE-26 |
| `FND-FR-56` | Money values are decimal-safe end to end: parsed from strings, scaled by the currency's minor digits, never summed as floats on the client (sums come from the server); NaN never sent. | Unit tests: `0.1 + 0.2` style inputs; JPY has 0 decimals. | GAPS-41, GAPS-45 |

---

## 9. Realtime

### 9.1 Contract (backend, unchanged)
| Namespace | Client → server | Server → client |
|---|---|---|
| `/orders` | `join:business id` / `leave:business id` (staff session + active membership; acks `joined` or `error {code}` with `UNAUTHENTICATED`, `FORBIDDEN`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`); `join:display slug` / `leave:display slug` (anonymous; `NOT_FOUND`) | `order:created`, `order:updated`, `item:status`, `order:completed`, `menu:published`, `subscription:plan_changed` (room `business:<id>`); `display:changed {orderId, status}` (room `display:<id>`, no PII) |
| `/waitlist` | `join:business` / `leave:business` (anonymous sockets disconnected with `UNAUTHENTICATED`) | `waitlist:updated` (full queue) |

### 9.2 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-57` | A socket manager in `client-core`: one connection per namespace (API origin, `withCredentials`), lazily opened. Pages call `acquire(room, handlers)` and get `release()`; rooms are ref-counted; pages never disconnect the socket. The manager disconnects only on logout/identity switch or after the last room is released for 30 s. | Leaving KDS keeps the layout's `subscription:plan_changed` listener alive. | GAPS-33, `GLOBAL-REALTIME-MF-01`, `-MF-06` |
| `FND-FR-58` | The manager tracks desired rooms and (re)joins on every `connect`, with an ack callback; ack codes become subscriber state per §7.2. Joining before connect is queued, not dropped. | Disconnect/reconnect: rooms are rejoined; a `FORBIDDEN` ack shows the forbidden state; `BUSINESS_SUSPENDED` shows the blocked screen. | GAPS-33, `GLOBAL-REALTIME-MF-02`, `-MF-03`, FIX-LOG C1 |
| `FND-FR-59` | Connection state is a rune (`connecting | live | reconnecting | offline | refused`); every "Live" indicator binds to it. | A hardcoded "Live" badge fails review; killing the API flips the indicator within 10 s. | GAPS-34 |
| `FND-FR-60` | Polling fallback: each subscription declares an uncached fallback poll (interval per area PRD) that runs while the state isn't `live` or the join was refused for a non-auth reason, and stops when `live`. | Block websockets: pending-approval and waitlist still update by poll. | GAPS-34, `GLOBAL-REALTIME-MF-05` |
| `FND-FR-61` | Event-driven refetches are uncached and coalesced (≥ 250 ms window); handlers are removed on release. Filters use status, not channel (QR orders appear in pending approval). | 10 events in 100 ms cause one refetch; leaked-listener test passes. | GAPS-34, `GLOBAL-REALTIME-MF-04` |
| `FND-FR-62` | Display room: the public board joins `join:display <slug>`, refetches the display queue uncached on `display:changed`, shows `NOT_FOUND` as "board not found", and polls every 10 s while not live. | Status change reaches the board within 1 s live, ≤ 10 s on fallback. | README "Public order display", FIX-LOG C1, BE-53 |
| `FND-FR-63` | `subscription:plan_changed` reloads the business context and capability map (§3.3) and toasts the change; `menu:published` invalidates menu queries and re-resolves open carts (§8). | Upgrade in another tab: KDS nav unlocks without reload. | `current/global/realtime.md` §3 |
| `FND-FR-64` | Membership isn't re-checked on an open socket (backend follow-up), so when an HTTP 403/`BUSINESS_*` arrives for the current business the manager releases that business's rooms. | After a role removal, the next 403 releases the room. | FIX-LOG C1 follow-ups |

---

## 10. Offline

Scope: only **POS order creation** is captured offline. Offline orders queue **without payment** and are paid after sync (Q44, Q72); there is no offline cash-payment intent at launch. Everything else is disabled with an "offline" reason while offline.

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-65` | Queue in IndexedDB, keyed by user + business. Record: `{id (= idempotency key), userId, businessId, payload (contract shape), capturedAt, status, attempts, lastError, serverOrderId?, capturedEstimate?, serverTotal?}` (no `cashIntent` at launch, Q44). | Unit test of the schema; records of user A are invisible to user B; the schema has no payment field. | GAPS-50, `GLOBAL-OFFLINE-MF-01`, `-MF-05`, `GLOBAL-CLIENT-STORAGE-MF-01` |
| `FND-FR-66` | An order is queued when the device is offline **or** the create request fails with a network error/timeout (never on a 4xx). The same key is used, so a request that did reach the server dedupes. **Until BE-01 is live, only the "offline before send" case queues**; a failed in-flight request shows "Order status unknown — check Orders before retrying". The cashier gets a queued receipt state ("Queued — will sync"), not a toast only. | Airplane mode + Place → queued record; reconnect → one order. With BE-01: drop the response after the server commits → replay yields one order. | GAPS-50, `GLOBAL-OFFLINE-MF-01`, BE-01 |
| `FND-FR-67` | States `pending → syncing → synced | failed(reason)`. Failed records show the server reason with **Edit** (opens the cart in POS, re-resolved) and **Discard** (confirm). Nothing stays `pending` forever. | A 400 rejection → `failed` with the message and both actions. | `GLOBAL-OFFLINE-MF-02` |
| `FND-FR-68` | Before replay, each record is re-resolved against the current menu (§8 `FND-FR-50`); unchanged records replay automatically; changed records go to `failed` with reason "menu changed" and a line diff. | Change an item price, replay → record waits for review with the diff. | GAPS-50, GAPS-25 |
| `FND-FR-69` | Replay runs on app start, window focus and the `online` event, for every business the user can access, independent of the current route; one replayer across tabs (Web Locks, with a BroadcastChannel lease fallback); records sync one at a time. | Two tabs online at once → each record sent once. | `GLOBAL-OFFLINE-MF-04`, `GLOBAL-OFFLINE-MF-01` |
| `FND-FR-70` | A 401 during replay pauses the replayer and keeps the queue; it resumes after the **same** user signs in. 403/`FEATURE_DISABLED`/`BUSINESS_*` mark the record failed with the reason. | Expire the session mid-replay: no redirect loop; replay resumes after sign-in. | `GLOBAL-OFFLINE-MF-03` |
| `FND-FR-71` | After sync, the cashier sees the server total next to the captured estimate when they differ ("Re-priced: was X, now Y"). | Price change between capture and sync is visible in the sync result. | `GLOBAL-OFFLINE-MF-06` |
| `FND-FR-72` | **Deferred (decision 2026-10-06: Q44/Q72, no offline cash).** Optional cash-payment intent captured offline, applied after the order is created with its own payment idempotency key. | At launch: offline, the POS offers Place (queue) only; no tender or Pay control is rendered for a queued order, and replay sends only `POST …/orders` (no `POST …/payments`). After sync the order is unpaid and is paid from the order page. | `GLOBAL-OFFLINE-SA-02`, Q44, Q72, FIX-LOG 2026-10-06 |
| `FND-FR-73` | The menu snapshot used offline is per user + business and is cleared on logout (it contains prices). Only businesses that loaded POS online have a snapshot ("Menu unavailable offline" otherwise). | After logout the `menu-cache` store is empty. | GAPS-06, `GLOBAL-CLIENT-STORAGE-MF-01` |
| `FND-FR-74` | Logout with unsynced orders warns with the count and offers Sync now / Discard and sign out / Cancel. | Logout with 2 pending shows the dialog. | `GLOBAL-AUTH-AND-SESSION-MF-05` |

---

## 11. Storage and logout hygiene

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-75` | A storage registry in `client-core`: every key declares `{name, storage (local|session|idb|cache), scope (user|business|device|customer), pii (bool), clearOn (logout|identity-switch|business-switch|never)}`. User keys are prefixed `u:<userId>:`, business keys `u:<userId>:b:<businessId>:`. Direct `localStorage`/`sessionStorage`/`indexedDB` use outside the registry is a lint error (read-layer part C: `indexedDB` and `caches` are refused by ESLint everywhere but `client-core/src/local/**`, the SPA's device-key store and the service worker). | Lint passes; the registry lists every key in use. | GAPS-51, `GLOBAL-CLIENT-STORAGE-MF-01..06` |
| `FND-FR-76` | One `signOutEverywhere()` used by every staff logout entry (account menu, public header, setup wizard, deletion, ban) and by impersonation start/stop: (1) offline-queue warning (`FND-FR-74`); (2) release and close sockets; (3) staff `signOut`; (4) clear all in-memory queries and stores (assistant, POS, search); (5) clear the user's IndexedDB data (menu snapshot; queue per the user's choice); (6) delete every service-worker runtime cache; (7) remove `user`, `business` and `customer`-scoped keys; (8) keep `device` keys; (9) hard-navigate to `/login` (or the impersonation target). | E2E: user A works offline and online, signs out; user B signs in on the same device and finds no A data in the UI, IndexedDB, localStorage, sessionStorage or Cache Storage. | GAPS-06, `GLOBAL-AUTH-AND-SESSION-MF-05`, `-MF-06`, `-MF-08`, `GLOBAL-CLIENT-STORAGE-MF-01`, `-MF-02`, `GLOBAL-PWA-AND-PLATFORM-MF-02` |
| `FND-FR-77` | On sign-in, if the stored last-user id differs from the new user, purge any remaining scoped data of the previous user except their unsynced queue records (still invisible to the new user). | Crash before logout, sign in as B → A's scoped keys are removed. | GAPS-06 |
| `FND-FR-78` | Device-scoped settings (theme, KDS sound, install dismissal) are labelled "on this device" wherever they're edited. | Settings copy check. | `GLOBAL-CLIENT-STORAGE-MF-05` |
| `FND-FR-79` | End-customer PII (phone, email, addresses, names) is never written to localStorage, sessionStorage, IndexedDB or Cache Storage; customer pending-order recovery stores only server ids and tokens. | After a storefront session, a scan of all client storage finds no phone or email strings. | GAPS-57, `GLOBAL-CLIENT-STORAGE-MF-04` |
| `FND-FR-80` | Dead keys (`business-setup-progress`, `tables-cache`, `app:locale`) are not ported. | Registry has no such entries. | `GLOBAL-CLIENT-STORAGE-MF-06` |

---

## 12. Formatting, i18n, currency and timezone

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-81` | `formatMoney(amount, currency)` uses `Intl.NumberFormat(locale, {style:'currency', currency})` for any ISO 4217 code, with the currency's own minor digits; it never substitutes USD or `$`. An invalid code renders `<amount> <CODE>` and reports an error. Locale is `en-<business country>` (Q73); at launch every business is Indian, so the locale is `en-IN` and the currency INR (decision 2026-10-06 India-only launch). Fallback `en`. | Snapshot: `formatMoney(100000, 'INR')` renders `₹1,00,000.00` (lakh grouping) under `en-IN`. The formatter stays generic: unit tests also cover JPY (0 dp) and an invalid code. | GAPS-45, `GLOBAL-FORMATTING-MF-01`, Q73, FIX-LOG 2026-10-06 |
| `FND-FR-82` | Figures that span businesses use per-currency buckets (`MoneyByCurrency`), never summed or charted on one axis across currencies. | Franchise totals with INR + GBP render two figures. | GAPS-47 |
| `FND-FR-83` | All tenant dates and times format in `business.timezone` (default `Asia/Kolkata` at launch, never the browser zone); ranges are `[start, nextDayStart)` in that zone; date-only values (validity dates, report ranges, "today") are date keys, not instants. Cross-business views format each row in its business's zone. Direct `toLocale*String` calls are a lint error outside the formatting module. | A user in UTC−8 viewing an IST business sees IST times; an end date includes the chosen day. | GAPS-46, `GLOBAL-FORMATTING-MF-02` |
| `FND-FR-84` | English only at launch: no locale switcher, no unused catalogues; all copy goes through one message module so translation can be added later. Vertical vocabulary (menu/services/catalog, orders/appointments) comes from `packages/domain` labels; at launch every business type uses the menu/orders vocabulary (the services and appointments vocabulary is deferred with the restaurant-only launch, `FND-FR-114`). | No `hi` catalogue ships; a cafe sees "Menu" and "Orders", and no launch render contains "Services" or "Appointments" as a nav or page title. | GAPS-49, GAPS-48, `GLOBAL-FORMATTING-MF-04` |
| `FND-FR-85` | Status and enum labels come from `packages/domain` maps keyed by raw backend values; filters send raw values (e.g. `dine_in`), never labels. Every backend value has a label (incl. loyalty `reverse`). | Order-history "Dine-in" filter returns dine-in orders; a `reverse` loyalty row is labelled. | `GLOBAL-DOMAIN-CONSTANTS-MF-02`, `-MF-03` |
| `FND-FR-86` | Sounds (KDS, hall display) unlock on the first user gesture; until then show "Sound blocked — tap to enable". | Load KDS without interaction: blocked notice visible; tap → test sound plays. | GAPS-49, `GLOBAL-FORMATTING-MF-05` |
| `FND-FR-113` | **Launch config (India-only, restaurant-only).** `packages/domain` exports a launch config (`launchCountries: ['IN']`, `launchCurrencies: ['INR']`, `launchTaxRegimes: ['gst_india']`, `defaultTimezone: 'Asia/Kolkata'`, `addressFormat: 'IN'`, `launchBusinessTypes: ['restaurant', 'cafe', 'bar', 'food_truck']`, `deferredFeatures` per `FND-FR-114`). Every country, currency, regime and timezone picker, every address form, and every business-type picker or list a business owner or visitor sees (onboarding, Settings → Features type change, marketing, pricing) reads it; other values stay in the generated lists but are hidden at launch. The platform admin's business filters (PRD 18) still list every type, because businesses of any type can exist in the backend. Indian addresses use state/UT and a 6-digit pincode (`^[1-9][0-9]{5}$`). | Given the launch config, when onboarding or settings render, then the country picker offers only India, the currency is INR (read-only), the tax regime is GST, the timezone defaults to Asia/Kolkata, an address form rejects `12345` and accepts `560001`, and every business-type picker offers exactly Restaurant, Cafe, Bar and Food truck. Changing the config (test fixture) shows the other values without code changes. | decision 2026-10-06 India-only launch, decision 2026-10-06 restaurant-only launch, Q71, Q73, BE-40, FIX-LOG 2026-10-06 |

---

## 13. Design system (`packages/ui`)

Own components on **Bits UI** headless primitives, styled with Tailwind v4 design tokens. No shadcn. `apps/web` never uses raw interactive HTML controls (`<button>`, `<input>`, `<select>`, `<textarea>`, `<dialog>`) or raw `<label>` + control pairs; lint enforces this outside `packages/ui`.

### 13.1 Required primitives
| Group | Components |
|---|---|
| Actions | Button (variants: primary, secondary, outline, ghost, destructive; sizes incl. icon and POS `touch`), IconButton, LinkButton, ToggleGroup, CopyButton |
| Fields | Field (Label, Description, Error, required marker), Input, Textarea, NumberInput, MoneyInput (decimal-safe, currency-aware), PasswordInput (reveal), OtpInput (6 digits, paste), Checkbox, Switch, RadioGroup, Select, NativeSelect, Combobox (async search), MultiSelect, DateInput / DateRangePicker (business timezone, date keys), TimeInput (24 h, "next day" option), TimezonePicker, CurrencyPicker, CountryPicker, FileDrop + ImageCropper (logo) |
| Overlays | Dialog, AlertDialog (confirm; typed confirmation variant), Sheet/Drawer, Popover, Tooltip, DropdownMenu, CommandPalette |
| Layout and navigation | Tabs, Accordion, Card, Separator, ScrollArea, Sidebar, BottomNav, Breadcrumbs, Stepper (wizard, by step id), Pagination (server-driven) |
| Data | Table (server sort/pagination, row actions, responsive), DescriptionList, Badge/StatusBadge (from domain maps), Avatar, Stat, Progress/Meter, Kbd |
| Feedback and state | Section (renders §6.1), Skeleton/Shimmer (structure-mirroring), EmptyState, ErrorState (retry), ForbiddenState, FeatureDisabledState, UpgradeState, ReadOnlyNotice, Banner/Alert (info, warning, critical; dismissible or pinned), Toast (one host), Spinner, LiveRegion, OfflineIndicator, ConnectionIndicator (§9), ImpersonationBanner |
| Charts | Every Apache ECharts type (bar, line, area, combo, pie/donut, gauge, radar, radial, funnel, treemap, sunburst, sankey, graph, calendar, Gantt, maps, …) in the EvilCharts visual language, in `packages/ui/src/charts` (`@ocopus/ui/charts`), each family a lazily loaded engine part (`FND-FR-115`; charts v2) |
| Domain-agnostic utilities | QrCode (generated locally, SVG + PNG download), Money (renders `formatMoney`), DateTime (renders in business zone), VisuallyHidden |

### 13.2 Requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-87` | `packages/ui` provides §13.1, each with stories, unit tests and an axe test. | CI runs component a11y tests; any serious/critical violation fails. | GAPS-13, GAPS-22, GAPS-54 |
| `FND-FR-88` | Accessibility bar: WCAG 2.2 AA; every flow operable by keyboard alone; visible focus on every interactive element; dialogs trap and restore focus; async results announced via a live region; respects `prefers-reduced-motion`; errors linked to fields (`aria-describedby`). | Playwright keyboard-only scripts for sign-in, wizard, POS order and settings save pass; axe on every route has zero serious/critical violations. | §0 G6 |
| `FND-FR-89` | Touch targets: ≥ 44×44 CSS px everywhere; POS, KDS and hall-display controls ≥ 48×48 with ≥ 8 px spacing. | Automated size check on POS/KDS routes. | — |
| `FND-FR-120` | **Palette per business.** The colour palette is the business owner's choice (`settings.palette`: `luna` default since 2026-10-13, `ledger`, `graphite`, `stone`; `BUSINESS_PALETTES` in `packages/domain`). The server sets `<html data-palette>` from the business context on tenant routes, so the first paint has the right colours. Non-tenant pages (auth, business list, the wizard before a business exists) use the default. Light/dark is separate: a per-device preference (system default plus a toggle). Every palette maps onto the same semantic tokens and passes WCAG AA in both modes. | Owner switches to Stone: tenant pages render Stone after reload with no flash, and a user's dark-mode choice is unchanged. | decision 2026-10-06 (user); theme-options.md |
| `FND-FR-90` | Design tokens only: semantic tokens (`background`, `card`, `muted`, `border`, `foreground`, `primary`, `destructive`, `success`, `warning`, `info`) defined in Tailwind v4 `@theme` with light/dark values; categorical accents only with dark pairs; no hardcoded grey or hex utilities. | Token lint (successor to `check-design-tokens.mjs`) runs first in `lint` and fails the build on a violation. | CLAUDE.md UI conventions |
| `FND-FR-91` | Loading uses structure-mirroring skeletons; no hand-rolled pulse bars. | Lint/review rule. | CLAUDE.md UI conventions |
| `FND-FR-115` | **Charts use EvilCharts** (decision 2026-10-06). EvilCharts ([evilcharts.com](https://evilcharts.com/docs)) is React only, so we use its MIT Svelte 5 port, [`evilcharts-sv`](https://github.com/mielsense/evilcharts-sv) ([docs](https://charts.miel.my/docs)). It is not an npm package: its components install as source through the shadcn-svelte CLI (`npx shadcn-svelte@latest add https://charts.miel.my/r/layerchart-<chart>.json`).<br>• **Where:** vendored once into `packages/ui/src/charts`, with the pinned upstream commit recorded and our edits listed. `apps/web` imports charts only from `packages/ui`.<br>• **Provider:** **Apache ECharts** (canvas) draws every chart since 2026-10-16, in the EvilCharts visual language (`packages/ui/src/charts/engine`). The LayerChart (SVG) provider was the default until then; on a budget Android tablet one LayerChart bar chart cost 2-3 s of main thread, so it was removed with the vendored EvilCharts source.<br>• **Every chart type (charts v2, 2026-10-26):** all ECharts series and components are allowed, pies, donuts and gauges included, within `packages/ui/src/charts/GUIDE.md` (pie/donut at most 6 slices with the rest in "Other"; gauges for one KPI against a target, never over time). The engine is a core chunk (canvas, grid, tooltip, axis pointer, aria) plus one lazy chunk per family (`engine/parts/*`, `chartParts`); a chart names the parts it draws, so no page pays for types it doesn't draw. The public `EChart` (with `parts`) draws a bespoke option through the same theme and lifecycle.<br>• **Colours:** series colours come from chart tokens `--chart-1..8` in the `@theme`, with light and dark values and a colour-blind-safe categorical order; status series use `success`, `warning` and `destructive`. The `ChartConfig` `colors` arrays hold `var(--chart-n)`, never hex.<br>• **Amounts:** INR via `formatMoney` in axes and tooltips. Charts are lazy-loaded as their own chunk.<br>• **Accessibility:** `renderStyle="dither"` and the entry animations are off under `prefers-reduced-motion`. Every chart has a text alternative and a data-table toggle (PRD 14 NFRs). | <ul><li>No `recharts`, `react` or `d3` chart code exists in `apps/web`.</li><li>A grep for hex colours in `packages/ui/src/charts` finds none.</li><li>Each vendored chart has a story and an axe test, and switches light/dark through tokens.</li><li>With reduced motion on, the charts render with no animation.</li><li>The dashboard chart chunk loads only on routes that render a chart.</li><li>The core chart chunk registers no series; a route drawing only bars and lines loads no other part.</li></ul> | decision 2026-10-06 (charts); PRD 14 |

---

## 14. Shared packages

Dependency direction: `domain` ← `validation` ← `contract` ← `client-core` ← `ui` (ui may import domain labels; it never imports client-core state) ← `apps/web`. `client-core` has no Svelte import except its `client-core/svelte` entry.

| Package | Contains | Must not contain | GAPS owned (Owner column) |
|---|---|---|---|
| `packages/domain` | Generated constants: roles, ranks, permissions, effective-permission and franchise-mapping functions; `BUSINESS_TYPES` + labels + subtypes; feature registry, `BUSINESS_TYPE_CONFIGS`, tiers, plan-slug map; **capability map** and `can()` rules; status/enum value sets and labels (orders, payments, refunds, loyalty incl. `reverse`, subscriptions `canceled`); consent types; countries, currencies, tax regime ids, Indian states and union territories (GST place of supply), with US states kept generic but hidden at launch; one payment-method vocabulary (`cash`, `card`, `upi`, `digital`, Q66); a launch config (`FND-FR-113`: countries, currencies, regimes, launch business types, deferred features per `FND-FR-114`); `RESOURCE_LABELS` | I/O, framework code | GAPS-25, 35, 36, 38, 40, 44, 48, 53 |
| `packages/validation` | zod schemas mirroring each backend DTO (one schema for create and edit, with partial for patch); decimal money; IANA timezone; VPA, key-prefix, CSV row schemas; parity fixtures shared with backend DTO tests | UI copy | GAPS-41, 44 |
| `packages/contract` | Request/response types generated from the backend (route manifest + DTOs), typed endpoint functions for `staffClient` and `customerClient`, `ApiError`, `ErrorCode` enum, URL builder, idempotency fields | State, caching | GAPS-10, 19, 23, 28, 42 |
| `packages/client-core` | HTTP clients and 401 policies; query layer (opt-in cache, keys, invalidation); `SectionState`; error handler map; attempt/idempotency store; gateway state machine; quote debouncer; cart model + re-resolver; socket manager; offline queue and replayer; storage registry; `signOutEverywhere`; `safeReturnTo`; money/date formatting; `client-core/svelte` rune bindings | Markup, styling | GAPS-01, 02, 05, 06, 13–18, 21, 23–31, 33, 34, 43, 45–47, 50–53, 57 |
| `packages/ui` | §13 components and tokens | API calls, business rules | GAPS-13, 14, 22, 26, 27, 34, 37, 54 |
| `apps/web` (shell) | Routes, layouts, guards, nav lists, error pages, PWA config, env schema, page composition | Business rules duplicated from packages | GAPS-03, 04, 07, 09–12, 16, 30, 35–37, 40, 49, 55, 56, 58, 59 |
| `apps/api` (backend) | BE-xx items | — | every BE-xx |

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-92` | Package boundaries and dependency direction per the table, enforced by lint (import boundaries). | A `ui` → `client-core` import or a Svelte import in `client-core` core entry fails CI. | GAPS §2 Owner column |
| `FND-FR-93` | `packages/domain` and `packages/contract` are generated from the backend; CI regenerates and diffs. The four-way business-type check (registry, adapter, domain) collapses into this diff. | Adding a backend business type without regenerating fails CI. | GAPS-48, CLAUDE.md business-types rule |
| `FND-FR-94` | Dead API functions and constants in GAPS §4 are not ported; endpoints still wanted are generated from the contract. | No module named in GAPS §4 "Dead constants" exists. | GAPS §4 |

---

## 15. Exports and URLs

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-95` | One URL builder: `apiUrl(path)` from `PUBLIC_API_BASE`; auth and socket origins derived from it; webhook URLs shown to admins from `PUBLIC_BACKEND_URL` (required in production; if unset in production, the UI refuses to display a URL and says so); public storefront/QR links from `PUBLIC_FRONTEND_URL` or `window.location.origin`. A lint rule bans string literals starting `/api/`. | Lint passes; every export URL resolves to `${PUBLIC_API_BASE}/…`. | GAPS-52, `GLOBAL-API-CLIENT-MF-02`, FE-01..05 |
| `FND-FR-96` | Downloads (CSV, IIF, XML, JSON, receipts) go through the shared client: credentials included, 401/503 policies apply, error bodies parsed into `ApiError`, filename from `Content-Disposition`. | A 400 on download shows the server message; a 401 follows the staff policy. | GAPS-52 |
| `FND-FR-97` | Exports are server-generated reports gated by the capability map; exports containing customer PII are limited to the backend's `CUSTOMER_PII_ROLES`. | A staff member has no customer export action. | GAPS-53 |
| `FND-FR-98` | QR codes (UPI, table, storefront) are generated locally; no third-party QR service. | Network log has no `api.qrserver.com`. | GAPS-54 |

---

## 16. PWA and platform

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-99` | Service worker: precache static assets only; **NetworkOnly** for `/api/**`, `/api/auth/**`, `/api/customer-auth/**` and `__data.json` (same-origin and cross-origin patterns anchored); public reads cached only by explicit opt-in (none at launch); runtime caches deleted on logout (§11). | Offline with a session: no authenticated response is served from Cache Storage. | GAPS-55, `GLOBAL-PWA-AND-PLATFORM-MF-01`, `-MF-02` |
| `FND-FR-100` | Two manifests: staff (`start_url: /dashboard`) and storefront (`start_url: /order-online/<slug>`, scope `/order-online/<slug>/`). | Installing from the storefront opens the storefront. | GAPS-56, `GLOBAL-PWA-AND-PLATFORM-MF-03` |
| `FND-FR-101` | Env schema validated at boot (zod) with every `PUBLIC_*` var documented in `.env.example`; `PUBLIC_AGENT_MOCK` (or any mock flag) is rejected in production builds. | A production build with the mock flag fails to start. | GAPS-56, `GLOBAL-PWA-AND-PLATFORM-MF-04` |
| `FND-FR-102` | Update prompt (waiting SW, user-accepted reload) and install prompt with persisted dismissal (device key). | Dismissed install banner doesn't return on reload. | `GLOBAL-PWA-AND-PLATFORM-MF-05` |
| `FND-FR-103` | Production image is multi-stage (no dev dependencies); adapter configurable. | Image size check in CI. | `GLOBAL-PWA-AND-PLATFORM-MF-04` |

---

## 17. Security and PII

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-104` | Session cookies only (`credentials: 'include'`); no tokens in web storage; SSR forwards the cookie only to `PUBLIC_API_BASE`. | Storage scan finds no session token. | `current/global/auth-and-session.md` §2 |
| `FND-FR-105` | Every redirect-bearing parameter (`returnTo`, billing `returnUrl`, OAuth `callbackURL`) passes `safeReturnTo` or an origin allowlist; the backend allowlist for checkout `returnUrl` is BE-39. | Open-redirect test suite passes. | GAPS-02, BE-39 |
| `FND-FR-106` | Two PII domains are respected: the encrypted per-business `Customer` is shown only as decrypted server output (never ciphertext, BE-19); the plaintext `EndCustomer` is shown only to that customer. Neither is persisted client-side (`FND-FR-79`), logged to the console or sent to telemetry. | Segment preview never shows ciphertext; telemetry payload test finds no PII fields. | GAPS-57, CLAUDE.md PII rule |
| `FND-FR-107` | A strict Content-Security-Policy: `connect-src` the API, auth and socket origins plus the payment gateways' required origins (Razorpay, Stripe); `script-src` self plus gateway SDKs; no inline scripts except the theme bootstrap (hashed). `{@html}` with server data is banned. | CSP report-only run in staging produces no violations on the e2e suite. | GAPS-54 |
| `FND-FR-108` | Secrets are never displayed after entry (masked last-4 only); one-time reveals (API keys) live only in memory until the dialog closes; copy-to-clipboard is explicit. | API-key dialog closed → key not in DOM or storage. | `SETTINGS-API-KEYS-*` |
| `FND-FR-109` | Impersonation is always visible (`FND-FR-27`) and every action taken while impersonating is attributable server-side (no client change). | Banner present on every staff shell during impersonation. | GAPS-05 |
| `FND-FR-110` | Third-party AI disclosure where the assistant is offered (owner opt-out when AI-11 lands) — owned by the assistant PRD, listed here so settings and onboarding link to it. | Assistant PRD release check. | GAPS-59 |

---

## 18. Testing strategy

| Layer | Tool | Must cover | Gate |
|---|---|---|---|
| Unit | Vitest | `client-core`: query/invalidation, socket manager (acquire/release/rejoin/acks), offline queue (states, lock, 401 pause), attempt store, gateway machine, quote debouncer, cart re-resolver, `safeReturnTo`, formatters (JPY/INR/EUR, business zones, DST), storage registry; `domain` `can()` with role × feature × tier × grace fixtures; `validation` schemas | every PR |
| Contract | Vitest + generators | `domain`/`contract` regeneration diff; `ErrorCode` vs backend literals; handler map covers every code; validation parity fixtures accepted/rejected identically by zod and the backend DTO (backend side runs the same fixtures); request builders round-trip | every PR |
| Component | Vitest + Testing Library + axe | every `packages/ui` primitive and every `Section` state | every PR |
| E2E | Playwright against a real API and seeded DB (one seed per persona in §1) | auth incl. 2FA and OTP reset; public routes with no cookies; logout hygiene (user B); idempotent retry per money write; quote blocking; gateway delayed/settled; KDS leave keeps socket; offline queue + replay + failed; impersonation banner; suspended/deleted business; feature-disabled, plan-required and grace states; capability-gated nav per persona | smoke on every PR, full nightly and before release |
| Accessibility | axe in Playwright on every route, keyboard-only scripts | zero serious/critical; scripted keyboard flows (§13) | every PR (smoke) / release (full) |
| Lint guards | ESLint + custom rules, run first | no domain literals, no `/api/` literals, no raw controls, tokens only, no `$state(data.`, no catch-to-empty, storage registry only, no `toLocale*` outside formatting | every PR |

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `FND-FR-111` | The test layers and gates in the table exist in CI before any area PRD ships. | CI config shows each job; a failing job blocks merge. | §0 goals |
| `FND-FR-112` | Every area PRD's release criteria name the e2e scenarios, a11y checks and money-path tests it adds to this suite. | PRD review checklist. | _TEMPLATE §12 |

---

## 19. User stories

- `FND-US-01`: As an owner, I want every control I see to work for my role and plan, so that I never meet a "permission denied" toast after filling a form.
- `FND-US-02`: As a cashier, I want a retried payment or order to be recorded once, so that customers are never charged twice.
- `FND-US-03`: As a cashier on a flaky connection, I want orders to queue and sync, and to see why one failed, so that no order is silently lost.
- `FND-US-04`: As a staff member on a shared tablet, I want signing out to remove everything I saw, so that the next person can't see my business or customers.
- `FND-US-05`: As a kitchen user, I want the queue to stay live across navigation and reconnects, so that no ticket is missed.
- `FND-US-06`: As a franchise owner, I want the same powers at each location as its owner, so that I can run every location.
- `FND-US-07`: As a super admin, I want to always know when I'm impersonating and stop with one click, so that I don't act as someone else by mistake.
- `FND-US-08`: As a guest, I want public pages and trackers to work without an account, so that I can order and follow my order.
- `FND-US-09`: As any user, I want a failed load to say it failed and let me retry, so that I never mistake an outage for "no data".
- `FND-US-10`: As a keyboard or screen-reader user, I want every flow to be operable and announced, so that I can do my job.

## 20. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Tenant shell interactive ≤ 2.5 s on a mid-range tablet over 4G for a warm session; POS add-to-cart feedback ≤ 100 ms (quote async); route JS budget ≤ 200 KB gzip per tenant route excluding shared vendor chunks; realtime event → UI ≤ 1 s when live. |
| Offline | Per §10; no cold offline boot at launch. |
| Accessibility | Per §13 (WCAG 2.2 AA, keyboard, focus, touch targets). |
| Security and tenancy | Per §5, §11, §17. The client never sends a tenant id it didn't get from the context; every business-scoped request uses the context `businessId`. |
| PII | Per §11 and §17. |
| Audit logging | Server-side only; the UI surfaces audit trails where area PRDs require. |
| i18n / currency / timezone | Per §12. |
| Observability | Client errors reported with route, status, code and request id (no PII); socket state transitions logged at debug. |
| Browser support | Last 2 versions of Chrome, Edge, Firefox, Safari; iOS Safari 16+; Android Chrome. |

## 21. Edge cases

1. **Role changes mid-session:** the next 403 (or `subscription:plan_changed`/context reload) re-evaluates the capability map; open forms become read-only with a notice; socket rooms released (`FND-FR-64`).
2. **Franchise suspended while a franchise owner is on a location:** context reload drops franchise access; if no direct row remains, show the no-access screen.
3. **Grace expires while a form is open:** the save returns `FEATURE_DISABLED`; show the feature-disabled state and keep the unsaved values visible (copyable).
4. **Two tabs, two businesses:** each tab has its own context; the offline replayer still runs once across tabs and for all businesses.
5. **Quote throttled (429):** keep the last valid quote marked stale and block placement until a fresh quote returns.
6. **Gateway success arrives after the user closed the dialog:** the attempt stays `delayed`; the order page shows "Payment received — confirming" from the uncached order status.
7. **Offline record for a business the user lost access to:** replay marks it `failed` (403) with Discard only.
8. **Logout during an active impersonation:** stop impersonation first, then the normal logout purge.
9. **`PUBLIC_BACKEND_URL` unset in production:** webhook URLs aren't shown; settings say "Ask your administrator to set PUBLIC_BACKEND_URL".
10. **Unknown backend error code:** fall through to the server message; report the unknown code to telemetry.
11. **Unknown plan slug:** treated as FREE (matches backend).
12. **Business type changed by an owner in another tab:** the next navigation's canonical-URL check redirects to the new type.
13. **Clock skew:** grace and "today" derive from server timestamps and the business zone, not device time, wherever the server provides them.
14. **Session expires during the offline warning dialog:** keep the queue; sign-out proceeds; records stay hidden until that user returns.

## 22. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| 77 role literals, invented `owner`, no `franchise_owner` (`GLOBAL-PERMISSIONS-AND-FEATURES-MF-01`) | Generated capability map + `can()` | Backend parity |
| Empty `enabledFeatures` = all on (route) / all off (nav) (`-MF-07`) | None enabled everywhere | One rule |
| Shared 30 s GET cache (`GLOBAL-API-CLIENT-MF-03`) | No shared cache; opt-in per query | Pollers and post-save reads were stale |
| `userFriendlyError` replaces server messages (`GLOBAL-ERRORS-MF-01`) | Code handler → server message → status | Users saw the wrong reason |
| One global 401 → staff login (`GLOBAL-AUTH-AND-SESSION-MF-01`) | Per-client 401 policy | Shoppers landed on staff login |
| `returnTo` unvalidated (`-MF-02`) | `safeReturnTo` | Open redirect |
| 2FA users can't sign in (`-MF-03`) | `twoFactorRedirect` handled | Lockout |
| Impersonation banner reads httpOnly cookie (`-MF-04`) | Server-provided state | Banner never showed |
| Logout leaves IndexedDB, SW caches, keys (`-MF-05`) | `signOutEverywhere` | Cross-user leak |
| KDS disconnects tab socket (`GLOBAL-REALTIME-MF-01`) | Ref-counted manager | Listeners died |
| Offline queue without key, stuck `pending` (`GLOBAL-OFFLINE-MF-01/02`) | Keyed queue with states | Duplicates and silent loss |
| SW caches authenticated API 30 min (`GLOBAL-PWA-AND-PLATFORM-MF-01`) | NetworkOnly | Cross-tenant/user data |
| Relative `/api/...` exports (`GLOBAL-API-CLIENT-MF-02`) | URL builder + lint | 404 in prod |
| USD fallback, browser timezone (`GLOBAL-FORMATTING-MF-01/02`) | `Intl` any code, business zone; launch offers India/INR/GST/`en-IN`/Asia/Kolkata only | Wrong money and dates; India-only launch (decision 2026-10-06) |
| Customer phone-OTP sign-in offered | Hidden; Google sign-in or guest checkout | SMS deferred (decision 2026-10-06) |
| Every business type creatable, with salon features (appointments, resources, commissions, services) | Food types only; service-vertical features hidden by the capability map (`FND-FR-113`, `FND-FR-114`) | Restaurant-only launch (decision 2026-10-06) |
| Client tax maths (`GLOBAL-FORMATTING-MF-03`) | Server quote only | Totals drifted |
| Mobile bottom nav with 5 slots incl. Search, a More drawer that drifts from the sidebar (`GLOBAL-APP-SHELL-MF-10`) | At most 4 role-picked slots ending in More; More opens a full-height sheet with the full sidebar nav, switcher and identity (`FND-FR-118`, `FND-FR-119`) | One nav list; design-refs R05, R06 |
| No plan state or nav counts in the shell (`GLOBAL-APP-SHELL-SA-03`, `-SA-04`) | Owner-only plan badge and attention card; server-provided counts only (`FND-FR-116`, `FND-FR-117`) | design-refs R01, R06, R14 |
| shadcn components | Own `packages/ui` on Bits UI | Stack decision 2026-10-06 |

## 23. Dependencies and open questions

**Backend dependencies (status from GAPS §3):**
| BE | Needed by | Status |
|---|---|---|
| BE-01 idempotency keys on order create, online checkout, QR place | §8, §10 | queued |
| BE-02 public quote | §8 | queued |
| BE-03 strict online/QR option ids · BE-04 stable option ids | §8 | queued |
| BE-08 impersonation status | §5 | queued |
| BE-15 owner's plan in `SubscriptionGuard` + `PLAN_FEATURE_REQUIRED` | §4 | queued |
| BE-19 decrypted segment preview | §17 | queued |
| BE-22 idempotent approval resume | §8 | queued |
| BE-31 reachable `API_KEY_ROLE_REQUIRED` · BE-32 codes on guard 403s | §7 | queued / not queued |
| BE-33 founding owner reads suspended franchise | §3 | queued |
| BE-34 role per business in `GET /business` · BE-35 effective permissions + `franchiseAccess` in context | §2, §3 | not queued |
| BE-39 checkout `returnUrl` allowlist | §17 | fixed (account-area batch) |
| BE-46 bust HTTP cache on writes | §6 | not queued |
| BE-51/52/53/54/55 | §7, §8, §9 | done |
| **Route manifest with role lists**: Nest-exported route metadata at build time (`@BusinessRoles`, `validateBusinessAccess` lists, feature and plan decorators) | §4 `FND-FR-12` | **not in GAPS; new**; source decided in the monorepo plan (Q64) |
| BE-40 validate tax regime and currency ids (GST/INR at launch) | §12 `FND-FR-113` | fixed (account-area batch) |
| BE-DR-07 nav-counts endpoint (orders pending approval, active deliveries, waitlist), capability-filtered | §4 `FND-FR-117` | queued (FIX-LOG) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q64 → route manifest for the capability map: decided in the monorepo plan (Nest route metadata exported at build time).
- Resolved: Q64 → contract generation: decided in the monorepo plan (contract generated from shared zod schemas; `packages/validation` is the single source for DTO rules).
- Resolved: Q44 / Q72 → offline cash-payment intent is out of launch; `FND-FR-72` deferred.
- Resolved: Q73 → `en-<business country>`, which is `en-IN` at launch (with Q71: India only).

## 24. Release criteria

- [ ] All CI jobs in §18 exist and gate merges (`FND-FR-111`).
- [ ] Capability-map diff, domain/contract regeneration diff and `ErrorCode` coverage are green.
- [ ] E2E: public routes with no cookies; per-client 401; open-redirect suite; 2FA sign-in; maintenance round trip; impersonation banner and stop.
- [ ] E2E: logout hygiene (user A → user B, all storages and Cache Storage empty of A).
- [ ] Money-path tests: idempotent retry for each write in §8.1 that has backend support; quote-failure blocks placement; gateway machine (verify retries, delayed, no second charge); self-report confirm.
- [ ] Realtime: KDS leave keeps shared listeners; rejoin after reconnect; ack codes surfaced; polling fallback with websockets blocked.
- [ ] Offline: queue, replay once across two tabs, failed state with edit/discard, 401 pause, re-priced total shown.
- [ ] Formatting snapshots for INR under `en-IN` (launch) plus generic JPY/invalid-code unit tests; business-zone date tests in `Asia/Kolkata` and one DST zone (code stays generic).
- [ ] Launch config: only India, INR, GST and `Asia/Kolkata` are offered in onboarding and settings (`FND-FR-113`); no phone-OTP or SMS control renders anywhere.
- [ ] Restaurant-only launch: every business-type picker offers exactly restaurant, cafe, bar and food truck (`FND-FR-113`); with a fixture business that has `appointments` enabled, no deferred feature appears in nav, features lists or actions, its routes 404 and none of its endpoints is called (`FND-FR-114`).
- [ ] axe: zero serious/critical on every route; keyboard-only scripts pass; touch-target check on POS/KDS.
- [ ] SW: no authenticated response in Cache Storage; storefront manifest installs to the storefront.
