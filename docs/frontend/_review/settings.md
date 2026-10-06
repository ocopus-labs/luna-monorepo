# Review notes: settings pages

Scope: the 15 pages under `current/pages/(protected)/[business]/[slug]/settings/**`, checked against `apps/api/src` on `fix/pre-launch-audit`, `docs/api-audit/routes.json` and FIX-LOG (including the Decisions table).

## Cross-cutting problems (3+ pages)

| # | Problem | Affected pages | Rebuild requirement |
|---|---|---|---|
| X1 | **No role gating in the UI.** Forms are editable for roles the backend refuses, and failures only show as toasts. These 403s are mostly **codeless** ("You do not have permission to perform this action"), from `BusinessAccessGuard` or `business.controller.ts#validateBusinessAccess`. | General, Hours, Payment methods, Tax, Tax export, Features, API keys, Credentials, Kitchen stations, Loyalty, Online ordering, Gateways & UPI | A shared per-section role map (from `@BusinessRoles`). Read-only or forbidden state before the user edits. Treat a codeless 403 as "role required". |
| X2 | **Load errors are swallowed** and render as empty lists or defaults. On two pages the defaults can then be saved over the real config. | Accounting, API keys, Kitchen stations, Loyalty, Tax export, Online ordering (saves over), Gateways & UPI (saves over) | Distinct error, forbidden and empty states. Never allow a save of a section whose load failed. |
| X3 | **Feature and plan gates aren't in the route guard or the nav.** `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED` and the codeless `SubscriptionGuard` 403 all surface as generic failures. | Kitchen stations (`kds` + `kitchenDisplay`), Loyalty (`loyalty`), Assistant usage (`ai-assistant`), API keys (plan `api`), Features (grace banner), Settings nav | Add the settings routes to the feature map. Filter the nav. One handler for each code. |
| X4 | **Gateway readiness is invisible outside the credentials page.** There's no platform-collect fallback (ORD-15), and a missing webhook secret means no settlement. | Online ordering (`online`), Gateways & UPI (`requirePrepayment`), Payment methods, Credentials | One "payments readiness" summary, from `GET …/payment-credentials`, reused on all four pages. |
| X5 | **Tax-rate source and service charge aren't explained.** A regime wins over the flat `settings.taxRate`. Service charge is taxable for every business, but it **can't be set through any API**: `settings.serviceCharge` isn't in `SettingsDto` or `UpdateBusinessSettingsDto`, so `whitelist:true` strips it. | General, Tax, Tax export, Online ordering | Show "rate in effect" everywhere a rate is shown. Backend: add `serviceCharge` to the settings DTO (blocks `SETTINGS-SA-01`). |
| X6 | **Raw or relative URLs** for exports, webhooks and QR images. | Tax export (FE-03), Accounting (FE-04), Credentials (webhook URL fallback), Online ordering (third-party QR) | Build from `PUBLIC_API_BASE` / `PUBLIC_BACKEND_URL`. Generate QR codes locally. |
| X7 | **GET-cache staleness after mutations** (30 s client cache). | Kitchen stations, Assistant usage, Loyalty (promotions) | Uncached reads after writes and on toggles. |
| X8 | **Forms seeded once from layout data**, with no re-seed after invalidation. | General, Hours, Payment methods | Seed reactively. |

## Backend findings for the backend queue (not frontend work)

| Finding | Source |
|---|---|
| `SubscriptionGuard` checks the **caller's own** subscription (`checkFeatureAccess(userId)`), so managers without their own plan are blocked from kitchen stations on a Pro business. The 403 has no code. The API-keys path correctly uses the owner's plan (`checkBusinessFeatureAccess`). | `subscription/guards/subscription.guard.ts:41`, `subscription.service.ts:404` |
| `settings.serviceCharge` is read by pricing but not writable through any DTO. | `tax/utils/order-pricing.ts:206`; `business/dto/business-settings.dto.ts`, `create-business.dto.ts:72` |
| `API_KEY_ROLE_REQUIRED` is unreachable over HTTP: `@BusinessRoles` in the guard rejects first, without a code. Either drop the decorator and let the service throw, or add the code in the guard. | `mcp/api-key.controller.ts`, `api-key.service.ts:113` |
| Accounting re-download returns 400 once an export is `downloaded`. | `accounting/accounting.service.ts:166` |
| Tax `regime` accepts any string (already queued). | `tax/dto/update-tax-settings.dto.ts:62` |
| Features swap needs an atomic endpoint. | `SETTINGS-FEATURES-MF-01` |

## Doc corrections made

| Page | Correction |
|---|---|
| General | Codeless 403 vs `BUSINESS_SUSPENDED`/`DELETED`. `type` is writable on `PATCH /business/:id` (feature re-validation). Nested `settings` needs `timezone` and `currency`. `serviceCharge` is stripped. |
| Tax | `defaultTaxRate` and `financialYearStart` are optional (the doc said required). `regime` accepts any string. Accountant access. |
| Tax export | Refunded and partially refunded orders are now included (`INVOICED_PAYMENT_STATUSES`). Credit notes are by `refundedAt`. |
| API keys | Role refusal is a codeless 403 from the guard; `API_KEY_ROLE_REQUIRED` is effectively unreachable. |
| Features | Exact role match (no hierarchy). Toggles aren't grace-gated. `preview-type-change` response shape; the type change exists via `PATCH /business/:id`. |
| Kitchen stations | `SubscriptionGuard` uses the caller's plan, with a codeless 403. |
| Notifications | Device-token body shapes. |
| Credentials | Missing webhook secret means no webhook settlement. |
| Accounting | Source line for the re-download bug. |

## Dead API functions (in my modules, no caller in `frontend/src`)

| Function | Module | Note |
|---|---|---|
| `createCustomerPayment` | `lib/api/customer-order.ts:140` | Customer self-report by tracking token. The C3 self-report flow exists server-side; the rebuild's tracking page should use the backend route directly. |
| `getTableQr` | `lib/api/qr.ts:70` | Unused. Table QRs are generated elsewhere (Tables › Layout). |
| `processReferral` | `lib/api/loyalty.ts:241` | No caller found in routes or components. Referral claiming is MANAGER+ and single-claim on the backend; no UI. It no longer appears in the coverage output, so another doc already names it. |

Not dead, but outside settings: `redeemLoyaltyPoints` (called by `pos/new-order`) and `formatLimit` (called by `dashboard/billing`, `dashboard/billing/usage` and `admin/plans`).
