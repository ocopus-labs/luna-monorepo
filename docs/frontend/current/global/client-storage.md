# Client state and storage

Paths are relative to `frontend/src/`.

## 1. Stores and runes modules

| Module | Kind | State | Lifetime | Coupling |
|---|---|---|---|---|
| `lib/api/client.ts` GET cache | module `Map` | URL → `{data, expiry}`, 30 s, 200 entries ([api-client.md](api-client.md) §3) | tab, until reload or `clearApiCache` | framework-agnostic (uses `$app/environment` for `browser`) |
| `lib/stores/pos-cache.ts` | `svelte/store` writables | `menuCache` and `tablesCache` (`{data, businessId, timestamp}`), 5 min TTL (`:21`). `getCachedMenu` falls back to the IndexedDB snapshot on network error and writes a snapshot on success (`:40-56`). `getCachedTables` has no IndexedDB fallback (`:62-69`). | tab | Svelte store (trivially portable) |
| `lib/stores/agent.svelte.ts` | class with `$state` runes, singleton `agent` (`:726`) | readiness, currency and timezone (defaults INR and UTC), sessions and their pagination, per-session `Chat` instances (`@ai-sdk/svelte`), cursors, search query, panel open/session, pending prompt, provider, feedback, usage, edit and export flags (`:63-129`). `bind(businessId)` resets everything when the business changes (`:142-165`). | tab, shared by the `/assistant` page and the `JayPanel` mounted in `[slug]/+layout.svelte` | **Svelte-coupled** (runes, `@ai-sdk/svelte`) |
| `lib/i18n.svelte.ts` | `$state` locale and `$derived` messages | `locale.current` (`en` or `hi`), `t()`, `setLocale()` ([formatting.md](formatting.md) §6) | tab, persisted to `app:locale` | Svelte-coupled |
| `lib/hooks/is-mobile.svelte.ts` | `IsMobile extends MediaQuery` | `max-width: 767px` | component | Svelte-coupled (`svelte/reactivity`) |
| `lib/socket.ts` | module singleton | the Socket.IO client ([realtime.md](realtime.md)) | tab | agnostic |
| `lib/utils/offline-sync.ts` | module flag | `isSyncing` (one global flag, not per business) | tab | agnostic (calls `svelte-sonner` toast) |
| `lib/auth.ts` / `lib/customer-auth.ts` | Better Auth `useSession` atoms (nanostores) | session | tab | `better-auth/svelte` |
| Layout data (`$page.data`) | SvelteKit | business, businessId, userRole, subscription, enabledFeatures, businesses | navigation | SvelteKit |

There's no global UI store for things like sidebar state. Sidebar open state comes from the shadcn `Sidebar.Provider` context.

## 2. Every browser storage key

### localStorage

| Key | Owner (writer) | Shape | Lifetime / cleared |
|---|---|---|---|
| `theme` | `components/global/nav-user.svelte:~38-45`, `theme-toggle.svelte`. Also read inline in `app.html:27` to avoid a flash. | `'dark' \| 'light'` | forever |
| `app:locale` | `lib/i18n.svelte.ts:47,128` | `'en' \| 'hi'` | forever |
| `cookie-consent` | `components/global/cookie-consent.svelte:5,21` | `{essential:true, analytics:boolean, acceptedAt}`, also POSTed to `/users/consent` | forever. The banner shows while it's absent. |
| `dismissed-announcements` | `announcement-banner.svelte:12` | `string[]` announcement ids | forever (also POSTs a dismiss) |
| `dismissed-sub-warnings` | `subscription-banner.svelte:13` | `string[]` of `past-due`, `cancel-pending`, `orders-80`, `orders-95`, `team-95`… | forever. **A dismissed `past-due` never comes back for that browser.** |
| `onboarding-banner-dismissed` | `components/business-setup/resume-setup-banner.svelte:12,31` | `string[]` business ids | forever |
| `onboarding-wizard` | `routes/(protected)/business/setup/+page.svelte:52,374` | `{businessId, businessSlug, …step state}` | removed on completion |
| `tour-completed:<businessId>` | `components/pos/pos-tour.svelte:10` | flag | forever |
| `first-order:<businessId>` | `pos/new-order/+page.svelte:784` | `'true'` (one-time confetti) | forever |
| `orders:pending:desktop-view` | `orders/pending/+page.svelte:40` | view mode | forever |
| `kitchen-sound` | `kitchen-display/orders/+page.svelte` | `'true'/'false'` | forever |
| `hall-sound` | `kitchen-display/status/+page.svelte` | `'true'/'false'` | forever |
| `pref:emailNotifications`, `pref:smsNotifications`, `pref:pushNotifications` | `settings/notifications/+page.svelte:18-32` | `'true'/'false'`. **Device-local only, never sent to the server** (the file says so at `:12`). | forever |
| `online-cart:<slug>` | `order-online/[slug]/+page.svelte:70,90`; read and cleared by checkout (`checkout/+page.svelte:120`); written by reorder (`customer-auth/OrderHistoryList.svelte`) | cart line array | until order placed |
| `online-order-type:<slug>` | `order-online/[slug]/+page.svelte`, checkout | `'pickup' \| 'delivery' …` | until order placed |

### sessionStorage

| Key | Owner | Shape | Lifetime |
|---|---|---|---|
| `search-recent-<businessId>` | `components/search/global-search.svelte` | `string[]` (max 5) | tab |
| `pos-cart-<businessId>` | `pos/new-order/+page.svelte:211` | cart items | tab, cleared on order |
| `dismiss-upgrade-prompt` | `dashboard/+page.svelte` | flag | tab |
| `business-setup-progress` | only **removed** (`nav-user.svelte`, `public-header.svelte`, `business/setup`), never written | — | dead key |
| `cart:<slug>:<tableNumber>` | `(order)/order/[slug]/[tableNumber]/+page.svelte:55,70`; checkout | QR cart | tab, cleared on order |
| `business:<slug>` | QR table page `:78`; read by QR checkout `:60` | public business object | tab |
| `online-config:<slug>` | `order-online/[slug]/+page.svelte`; checkout `:132` | storefront config | tab |
| `online-pending-order-id:<slug>`, `-tracking-token:`, `-order-number:`, `-prep-time:`, `-order-cart:`, `-order-type:`, `-payment-method:` | `order-online/[slug]/checkout/+page.svelte:690-696` | strings / JSON | Recovers an order that was created but whose payment is still pending, across a gateway redirect. Cleared on completion. |
| `online-pending-razorpay:<slug>` | checkout `:702,996` | Razorpay order and payment ids for confirm-after-redirect | cleared after confirm |

### IndexedDB

| DB | Store | keyPath | Owner | Contents |
|---|---|---|---|---|
| `restaurantpro-offline` v2 (`lib/utils/offline-store.ts:12-13`) | `offline-orders` | `id` (local UUID) | POS new order (offline submit) | `OfflineOrder {id, businessId, data: CreateOrderPayload, createdAt, status: pending\|syncing\|failed, error?}` ([offline.md](offline.md)) |
| | `menu-cache` | `businessId` | `pos-cache.getCachedMenu` | last menu snapshot |
| | `tables-cache` | `businessId` | `cacheTables`/`getCachedTables` exist but **nothing calls them** | — |

### Cache Storage (service worker)

`google-fonts-cache`, `gstatic-fonts-cache`, `sveltekit-data-cache` (`__data.json`, 1 h), `api-cache` (`/api/*`, 30 min), plus the precache ([pwa-and-platform.md](pwa-and-platform.md)). Logout deletes only `api-cache`.

## 3. Hygiene problems for the rebuild

- Logout doesn't clear per-business keys, the IndexedDB data (queued orders and the menu with prices), `sveltekit-data-cache`, or the assistant store. On a shared device the next user can see the previous tenant's cached data.
- Several pieces of state are device-local but look account-level: notification preferences, banner dismissals, and the sound toggles.
- The customer cart and the pending payment are split between localStorage (cart) and sessionStorage (pending order), so a new tab loses the pending-payment recovery.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-CLIENT-STORAGE-MF-01` | P0 | IndexedDB queued orders and priced menu snapshots survive logout and cross users | Key by user and business; clear on logout after warning about unsynced orders | §3 |
| `GLOBAL-CLIENT-STORAGE-MF-02` | P1 | `sveltekit-data-cache` (1 h of user and role JSON) not cleared on logout | Clear every SW cache on logout | [pwa-and-platform.md](pwa-and-platform.md) §1 |
| `GLOBAL-CLIENT-STORAGE-MF-03` | P1 | `dismissed-sub-warnings` hides `past-due` forever | Critical banners return per billing event | `subscription-banner.svelte:13` |
| `GLOBAL-CLIENT-STORAGE-MF-04` | P1 | Online cart in localStorage but pending payment in sessionStorage, so a new tab loses recovery | Pending-order recovery keyed by server order id, recoverable in any tab | `order-online/[slug]/checkout/+page.svelte:690-702` |
| `GLOBAL-CLIENT-STORAGE-MF-05` | P2 | Notification preferences and sound toggles are device-local but look account-level | Label as device settings or store server-side | `settings/notifications/+page.svelte:12-32` |
| `GLOBAL-CLIENT-STORAGE-MF-06` | P2 | Dead keys and helpers (`business-setup-progress`, `tables-cache`) | Remove | §2 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-CLIENT-STORAGE-SA-01` | P1 | QR and online carts store lines in the order item contract shape | existing public order DTOs | `docs/frontend/prd/_inputs/order-item-contract.md` |
