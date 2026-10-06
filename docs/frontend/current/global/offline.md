# Offline

Sources: `frontend/src/lib/utils/offline-store.ts` (157 lines), `lib/utils/offline-sync.ts` (46), `lib/stores/pos-cache.ts`, `lib/components/global/offline-indicator.svelte`, `pos/new-order/+page.svelte:760-777`, and the SW config in `vite.config.ts`.

## 1. Queue model

| Aspect | Behaviour |
|---|---|
| Storage | IndexedDB `restaurantpro-offline` v2, store `offline-orders`, keyPath `id` (`offline-store.ts:12-46`) |
| Record | `{ id: crypto.randomUUID(), businessId, data: CreateOrderPayload, createdAt, status: 'pending' }` (`offline-store.ts:15-22`; `new-order/+page.svelte:762-768`) |
| Statuses | `pending \| syncing \| failed` are declared, but **only `pending` is ever written**. `getPendingOrders` excludes `syncing` (`offline-store.ts:~75`), and nothing sets `syncing` or `failed` or records `error`. |
| What's queued | Only **order creation**, and only when `navigator.onLine === false` at submit (`new-order/+page.svelte:761`). A request that fails while the browser thinks it's online is reported as an error and isn't queued. |
| Not queued | Payments (cash or any method), table-session start, status changes, item edits, KDS actions, customer creation, and every other mutation. A queued order is created later **unpaid**, and any tab or table session isn't started. |
| UI on queue | Toast "Order saved offline — will sync when connected". The cart, customer and loyalty discount are cleared (`:769-776`). There's no receipt and no order number. |
| Client totals | None are stored. The server prices the payload at replay time, which matches the "server re-prices" rule. Prices can therefore change between capture and sync, and nobody is told. |

## 2. What works offline

| Capability | Mechanism | Limits |
|---|---|---|
| POS menu | `pos-cache.getCachedMenu` → network, falling back to the IndexedDB `menu-cache` snapshot (`pos-cache.ts:40-56`). The snapshot is refreshed on each successful fetch. | A business that has never loaded POS online has no snapshot ("Menu unavailable offline"). |
| POS tables | Memory cache only (5 min). The IndexedDB `tables-cache` helpers exist but have no caller. | Lost on reload |
| Navigating between pages | SW `NetworkFirst` on `__data.json` (1 h, 5 s timeout) and on `/api/*` (30 min, 10 s timeout) can serve cached responses | Only pages already visited. Navigations themselves aren't cached (`navigateFallback: null`), so a cold offline reload fails. |
| Creating orders | Queued (§1) | — |
| Everything else | Fails with network-error toasts (`userFriendlyError` maps "failed to fetch") | — |

## 3. Replay

| Aspect | Behaviour |
|---|---|
| Trigger | The `window` `online` event inside `OfflineIndicator`, which is mounted in `[slug]/+layout.svelte:35` with the current `businessId` (`offline-indicator.svelte:20-23,29-33`). There's no replay on app start, on focus, or from a background SW sync. Orders queued for business A only replay while a page of business A is open when connectivity returns. |
| Process | `syncOfflineOrders(businessId)` processes orders one at a time in store order: `createOrder` then `removeOfflineOrder` (`offline-sync.ts:22-31`). |
| Guard | A module-level `isSyncing` flag, global rather than per business (`:9-15`). |
| Feedback | Toasts "N offline orders synced" and "N orders failed to sync" (`:33-38`). A pending count is shown in the offline banner. |

## 4. Conflict and failure handling

| Case | Current behaviour |
|---|---|
| Server rejects (validation, item unavailable, feature disabled, 403) | Counted as failed, logged, and **left `pending`**. It retries on every future `online` event forever, with no surfaced reason and no way to edit or discard it. |
| Session expired at replay | `createOrder` gets a 401, and the client redirects to `/login` mid-loop ([api-client.md](api-client.md) §4). |
| Duplicate risk | **No idempotency key.** If `createOrder` succeeds and `removeOfflineOrder` fails, or the tab closes in between, the order is created again on the next replay. The local `id` is never sent to the server. |
| Table already occupied, or the price changed | Not detected. The server decides and the UI isn't told. |
| Multiple tabs | Each tab's `isSyncing` is independent, so two tabs can replay the same records at once and create duplicates. |
| Logout | The queue and the menu snapshot persist across users ([client-storage.md](client-storage.md) §3). |

Rebuild needs: a client-generated idempotency key per queued order, an explicit failed state with the reason and edit/discard actions, a cross-tab lock, replay independent of the current route, and offline capture of payment intent.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-OFFLINE-MF-01` | P0 | No idempotency key: replay after a lost delete, or two tabs replaying, creates duplicate orders | Client UUID sent as the idempotency key, server dedupes, cross-tab lock | §4 |
| `GLOBAL-OFFLINE-MF-02` | P0 | Rejected orders stay `pending` forever with no reason | A `failed` state with the reason and edit and discard actions | `offline-sync.ts:22-31` |
| `GLOBAL-OFFLINE-MF-03` | P1 | A 401 during replay redirects mid-loop | Pause replay, keep the queue, resume after sign-in | §4 |
| `GLOBAL-OFFLINE-MF-04` | P1 | Replay runs only while a page of the same business is open | Replay on app start and focus for every business the user can access | `offline-indicator.svelte:20-33` |
| `GLOBAL-OFFLINE-MF-05` | P1 | Queue persists across users | See `GLOBAL-CLIENT-STORAGE-MF-01` | §4 |
| `GLOBAL-OFFLINE-MF-06` | P1 | Server re-pricing between capture and replay is not surfaced | Show the re-priced total after replay | §1 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-OFFLINE-SA-01` | P0 | Server-side idempotency on `POST /business/:id/orders` | needs backend work | §4 |
| `GLOBAL-OFFLINE-SA-02` | P1 | Offline capture of cash payment intent, applied after create | existing `CreatePaymentDto.idempotencyKey` | §1 |
