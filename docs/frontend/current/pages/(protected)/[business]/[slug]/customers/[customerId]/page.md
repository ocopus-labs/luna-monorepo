# Customer detail

- **Route:** `/[business]/[slug]/customers/[customerId]` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/customers/[customerId]/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / customers

## Purpose
View one customer's profile, order summary, recent order history and loyalty account. Edit the profile, adjust points manually and generate a referral code.

## Access
- **Who:** staff session. Customer endpoints: `CUSTOMER_PII_ROLES` (SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF). Loyalty endpoints need feature `loyalty`. `GET /loyalty/settings`, `POST …/adjust` and `POST /loyalty/referrals` are MANAGER+. Account, transactions and tier reads have no role override.
- **UI gating:** none on roles. The loyalty card appears only if `loyaltySettings.enabled` **and** the account loaded. Settings are MANAGER+, so STAFF never see the loyalty card.
- **Redirects and guards:** none. Any failure (404, 403, cross-tenant id) renders "Customer not found".

## Inputs
- **Route params:** `business`, `slug`, `customerId`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business.settings.currency` (currency formatting via `currencyToRegion`/`createI18nUtils`), `business.settings.tax.enabled`.

## Data loaded
`+page.ts`, `depends('app:customer-detail')`, all in parallel with `Promise.allSettled`. The load passes SvelteKit `fetch` (no client cache).

| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/customers/:customerId/orders` (`lib/api/customer.ts#getCustomerWithOrders`) | Customer plus `orders` (latest 50, newest first) plus `orderStats {totalOrders,totalSpent,lastOrderDate}` | Decrypted PII. |
| load | `GET /business/:businessId/loyalty/customers/:customerId` (`lib/api/loyalty.ts#getLoyaltyAccount`) | points, tier, lifetimePoints | Feature `loyalty`. |
| load | `GET /business/:businessId/loyalty/customers/:customerId/transactions?limit=5` (`#getLoyaltyTransactions`) | Last 5 transactions | |
| load | `GET /business/:businessId/loyalty/settings` (`#getLoyaltySettings`) | `enabled` | MANAGER+. |
| load | `GET /business/:businessId/loyalty/accounts/:customerId/tier` (`#getLoyaltyTierProgress`) | currentTier, nextTier, pointsToNextTier | |

## Client state
- Dialogs: `showEditDialog`, `isSubmitting`, `showAdjustDialog`, `adjustAmount: number`, `adjustReason`, `isAdjusting`.
- `referralCode: string|null` (in memory only; lost on reload), `isGeneratingReferral`.
- Edit form fields: same as the list page, including `status`.
- Derived: `orders`, `progressPercent` = (lifetimePoints − currentTier.minPoints) / (nextTier.minPoints − currentTier.minPoints), clamped 0–100 (100 if there is no next tier); `hasExpiringPoints` = any of the 5 loaded `earn` transactions with `expiresAt` within 30 days; `taxEnabled`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Back | — | — | `goto(/…/customers)` | — |
| Edit profile | Name and phone non-empty | `PATCH /business/:businessId/customers/:customerId` (`#updateCustomer`) `{name, phone, email?, address?, notes?, tags[], taxId?, status}` | Toast, close, `invalidate('app:customer-detail')` | Toast (`userFriendlyError`); 409 duplicate phone |
| Adjust points | Loyalty card visible; amount ≠ 0; reason non-empty | `POST /business/:businessId/loyalty/customers/:customerId/adjust` (`#adjustLoyaltyPoints`) `{points, reason}` (negative deducts) | Toast "Points added/deducted", reload | Toast (e.g. would go negative) |
| Generate referral code | Loyalty card visible | `POST /business/:businessId/loyalty/referrals` (`#generateReferralCode`) `{customerId}` | Code shown in memory | Toast |
| Copy code | Code exists | `navigator.clipboard.writeText` | Toast | — |
| Share code | Code exists | `navigator.share` (falls back to copy) | — | Silently ignored |
| Open order row | — | — | `goto(/…/orders?orderId=:id)` | — |

## UI states
- **Not found:** `customer` null (any load failure) → "Customer not found" with a Back button.
- **Address / Tax ID / notes / tags:** each shown only when present (Tax ID also needs tax enabled).
- **Loyalty card:** hidden unless enabled and an account exists. Tier badge uses the configured tier (name and colour) or falls back to the account's `tier` string. Progress shows "N pts to go", or "Highest tier reached" if there is no next tier. Expiring-points warning. Recent transactions only if any exist.
- **Order history:** "No orders yet" or a table (number, date, type, status, payment status, `pricing.total`).

## Realtime
None. Reloads only after its own mutations.

## Validation rules
- Edit form: same as [customers](../page.md#validation-rules).
- Adjust: `points` non-zero number (integer not enforced client-side); `reason` required. The server must reject a deduction below zero, and the UI shows the message.

## Navigation
- **Reached from:** customers list (row view or top-10 table).
- **Links / goes to:** customers list. The orders page uses `?orderId=` (see below).

## Known issues and rebuild notes
- Order rows link to `/orders?orderId=…`, which the orders page ignores. Link to `orders/[orderId]` instead.
- The referral code is not loaded on page open. Every "Generate" mints a new code instead of showing the existing one. Load the existing referral, or make the call idempotent.
- STAFF can never see loyalty here (settings are MANAGER+), even though account reads allow STAFF. Decide the intended visibility, then gate deliberately rather than by accidental 403.
- `hasExpiringPoints` only scans the last 5 transactions, so it under-reports. Have the server return an expiring-points summary.
- Every failure shows as "not found". Distinguish 403, `FEATURE_DISABLED` and network errors (see [global/](../../../../../../global/) errors).
- No delete, consent or DSR actions on the detail page. PII is shown decrypted to STAFF+; nothing is masked.
- Tier badge colour comes from tenant data as an inline style (fine functionally; keep it as data in the rebuild).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CUSTOMERS-CUSTOMERID-MF-01` | P1 | Every failure (403, `FEATURE_DISABLED`, network, cross-tenant id) renders "Customer not found". | Distinguish 404, 403, feature-disabled and network errors. | `+page.ts` `allSettled` |
| `CUSTOMERS-CUSTOMERID-MF-02` | P1 | Order rows link to `/orders?orderId=…`, which the orders page ignores. | Link to `orders/[orderId]`. | Navigation |
| `CUSTOMERS-CUSTOMERID-MF-03` | P1 | Loyalty visibility is decided by an accidental 403 on `/loyalty/settings` (MANAGER+), so STAFF never see loyalty although account reads allow them. | Gate loyalty explicitly by role and feature `loyalty`. | `loyalty.controller.ts:35` |
| `CUSTOMERS-CUSTOMERID-MF-04` | P1 | Points adjust: no integer check, no double-submit guard; the server update is read-then-write, so concurrent adjusts lose points. | Integer input, disable while pending, idempotency key; show the negative-balance error. | CUS-10 |
| `CUSTOMERS-CUSTOMERID-MF-05` | P2 | "Generate referral" mints a new code on every click; the existing code is never shown. | Load the existing code; generate only if none exists. | `loyalty.controller.ts:200` |
| `CUSTOMERS-CUSTOMERID-MF-06` | P2 | Expiring-points warning scans only the last 5 transactions, and `expiresAt` is never set server-side. | Server-provided expiring summary; hide until expiry works. | CUS-22 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CUSTOMERS-CUSTOMERID-SA-01` | P1 | Delete / set-inactive from the detail page (MANAGER+). | existing endpoint (`DELETE …/customers/:customerId`) | Known issues |
| `CUSTOMERS-CUSTOMERID-SA-02` | P1 | Marketing consent state and DSR export/erase for this customer. | needs backend work | CAT-11, CUS-21 |
| `CUSTOMERS-CUSTOMERID-SA-03` | P2 | Complete a referral (`POST …/loyalty/referrals/:code/complete`, MANAGER+). `lib/api/loyalty.ts#processReferral` exists but nothing calls it. | existing endpoint | coverage |
| `CUSTOMERS-CUSTOMERID-SA-04` | P2 | Full, paged loyalty history instead of the last 5. | existing endpoint (`…/transactions?limit&offset`) | `getLoyaltyTransactions` |
