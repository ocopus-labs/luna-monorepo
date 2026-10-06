# Business context

How the tenant app works out which business it's in, what it knows about that business, and how the UI adapts to the business type. Paths are relative to `frontend/src/`.

## 1. URL shape and resolution

Tenant URLs are `/{businessType}/{businessSlug}/…` (`routes/(protected)/[business]/[slug]/`). Here `[business]` is the **type** (`restaurant`, `salon`…), not an id. Every link is built as `/${business.type}/${business.slug}/…`, for example in the switcher (`business-switcher.svelte:25`).

| Step | Where | Behaviour |
|---|---|---|
| 1 | `[business]/+layout.server.ts:4-13` | `GET /business` lists every business the user belongs to (`getUserBusinesses`). The backend includes direct `BusinessUser` memberships and businesses reachable through an active franchise membership, and excludes `deleted` (`backend/src/modules/business/business.service.ts:~291-320`). A failure returns `[]`. `depends('app:business-layout')`. |
| 2 | `[slug]/+layout.server.ts:57-59` | `[business]` must be in `VALID_BUSINESS_TYPES` (`lib/types/business.ts:19`), otherwise 307 → `/`. It is **not** checked against the business's real `type`. |
| 3 | `[slug]/+layout.server.ts:66-70` | `GET /business/slug/:slug/context` (`lib/api/business.ts:47-52`), one call. The backend (`business.controller.ts:106-126`, `business.service.ts:593-648`) resolves the role with the same resolver as `BusinessAccessGuard`. It returns 403 "not found or no access" for non-members and for blocked businesses, and caches for 5 min per user and slug, with the cache key bumped on invalidation. |
| 4 | `[slug]/+layout.server.ts:73-88` | Feature-route gate ([app-shell.md](app-shell.md) §3). |
| 5 | `[slug]/+layout.server.ts:102-113` | Any failure (403, 404, network) → 307 `/dashboard?error=business-unavailable`. The error code (`BUSINESS_SUSPENDED`, `BUSINESS_DELETED`) is discarded. |

## 2. What the context contains (page data for every tenant page)

`[slug]/+layout.server.ts:90-101`:

| Key | Source | Notes |
|---|---|---|
| `business` | Context `business` (the whole `Restaurant` row) plus `config` | Includes `id`, `name`, `slug`, `type`, `settings` (currency etc.), `timezone` (the promoted column, which is authoritative over `settings.timezone`, `lib/api/types.ts:43-50`), `enabledFeatures`, `status`, `franchiseId`. |
| `businessId` | `business.id` | Used by every `lib/api` call and by socket `join:business`. |
| `businessType` | URL param | Not the row's `type`. |
| `config` | `BUSINESS_TYPE_CONFIG[type]` (`lib/types/business.ts:49-118`) | Frontend-only presentation: `label`, `description`, `defaultMenuCategories`, `features`. Its `features` lists (for example retail `products`, any `settings`) are **not** backend feature slugs and nothing gates on them. Labels and descriptions disagree with the backend, see [domain-constants.md](domain-constants.md) §1. |
| `userRole` | Context `role` | One of `restaurant_owner`, `manager`, `staff`, `viewer`, `accountant`, or a franchise role when franchise access outranks the direct one (`franchise_owner`, or franchise `manager`/`viewer`, `backend/src/lib/common/utils/business-membership.util.ts:186-216`). Custom `permissions` are **not** returned, so the UI gates on role alone ([permissions-and-features.md](permissions-and-features.md)). |
| `subscription` | The **business owner's** active, trialing or past_due subscription with `plan` | Drives plan locks in nav-main. It's `null` when the owner has none. |
| `enabledFeatures` | `business.enabledFeatures ?? []` | Slugs from the backend feature registry. |

Invalidation: `invalidate('app:business-data')` (5 call sites, for example the settings and features pages) re-runs this load. The backend context cache is invalidated server-side on feature toggles.

## 3. The `business:${slug}` storage key

This isn't staff context. The **QR table-ordering** page writes the public business object to sessionStorage `business:<slug>` (`routes/(order)/order/[slug]/[tableNumber]/+page.svelte:77-79`), and checkout reads it back (`checkout/+page.svelte:60`). The staff app keeps no business context in storage. Everything comes from the layout load on each navigation. See [client-storage.md](client-storage.md).

## 4. Business switcher (`lib/components/global/business-switcher.svelte`)

| Aspect | Behaviour |
|---|---|
| Data | `businesses` from the `[business]` layout. `currentBusiness` = the one whose `slug` equals the URL slug (`dashboard-sidebar.svelte:95`). |
| Switch | `goto('/{type}/{slug}/dashboard')` (`:25`). There's no cache clear, but the GET cache is keyed by URL and URLs contain the businessId, so data doesn't cross businesses. `pos-cache` checks `businessId` (`stores/pos-cache.ts:29-33`). The assistant store re-binds per business (`stores/agent.svelte.ts:142-165`). |
| Grouping | Businesses are grouped under their franchise when `biz.franchiseId` matches a `franchises` prop (`:41-80`). **`dashboard-sidebar.svelte:108` never passes `franchises`, so every business shows as "independent".** |
| Other actions | Add business → `/business/setup`. All businesses → `/dashboard`. |

## 5. Business-type adaptations

| Mechanism | File | Rule |
|---|---|---|
| Service verticals | `lib/utils/catalog.ts:14-18` | `salon`, `spa`, `clinic` |
| Catalog feature slug | `catalog.ts:28-30` | `services` for service verticals, otherwise `menu`. Used by the route gate, the sidebar and the bottom nav. |
| Catalog vocabulary | `catalog.ts:46-58` | service → Services/Services/Service; retail → Catalog/Products/Product; gym → Products/Products/Product; everything else → Menu/Items/Item. Must match the backend `menu` feature `labels` in `feature-registry.ts`. |
| Catalog URL | `catalog.ts:64-67`, `[slug]/services/+page.ts` | `/services` is a 307 alias to `/menu/items` (the same pages and API). |
| Sidebar data | `constants/sidebar-data.ts:65` | One `restaurant` nav set is used for every type. Type-specific entries such as Appointments only appear through feature gating. |
| Resource labels | backend `lib/auth/business-adapter.ts` | Used by the team permissions screen. The frontend has no copy. |
| Pages that branch on type | ~4 files use `catalogVocabulary`/`isServiceVertical`. Dashboard and menu read `data.config` (`dashboard/+page.svelte:31`, `menu/items/+page.svelte:56`). | — |

## 6. Multi-business and franchise access

| Case | Behaviour |
|---|---|
| A user in several businesses | Any of them can be opened by URL. The context is per-slug. The layout always reloads on slug change. |
| Franchise owner or staff | Franchise businesses appear in `GET /business`, and the context resolves the franchise role. UI gating then drops a franchise owner from most sidebar items (`allowedRoles` has no `franchise_owner`, [app-shell.md](app-shell.md) §4). |
| Franchise console | `/franchise/[franchiseSlug]` → `getFranchiseBySlug` → `{franchise, userRole}` (`franchise/[franchiseSlug]/+layout.server.ts`). It's separate from the business context. |
| Super admin | Not a member, so the context returns 403 and the user is redirected to `/dashboard?error=business-unavailable`. Admins reach businesses through impersonation. |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-BUSINESS-CONTEXT-MF-01` | P1 | Context returns no custom `permissions`, so the UI gates on role alone | Context returns effective permissions and `franchiseAccess`; the UI gates on them | `business.service.ts:593-648` |
| `GLOBAL-BUSINESS-CONTEXT-MF-02` | P1 | URL `[business]` used as `businessType` instead of the row `type` | Use `business.type`; redirect mismatched URLs | `[slug]/+layout.server.ts:57-59` |
| `GLOBAL-BUSINESS-CONTEXT-MF-03` | P1 | `BUSINESS_SUSPENDED` and `BUSINESS_DELETED` discarded | Dedicated suspended and deleted screens | `[slug]/+layout.server.ts:102-113` |
| `GLOBAL-BUSINESS-CONTEXT-MF-04` | P2 | Switcher never receives `franchises`, so every business shows as independent | Group by franchise | `dashboard-sidebar.svelte:108` |
| `GLOBAL-BUSINESS-CONTEXT-MF-05` | P2 | QR flow passes the public business object through sessionStorage `business:<slug>` | Checkout reloads the public business by slug | `(order)/order/[slug]/[tableNumber]/+page.svelte:77-79` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-BUSINESS-CONTEXT-SA-01` | P1 | Context exposes an impersonation flag and effective capabilities | needs backend work (new fields on `GET /business/slug/:slug/context`) | `GLOBAL-AUTH-AND-SESSION-MF-04` |
