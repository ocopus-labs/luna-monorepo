# App shell: layouts, guards, navigation

This covers what each layout loads and enforces, nav gating rules, search, shortcuts, error pages and maintenance. Paths are relative to `frontend/src/`.

## 1. Request pipeline (`hooks.server.ts`)

`handle` (`hooks.server.ts:36`) runs before every SSR request, in this order:

| Step | Rule | Line |
|---|---|---|
| 1 | `/_app*`, `/favicon*` and `/api*` pass through with no session lookup. | 40-46 |
| 2 | `/maintenance` always passes. | 49-51 |
| 3 | **Anonymous allowlist.** The only paths that skip the session are those starting with `/pricing`, `/about` or `/order`. `/order` also matches `/order-online/*` and `/orders…`. | 61-67 |
| 4 | Calls `getSession()` (Better Auth `GET /api/auth/get-session`), once. | 70 |
| 5 | `/` and the auth routes (`/login`, `/register`, `/forgot-password`, `/forget-password`, `/reset-password`, `/verify-email`): a signed-in `super_admin` goes 307 → `/admin`. Anyone else signed in goes 307 → `/dashboard`, **unless maintenance is on**, in which case they stay so they can switch account. | 52-85 |
| 6 | Any other path with no session goes 307 → `/login?returnTo=<path+query>`. | 88-92 |
| 7 | Sets `locals.session` and `locals.user`. | 94-95 |
| 8 | A non-`super_admin` outside `/admin*` goes 307 → `/maintenance` if maintenance is on. | 99-109 |

**Maintenance detection:** `isMaintenanceMode()` (`hooks.server.ts:9-34`) calls `GET {PUBLIC_API_BASE}/ping` with a 3 s timeout. Maintenance means the response is **503**. The result is cached per server process for 15 s (`:7`), and a fetch failure counts as not in maintenance.

**Bug: public pages require login.** Step 3 doesn't list `/contact`, `/blog`, `/privacy`, `/terms`, `/integrations`, `/display/[slug]` (the public order board), `/delivery/track/[token]` or `/waitlist/track/[token]`. They all 307 to `/login` for anonymous visitors. Related: on `/pricing` and `/about` the session is never read, so the `(public)` layout's `user` is always `null` there (`(public)/+layout.server.ts:4`).

`handleFetch` (`hooks.server.ts:120-128`) copies the browser cookie onto SSR fetches whose URL starts with `PUBLIC_API_BASE`, so cross-origin API calls are authenticated. When `PUBLIC_API_BASE` is unset, the default `'/api/v1'` never prefix-matches an absolute request URL. Forwarding then relies on SvelteKit's own same-origin behaviour.

## 2. Layout tree

| Layout | Loads | Enforces / side effects |
|---|---|---|
| `routes/+layout.svelte` | nothing | Mounts the toast host (`svelte-sonner`, `:21`), `ScrollToTop`, `PwaUpdatePrompt` (service-worker registration and install prompt, see [pwa-and-platform.md](pwa-and-platform.md)) and `CookieConsent` (see [client-storage.md](client-storage.md)). Sets the Shimmer config (`:14`). |
| `(auth)/+layout.server.ts` | — | User present and not `banned`: `super_admin` → `/admin`, everyone else → `/dashboard` (`:7-13`). This **duplicates hooks step 5 but ignores maintenance**, so the "stay on login during maintenance" path in hooks never takes effect: this layout redirects anyway. |
| `(auth)/+error.svelte` | — | Shows status and message. The only action is "Back to Login". |
| `(public)/+layout.server.ts` | `{ user: locals.user ?? null }` | none |
| `(public)/display/+layout.svelte` | — | Bare (no header or footer). |
| `(order)/+layout.svelte` | — | none |
| `(order)/+error.svelte` | — | Generic customer-facing error with a reload button. Status and message are **not** shown. |
| `order-online/[slug]/+layout.svelte` | — | none |
| `order-online/[slug]/account/+layout.server.ts` | Customer session via `GET {origin}/api/customer-auth/get-session` with the forwarded cookies (`:5-23`). | No customer session → 302 → `/order-online/[slug]/checkout` (`:25-27`). |
| `(protected)/+layout.server.ts` | `{ user, session }` | No session → 307 `/login?returnTo=` (`:5-8`). Redundant with hooks step 6. |
| `(protected)/+layout.svelte` | — | Navigation progress bar. |
| `(protected)/+error.svelte` | — | Status and message, with "Try Again" (full reload) and "Go to Dashboard". |
| `(protected)/dashboard/+layout.server.ts` | `getUserBusinesses`, `getMySubscription`, `getUserFranchises`, `listIncompleteOnboarding`, in parallel. Each secondary call has a `.catch` fallback to empty (`:18-26`). | No session → `/login?returnTo=`. Registers `depends('app:user-businesses')` and `('app:onboarding')`. If `getUserBusinesses` fails, everything falls back to empty (`:34-40`). |
| `(protected)/dashboard/+layout.svelte` | — | Impersonation banner, announcement banner, subscription banner, account sidebar. |
| `dashboard/billing/+layout.server.ts` | `parent().subscription`, `getSubscriptionPlans`, `getSubscriptionUsage` (each with a `.catch` fallback) | none. The layout's "Payment portal" action (`billing/+layout.svelte:31`) opens `getCustomerPortalUrl()` in a new tab, and only when `subscription.hasBillingAccount` is set. |
| `(protected)/admin/+layout.server.ts` | `getAdminStats` (on failure: `stats: null, statsError: true`) | No session → login. `user.role !== 'super_admin'` → `/dashboard` (`:11-21`). `depends('app:auth')`. |
| `(protected)/franchise/+layout.server.ts` | `getUserFranchises`, `getUserBusinesses`, `getMySubscription` (all with a `.catch` fallback) | No session → `/login`, **without `returnTo`** (`:8-10`). |
| `franchise/[franchiseSlug]/+layout.server.ts` | `getFranchiseBySlug` → `{ franchise, userRole }` | A 404 becomes the SvelteKit 404 page. Any other error propagates to `+error.svelte`. There's **no role check**: the backend decides. |
| `(protected)/[business]/+layout.server.ts` | `getUserBusinesses` (on failure: `[]`) | `depends('app:business-layout')` |
| `(protected)/[business]/+layout.svelte` | — | Connects the shared `/orders` socket, emits `join:business` on every connect, and listens for `subscription:plan_changed`, which shows a toast and calls `invalidateAll()` (`:35-57`). Leaves the room on destroy. Mounts the impersonation, announcement and subscription banners, the sidebar, the bottom nav and swipe-to-open. See [realtime.md](realtime.md). |
| `[business]/[slug]/+layout.server.ts` | `getBusinessContext(slug)` → business, userRole, subscription. Details in [business-context.md](business-context.md). | (a) `params.business` must be in `VALID_BUSINESS_TYPES`, otherwise 307 → `/` (`:57-59`). It is **not** compared with `business.type`, so `/salon/<restaurant-slug>` loads with salon vocabulary. (b) `ROUTE_FEATURE_MAP` gate (§3). (c) Any context failure → 307 `/dashboard?error=business-unavailable` (`:111-112`). That includes 403 for suspended or deleted businesses, so `BUSINESS_SUSPENDED` and `BUSINESS_DELETED` are never distinguished. |
| `[business]/[slug]/+layout.ts` | Passes server data through. | — |
| `[business]/[slug]/+layout.svelte` | — | When `?feature_disabled=<slug>` is present, shows an error toast and strips the param with `history.replaceState` (`:13-24`). Mounts `ReadOnlyBanner` (viewer or accountant), `OfflineIndicator` (online/offline state and offline-queue replay, see [offline.md](offline.md)) and the assistant panel `JayPanel` (it persists across pages). A `businessContext` derived value (`:27`) is computed but never used. |
| Section layouts under `[slug]/` (`orders`, `menu`, `tables`, `expenses`, `settings`, `assistant`) | Tab bars. `assistant/+layout.svelte` registers shortcuts (§6). | Documented with their pages. |

## 3. Feature redirects (`ROUTE_FEATURE_MAP`)

Source: `[business]/[slug]/+layout.server.ts:18-50` and `:73-88`.

| Path after slug (`startsWith`) | Required feature |
|---|---|
| `/tables` | `tables` |
| `/tables/reservations`, `/tables/waitlist` | `reservations` |
| `/menu` | `catalogFeatureSlug(type)`: `services` for salon, spa and clinic, `menu` for everything else (`:81`) |
| `/services` | `services` |
| `/appointments` | `appointments` |
| `/inventory` | `inventory` |
| `/expenses` | `expenses` |
| `/kitchen-display` | `kds` |
| `/team` | `team` |
| `/team/commissions` | `appointments` |
| `/assistant` | `ai-assistant` |

A miss sends a 307 to `/{type}/{slug}/dashboard?feature_disabled=<slug>`. Gaps:
- **The gate is skipped entirely when `enabledFeatures` is empty** (`:74`). An empty list makes every route reachable. The sidebar does the opposite and **hides** every feature-gated item (§4).
- Missing routes: `/delivery` (feature `delivery`), `/settings/loyalty` (feature `loyalty`), `/coupons` and `/reviews`. Those pages render and then 403 from `@RequireBusinessFeature`.
- Matching uses `url.pathname.split('/'+slug)[1]`, so a path segment that repeats the slug text can mis-split.

## 4. Sidebar and nav gating rules

Data: `lib/constants/sidebar-data.ts:65-299`. There's a single `restaurant` entry, used for every business type (`dashboard-sidebar.svelte:52-54`). Filtering happens in `lib/components/global/nav-main.svelte:33-62`.

| Rule | Implementation |
|---|---|
| `allowedRoles` | Item hidden if `userRole` is set and not in the list (`nav-main.svelte:36-40`). The lists use `owner` and `restaurant_owner`. **`owner` doesn't exist on the backend**, and `franchise_owner` is absent from every list, so a franchise owner (who gets `userRole: 'franchise_owner'` from the context, `backend/src/lib/common/utils/business-membership.util.ts:192`) **loses** Cash Drawer, Menu, Customers, Coupons, Reviews, Team and Settings. |
| `requiredFeature` | Item hidden if `enabledFeatures !== null` and the feature isn't in it (`:44-48`). `[slug]` always returns an array, so an empty array hides every gated item. |
| Sub-item `requiredFeature` | Filters children, for example Team › Commission needs `appointments` (`:72-78`). |
| `requiredPlan` (only KDS, `PRO`) | Locked when the plan slug is `free` or missing (PRO), or isn't `enterprise` (ENTERPRISE) (`:89-95`). Owners (`owner`, `restaurant_owner`, or no role) see a lock, and clicking opens `UpgradePromptDialog`. Other roles have the item **hidden** (`:56-60`). The plan comes from the context's owner subscription (`dashboard-sidebar.svelte:43-46`). |
| Catalog vocabulary | The `menu` item is retitled, re-pathed (`/services` for service verticals) and re-gated on `catalogFeatureSlug` (`dashboard-sidebar.svelte:70-80`). |

Sidebar entries and their gates:

| Item | Feature | Roles |
|---|---|---|
| Dashboard (Overview, Analytics, Reports) | — | all |
| Assistant | **none** (the route needs `ai-assistant`) | all |
| POS (New Order, Transactions) | — | all |
| Cash Drawer | — | owner, restaurant_owner, manager, staff |
| Menu / Services / Catalog | `menu` or `services` | owner, restaurant_owner, manager |
| Appointments (Diary, Chairs & rooms) | `appointments` | all |
| Orders | — | all |
| Kitchen Display (Orders Queue, Hall Display) | `kds`, plan PRO | all |
| Tables | `tables` | all |
| Customers | — | owner, restaurant_owner, manager, staff |
| Coupons, Reviews | `orders` | owner, restaurant_owner, manager |
| Inventory (Stock, Suppliers) | `inventory` | all. **Suppliers 404s**: there's no backend suppliers controller, see [api-client.md](api-client.md). |
| Expenses | `expenses` | all |
| Team (Members, Schedule, Commission[`appointments`]) | `team` | owner, restaurant_owner, manager |
| Settings | — | owner, restaurant_owner |

Mobile bottom nav (`lib/components/global/bottom-nav.svelte`):
- Primary tabs depend on role. Managers and owners (`['owner','restaurant_owner','manager']`, `:57`) get Dashboard, POS, Orders, Search, More. Everyone else gets POS, Orders, Search, KDS[`kds`], More (`:61-75`).
- The "More" drawer groups (`:98-170`) mirror the sidebar, with drift. Cash Drawer has no role filter (`:153`), so a viewer sees it. Assistant and Appointments › Resources are missing. KDS skips the plan lock. Analytics and Reports are restricted to managers here but not in the sidebar.
- The nav is hidden on `/pos/new-order` (`:206`).

Account sidebar (`user-dashboard-sidebar.svelte:29-73`): Overview, My Businesses, Franchises, Billing, Account Settings, Notifications, Security. There's no gating.
Admin sidebar: `components/admin/admin-sidebar.svelte`. The guard is the layout's `super_admin` check.
Franchise section nav (`franchise-nav.svelte`): Overview, Locations, Team, Analytics, Audit Trail, Settings. There's no role gating, so the backend decides.

## 5. Search / command palette

| Aspect | Behaviour |
|---|---|
| Mount | `GlobalSearch` in the business sidebar, when `businessId` is set (`dashboard-sidebar.svelte:111-115`), and from the bottom-nav Search tab. |
| Open | Cmd/Ctrl+K toggles it from anywhere (`components/search/command-search.svelte:80-92`). Each mounted instance registers its own window listener. |
| Query | Debounced 200 ms (`command-search.svelte:95-104`). At least 2 characters (`global-search.svelte:93`). Calls `GET /business/:id/search?q=` (`lib/api/search.ts#globalSearch`, `:20-33`, called from `components/search/global-search.svelte:101`), which goes through the 30 s GET cache. |
| Result types | `order`, `menu_item`, `team_member`, `table`, `expense`, `inventory`. The link is `basePath + result.url`. |
| Recent searches | The last 5 queries are stored in sessionStorage under `search-recent-<businessId>`. |
| Errors | Silently shows no results. |

## 6. Keyboard shortcuts

`lib/utils/keyboard-shortcuts.ts:8-36`: `createShortcutHandler(list)` ignores keys while focus is in an INPUT, TEXTAREA, SELECT or contenteditable element. `modifier: 'ctrl'` also accepts Meta. A match calls `preventDefault`.

| Where | Keys |
|---|---|
| POS new order (`pos/new-order/+page.svelte:~1110-1140`) | F1 show shortcuts (`ShortcutHelpDialog`), F2 focus search, F3 cycle tab, F5 clear cart |
| Assistant (`assistant/+layout.svelte:52-70`) | `n` new conversation, `e` export, `/` focus conversation search |
| Global | Cmd/Ctrl+K search (§5) |

## 7. Other global UI behaviours

| Component | Behaviour |
|---|---|
| `swipe-sidebar.svelte` | A right swipe that starts within 30 px of the left edge (dx > 80, dy < 50) opens the mobile sidebar. |
| `business-switcher.svelte` | See [business-context.md](business-context.md). |
| `nav-user.svelte` | Theme toggle, locale switch, logout. See [auth-and-session.md](auth-and-session.md). |
| `read-only-banner.svelte` | Shown when role is `viewer` or `accountant`. |
| Banners | Announcements, subscription warnings and impersonation, see [errors.md](errors.md) and [auth-and-session.md](auth-and-session.md). |

## 8. Maintenance page (`routes/maintenance/+page.svelte`)

Polls every 30 s with `fetch('/api')`. That's a **relative** URL, not `PUBLIC_API_BASE/ping`, so in production it hits the frontend origin, never returns ok, and the page never self-recovers. On ok it does `location.href = '/dashboard'`. A client-side 503 with `{maintenance: true}` from any API call also sends the user here ([api-client.md](api-client.md)).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../design-refs/README.md)): [R01](../../design-refs/R01-shell-sidebar-transactions-table.png) · [R05](../../design-refs/R05-mobile-bottom-nav-pill.png) · [R06](../../design-refs/R06-mobile-menu-sheet.png) · [R08](../../design-refs/R08-pos-dashboard-kpis-low-stock.jpg) · [R12](../../design-refs/R12-dashboard-team-time-tracker.png) · [R14](../../design-refs/R14-quick-start-locked-dashboard.png)

- **Sidebar (R01):** grouped sections like R01's "Main menu / Tools", but built from the one capability-filtered nav list (00 `FND-FR-14`). A group with no permitted item disappears; plan-locked items show a lock for owners and are hidden for everyone else. The assistant entry shows only when `ai-assistant` is enabled and the role may use it.
- **Top bar (R01, R08):** global search with the Cmd/Ctrl+K hint opens the one command palette (`GET /business/:id/search`). R01's context selector is the business switcher. R08's "As a cashier" becomes the caller's role from the business context (`userRole`), so on a shared device staff can see who is signed in and with which role.
- **Sidebar footer (R14, R01):** business switcher with business name and the caller's role (00 `FND-FR-08`, BE-34), a support link (`PUBLIC_SUPPORT_EMAIL`), and for owners a plan card. The card shows the plan name and any `past_due`, scheduled-cancel or feature-grace end date, and links to `/dashboard/billing` (`GLOBAL-APP-SHELL-SA-03`). Drop R01's "plan ends in 10 days, Renew": trials aren't implemented.
- **Mobile (R05, R06):** a bottom nav of at most 4 slots, the last one being More, with slots picked per role from the capability map (STAFF: POS, Orders, Tables, More; MANAGER: Dashboard, Orders, POS, More). Today's 5-slot bar with a Search tab shrinks to 4; search stays in the top bar. More opens a full-height sheet with the user identity, the business switcher and the full nav, grouped as on desktop.
- **Counts on nav items (R06, R12):** only counts the API returns (`GLOBAL-APP-SHELL-SA-04`). Never count a paged list in the browser.
- **Don't copy:** R12's "Download our mobile app" card and R01's right-rail widgets. Those belong to individual pages, not the shell.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-APP-SHELL-MF-01` | P0 | Anonymous allowlist is 3 prefixes; `/display/[slug]`, `/delivery/track/[token]`, `/waitlist/track/[token]`, `/contact`, `/blog`, `/privacy`, `/terms`, `/integrations` all 307 to `/login` | Explicit anonymous allowlist (or per-route `public` flag) covering every `(public)`, `(order)`, `order-online` and `/maintenance` route. Customer routes never consult the staff session. | `hooks.server.ts:61-67` |
| `GLOBAL-APP-SHELL-MF-02` | P0 | Customer guards and staff guards share the staff redirect model | `order-online/*` guards redirect to the storefront sign-in, never `/login` | `order-online/[slug]/account/+layout.server.ts:25-27` |
| `GLOBAL-APP-SHELL-MF-03` | P1 | Feature gate skipped when `enabledFeatures` is empty; `/delivery`, `/settings/loyalty`, `/coupons`, `/reviews` missing from `ROUTE_FEATURE_MAP` | Gate every route from the shared capability map; empty list means nothing enabled | `[slug]/+layout.server.ts:18-50,74` |
| `GLOBAL-APP-SHELL-MF-04` | P1 | `[business]` URL param is not compared with `business.type` | Redirect to the canonical `/{business.type}/{slug}` | `[slug]/+layout.server.ts:57-59` |
| `GLOBAL-APP-SHELL-MF-05` | P1 | Context failure collapses `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, 404 and network errors into `?error=business-unavailable` | Distinct suspended, deleted, no-access and retryable states from `err.data.code` | `[slug]/+layout.server.ts:102-113` |
| `GLOBAL-APP-SHELL-MF-06` | P1 | `(auth)` layout redirects signed-in users even during maintenance, contradicting hooks | One rule: during maintenance signed-in non-admins may stay on auth pages | `(auth)/+layout.server.ts:7-13` |
| `GLOBAL-APP-SHELL-MF-07` | P1 | `/franchise*` omits `returnTo`; admin and dashboard drop the query string | Every guard passes a validated relative `returnTo` (path and query) | `franchise/+layout.server.ts:9` |
| `GLOBAL-APP-SHELL-MF-08` | P1 | Maintenance page probes relative `/api`, so it never recovers in production | Probe `${API_BASE}/ping` (non-503 = up) with backoff | `maintenance/+page.svelte:12` |
| `GLOBAL-APP-SHELL-MF-09` | P1 | An API outage in `getSession` looks like "logged out" and redirects to `/login` | Distinguish network/5xx from "no session" and show a retryable error | `auth.server.ts:17-44` |
| `GLOBAL-APP-SHELL-MF-10` | P1 | Sidebar and bottom-nav drift: invented `owner`, no `franchise_owner`, Cash Drawer visible to viewers in bottom nav, Assistant ungated | Both navs built from the capability map with identical rules | `sidebar-data.ts`; `bottom-nav.svelte:153` |
| `GLOBAL-APP-SHELL-MF-11` | P2 | Each `GlobalSearch` instance registers its own Cmd/Ctrl+K listener; search errors are silent | One shortcut registry; search shows an error state | `command-search.svelte:80-92` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-APP-SHELL-SA-01` | P1 | Search results fetched without the shared cache, with 403/feature errors surfaced | existing `GET /business/:id/search` | §5 |
| `GLOBAL-APP-SHELL-SA-02` | P2 | `?feature_disabled=` toast shows the feature label, not the slug | existing registry labels | `[slug]/+layout.svelte:13-24` |
| `GLOBAL-APP-SHELL-SA-03` | P1 | Plan state in the shell for owners: plan badge, plus a sidebar-footer card for `past_due` (portal link), scheduled cancel (date) and feature grace (end date), each linking to billing. Hidden for non-owners. | existing: `GET /subscription/business/:businessId` (owner's plan, `status`, `cancelAtPeriodEnd`, `currentPeriodEnd`) and `GET /business/:businessId/features` (`graceActive`, `graceExpiresAt`) | design-refs R01, R14 |
| `GLOBAL-APP-SHELL-SA-04` | P2 | Server-provided counts on nav items that need attention, in the sidebar and the More sheet: orders pending approval, active deliveries, waitlist. | needs backend work: a nav-counts endpoint, or a `pendingApproval` count in `GET /business/:businessId/orders/stats` (it has none today). `GET …/delivery/active` and `GET …/waitlist/active` return lists, not counts. | design-refs R06, R12 |
