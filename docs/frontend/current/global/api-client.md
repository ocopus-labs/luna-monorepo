# API client

Source: `frontend/src/lib/api/client.ts` (218 lines). Every typed module in `lib/api/*.ts` goes through it, except the raw-fetch bypasses in §5.

## 1. Base URL and request shape

| Aspect | Behaviour | Line |
|---|---|---|
| Base | `env.PUBLIC_API_BASE \|\| '/api/v1'`. Endpoints are relative to it (`/business/...`). Absolute `http…` endpoints pass through unchanged. | 132, 141 |
| Credentials | `credentials: 'include'` on every request (cookie session) | 152-156 |
| Headers | `Content-Type: application/json` always, even on GET and DELETE. Custom headers are merged. | 147-150 |
| Body | `JSON.stringify(body)` when present. There's no FormData support: uploads go as base64 JSON, for example `updateBusinessLogo` (`business.ts:64-70`). | 158-160 |
| Methods | `get`, `post`, `patch`, `put`, `delete` | 173-205 |
| Timeout, abort, retry | **None.** There's no `AbortSignal` default, no retry and no backoff. Gateway-payment retry is a rebuild requirement (README). | — |
| Idempotency keys | None are sent | — |

## 2. `createApiClient` vs `getApiClient`

| Function | Use | Cache |
|---|---|---|
| `createApiClient({ fetch })` | Inside `load` functions, with SvelteKit's `fetch` (SSR-safe, cookies forwarded by `handleFetch`) | **Off.** The cache is used only when `browser && !options.fetch` (`:134`). |
| `createApiClient()` / `getApiClient()` | In components. `getApiClient` is a lazily created singleton (`:209-216`). | **On** |

Convention in every module: `const api = options?.fetch ? createApiClient({fetch}) : getApiClient()`. So a function called from a load bypasses the cache, and the same function called from a component uses it.

## 3. Client GET cache

| Property | Value | Line |
|---|---|---|
| Store | Module-level `Map<url, {data, expiry}>`, shared by every component in the tab | 73 |
| TTL | 30 s fixed. The `ttlMs` parameter is never passed. | 74, 86 |
| Key | Full URL, including the query string. Headers are ignored. | 141-143 |
| Size cap | 200 entries. Evicts the oldest inserted, FIFO and not LRU, only after insert. | 89-92 |
| Writes | **Mutations never invalidate the cache.** Only explicit `clearApiCache(pattern?)` does. `pattern` is a substring match on the URL. | 100-108 |
| Callers of `clearApiCache` | 22 call sites (for example the 401 handler and logout, `nav-user.svelte:66`) | — |

Consequences, confirmed in the page docs:
- **Pollers are defeated.** Order tracking (10 s, `(order)/order/track/[trackingToken]/+page.svelte`), the display board (10 s), waitlist tracking (15 s) and the subscription result page all call cached getters, so they see new data at most every 30 s.
- **The display board's realtime refetch is defeated.** On `display:changed` the board calls `getDisplayQueue(slug)` (`(public)/display/[slug]/+page.svelte:219-224`) and usually receives the cached copy.
- **Post-save reloads show stale data** whenever a component re-calls a getter after a mutation instead of going through `invalidate()` and the load's `fetch`.
- `invalidate('app:orders')` (12 calls: orders pending, completed and history, both KDS pages) and `invalidate('app:deliveries')` (`delivery/active/+page.svelte:84`) only re-run loads that registered the key. `depends('app:orders')` exists only in the two KDS `+page.ts` files, and `app:deliveries` is never registered. **On the orders and delivery pages these calls do nothing.**
- The rebuild requirement (README; `docs/api-audit/09-frontend-contract.md` FE §4): pollers must not use a shared GET cache.

## 4. Response and error handling (`handleResponse`, `:23-52`)

| Case | Behaviour |
|---|---|
| 2xx with a body | `response.json()` |
| 204 or `content-length: 0` | `undefined` (`:48-50`) |
| 503 with `body.maintenance` (browser) | `location.href = '/maintenance'`, then throws `ApiError(503)` (`:28-31`) |
| 401 (browser) | `clearApiCache()`, then `location.href = /login?returnTo=…&reason=session-expired` (`:34-38`). This also fires for **customer** endpoints ([auth-and-session.md](auth-and-session.md) §3). It still throws. |
| Other non-2xx | `throw new ApiError(status, message, body)` |
| Non-JSON error body | `{ message: 'Request failed' }` |

`ApiError` (`:12-21`): `statusCode: number`, `message: string`, `data?: unknown` (the parsed error body, which contains `code`). `errorMessage()` (`:61-69`) joins a `message: string[]` (the `AllExceptionsFilter` shape) with `'; '`.

Error codes live in `err.data.code`. Only the assistant store reads them (`stores/agent.svelte.ts:707-711`), plus two checks in online checkout. Everything else goes through `userFriendlyError` ([errors.md](errors.md)), which replaces the server message with a generic one for 400, 401, 403, 404, 409, 429, 500, 502 and 503.

**403s inside `Promise.all` become empty data.** Loads commonly do `getX(...).catch(() => ({ items: [] }))`. Examples: `cash-drawer/+page.ts:9-10`, `delivery/active/+page.ts:11`, `dashboard/+layout.server.ts:21-25`, `franchise/+layout.server.ts:15-23`. A permission or feature 403 then renders as "no data" instead of as a boundary.

## 5. Raw-fetch bypasses (no client, no 401 or 503 handling)

| Function | URL used | Status |
|---|---|---|
| `exportOrders` `order.ts:455` | `/api/business/:id/orders/export` | **broken**: relative and missing `/v1`. In production it hits the frontend origin. In dev the Vite `/api` proxy forwards it without `/v1`, so it 404s. |
| `exportPayments` `payment.ts:355` | `/api/business/:id/payments/export` | broken (same) |
| `exportCustomers` `customer.ts:183` | `/api/business/:id/customers/export` | broken |
| `exportExpenses` `expense.ts:303` | `/api/business/:id/expenses/export` | broken |
| `exportInventory` `inventory.ts:371` | `/api/business/:id/inventory/export` | broken |
| `exportTaxReport` (csv) `tax.ts:247` | `/api/business/:id/tax/export` | broken |
| `exportTeamMembers` `team.ts:234` | `/api/business/:id/team/export` | broken |
| `exportAdmin{Users,Businesses,Subscriptions,AuditLogs}` `admin.ts:658-709` | `/api/admin/*/export` | broken |
| `downloadAccountingExport` `accounting.ts:65` | `/api/v1/business/:id/accounting/exports/:id/download` | Relative. It works only when the frontend proxies `/api` (dev) or is same-origin with the API. |
| Cookie consent `components/global/cookie-consent.svelte:23` | `/api/v1/users/consent` | relative (same caveat) |
| Maintenance probe `routes/maintenance/+page.svelte:12` | `/api` | wrong endpoint, never ok in production |
| Thermal receipt `components/pos/ReceiptDialog.svelte:213-218` | `${PUBLIC_API_BASE}/business/:id/orders/:id/thermal-receipt` | correct base |
| Agent stream URL `api/agent.ts:247` | `${PUBLIC_API_BASE}/business/:id/agent/...` (consumed by `@ai-sdk/svelte` `Chat`) | correct base |
| Session fetches `lib/auth.server.ts:21`, `order-online/[slug]/account/+layout.server.ts:15` | `{origin}/api/auth`, `/api/customer-auth` | correct |
| Online checkout config `order-online/[slug]/checkout/+page.server.ts:7` | `${base}/order-online/:slug/config` | uses base |

Rule for the rebuild: every URL is built from the API base, and blob downloads go through the shared client so 401 and 503 handling applies.

## 6. Module table

The function count is the number of `export function` declarations. Controllers were matched by extracting every literal endpoint and matching it against `docs/api-audit/routes.json` (generated before the audit fixes, so it's stale for `orders/quote` and `payments/self-reports/*`, which do exist in `order.controller.ts` and `payment.controller.ts`). Unmatched endpoints were then re-checked against the backend source.

| Module | Fns | Base path(s) | Backend controller(s) | Notes |
|---|---|---|---|---|
| account-dashboard | 3 | `/account/businesses` | AccountController | |
| accounting | 3 | `/business/:id/accounting` | AccountingController | download is raw fetch |
| admin | 57 | `/admin/*` | AdminController, AdminAnnouncementController | ban and unban exist (`admin.controller.ts:836,851`); 4 broken exports |
| agent | 10 | `/business/:id/agent` | AgentController | `agent.mock.ts` when `PUBLIC_AGENT_MOCK` is set |
| ai | 6 | `/admin/ai` | AiAdminController | |
| analytics | 12 | `/business/:id/analytics`, `/analytics/predictions/*` | AnalyticsController, PredictionController | |
| announcement | 2 | `/announcements/active`, `/:id/dismiss` | UserAnnouncementController | |
| api-keys | 5 | `/business/:id/api-keys` | ApiKeyController (`mcp/api-key.controller.ts`) | |
| appointment | 7 | `/business/:id/appointments` | AppointmentController | |
| business | 9 | `/business`, `/business/types`, `/business/slug/:slug/context`, `/business/:id{,/logo,/settings}` | BusinessController | |
| campaign | 6 | `/business/:id/campaigns` | CampaignController | |
| cash-drawer | 5 | `/business/:id/cash-drawer` | CashDrawerController | |
| commission | 3 | `/business/:id/commissions` | CommissionController | |
| coupon | 4 | `/business/:id/coupons` | CouponController | |
| customer-me | 11 | `/customer-auth/me/*` | CustomerMeController | customer session; a 401 sends the shopper to staff login |
| customer-order | 10 | `/public/order/*`, `/business/:id/ordering` | CustomerOrderController | |
| customer | 10 | `/business/:id/customers` | CustomerController | export broken |
| dashboard | 6 | `/business/:id/orders/analytics/*`, `/payments` | OrderController, PaymentController | |
| delivery | 10 | `/business/:id/delivery`, `/delivery/track/:token` | DeliveryController, DeliveryTrackingController | |
| display | 1 | `/display/:slug/queue` | DisplayController | cached, see §3 |
| expense | 16 | `/business/:id/expenses` | ExpenseController | export broken |
| features | 3 | `/business/:id/features` | BusinessController | |
| franchise | 20 | `/franchise`, `/franchise/:id/{businesses,staff,analytics,audit-trail,settings}` | FranchiseController | |
| inventory | 20 | `/business/:id/inventory`, **`/business/:id/suppliers`** | InventoryController | **The 5 supplier functions have no backend: no suppliers controller exists, so every call 404s.** Export broken. |
| kitchen-station | 5 | `/business/:id/kitchen-stations` | KitchenStationController | |
| loyalty | 14 | `/business/:id/loyalty` | LoyaltyController | |
| menu | 34 | `/business/:id/menu` | MenuController | |
| notification | 3 | `/business/:id/notifications{,/device-token}` | NotificationController | **`removeDeviceToken` sends `DELETE …/device-token/:token`, but the backend route is `DELETE …/device-token` with the token in the body** (`notification.controller.ts:46-58`), so it 404s. None of the 3 functions has a caller in the UI. |
| onboarding | 3 | `/business/:id/onboarding`, `/onboarding/incomplete` | OnboardingController, OnboardingSummaryController | |
| online-order | 7 | `/order-online/:slug/*` | OnlineOrderController | public |
| online-ordering | 2 | `/business/:id/online-ordering` | OnlineOrderController | |
| order | 24 | `/business/:id/orders` (incl. `/quote`) | OrderController | export broken |
| payment-credentials | 4 | `/business/:id/payment-credentials` | PaymentCredentialsController | |
| payment | 14 | `/business/:id/payments` (incl. `/self-reports/:id/{confirm,reject}`) | PaymentController | export broken |
| purchase-order | 8 | `/business/:id/purchase-orders` | PurchaseOrderController | |
| qr | 6 | `/business/:id/qr` | QrController | |
| razorpay | 2 | `/business/:id/razorpay` | RazorpayController | |
| receipt | 2 | `/business/:id/orders/:id/…` | ReceiptDeliveryController | |
| report-builder | 7 | `/business/:id/analytics/…` | ReportBuilderController | |
| resource | 4 | `/business/:id/resources` | ResourceController | |
| reviews | 5 | `/business/:id/reviews`, `/order-online/:slug/{reviews,me,items}` | ReviewController | |
| schedule | 11 | `/business/:id/schedule` | ScheduleController | |
| search | 1 | `/business/:id/search` | SearchController | |
| segment | 6 | `/business/:id/customers/segments…` | CustomerController, SegmentController | |
| stripe | 2 | `/business/:id/stripe…`, payments | StripeController, PaymentController | |
| subscription | 9 | `/subscription/{me,plans,usage,portal}` | SubscriptionController | |
| table | 22 | `/business/:id/tables`, `/reservations` | TableController, ReservationController | |
| tax | 9 | `/business/:id/tax` | TaxController, EinvoiceController | csv export broken |
| team | 18 | `/business/:id/team` | TeamController | export broken |
| user | 2 | `/users/me/preferences` | AuthController | |
| waitlist | 7 | `/business/:id/waitlist`, `/waitlist/track/:token` | WaitlistController, WaitlistTrackingController | |
| types, index | 0 | — | — | `index.ts` re-exports most modules |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-API-CLIENT-MF-01` | P0 | The client 401 handler is global, so a customer 401 sends the shopper to staff login | Staff and customer clients with separate 401 policies | `client.ts:34-38` |
| `GLOBAL-API-CLIENT-MF-02` | P0 | Exports and auth-adjacent calls use relative `/api/...` URLs (FE-01..05); the maintenance probe uses `/api` | Every URL built from the API base; blob downloads go through the shared client so 401 and 503 apply | §5 |
| `GLOBAL-API-CLIENT-MF-03` | P1 | Shared 30 s GET cache, never invalidated by mutations, used by pollers (order and waitlist tracking, display board, subscription result) | Drop the cache or make it opt-in per call; pollers and realtime refetches always bypass it | `client.ts:73-108`; FE §4 |
| `GLOBAL-API-CLIENT-MF-04` | P1 | `invalidate('app:orders')` and `invalidate('app:deliveries')` are no-ops where loads never call `depends()` | Every load declares its `depends()` keys and every mutation invalidates the keys it affects | §3 |
| `GLOBAL-API-CLIENT-MF-05` | P1 | `err.data.code` ignored outside 2 places; `.catch(() => empty)` turns a 403 into "no data" | Typed error with `code`; loads surface 403 and feature errors as boundaries | §4 |
| `GLOBAL-API-CLIENT-MF-06` | P1 | No timeout, abort or retry | Default timeout with AbortSignal; retry only idempotent calls | §1 |
| `GLOBAL-API-CLIENT-MF-07` | P1 | `Content-Type: application/json` on every request; no FormData | Header only when there is a JSON body; multipart uploads | `client.ts:147-160` |
| `GLOBAL-API-CLIENT-MF-08` | P1 | 5 supplier functions have no backend; `removeDeviceToken` URL is wrong | Remove until a backend exists; send the token in the body | §6 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-API-CLIENT-SA-01` | P0 | Idempotency key per checkout attempt (online, QR) and per offline POS order | needs backend work: order create and public checkout accept no key today (`CreatePaymentDto.idempotencyKey` exists for payments) | `backend/src/modules/payment/dto/payment.dto.ts:73` |
| `GLOBAL-API-CLIENT-SA-02` | P0 | Public quote endpoint so online and QR totals include tax and delivery fee | needs backend work (only staff `POST /business/:id/orders/quote` exists) | README |
| `GLOBAL-API-CLIENT-SA-03` | P1 | Error-code enum shared with the backend | existing codes | [errors.md](errors.md) |
