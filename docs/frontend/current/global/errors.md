# Errors and notifications

Paths are relative to `frontend/src/`.

## 1. How errors surface

| Channel | Where | Behaviour |
|---|---|---|
| Toasts | `svelte-sonner` `<Toaster position="top-center">` mounted once in `routes/+layout.svelte:21` | 755 `toast.*` calls. The pattern is `toast.error(userFriendlyError(err, 'Failed to …'))` (210 uses of `userFriendlyError`). |
| Inline page error state | per page (documented in page docs) | Usually a string from `err.message` |
| SvelteKit error pages | `(protected)/+error.svelte`, `(auth)/+error.svelte`, `(order)/+error.svelte` ([app-shell.md](app-shell.md) §2) | Thrown loads and `error()` |
| Redirects | 401 → login, 503 maintenance → `/maintenance` ([api-client.md](api-client.md) §4). A context failure → `/dashboard?error=business-unavailable`. A disabled feature → `?feature_disabled=` toast. | — |
| Silent | Loads that `.catch(() => empty)` | 403s become "no data" ([api-client.md](api-client.md) §4) |

### `userFriendlyError(error, fallback)` (`lib/utils/error.ts:25-48`)

| Input | Output |
|---|---|
| `ApiError` with status 400, 401, 403, 404, 409, 429, 500, 502 or 503 | **A fixed generic sentence per status** (`:3-13`), for example 403 "You don't have permission to perform this action.", 409 "This action conflicts with an existing resource." **The server's message and `code` are discarded.** Specific backend messages and codes are therefore never shown, including validation detail on 400, `LAST_OWNER` and similar on 409, `FEATURE_GRACE_READONLY` on 403, and `RATE_LIMITED` on 429. |
| `ApiError` with any other status | `error.message`, otherwise the fallback |
| `Error` | Pattern map: failed to fetch, network, timeout, aborted (`:15-20`), otherwise the message |
| string | itself |

The rebuild must branch on `err.data.code` first and use status text only as the last fallback.

## 2. Error codes: handled vs required

The required list comes from `docs/frontend/README.md` ("Rebuild requirements"). The search covered every `.svelte` and `.ts` file under `src/`.

| Code | Handled today? | Where |
|---|---|---|
| `BUSINESS_SUSPENDED`, `BUSINESS_DELETED` | no. A context 403 becomes the generic `business-unavailable` redirect. The socket ack is ignored. | — |
| `TEAM_SELF_EDIT`, `TEAM_TARGET_SENIOR`, `TEAM_OWNER_REQUIRED`, `TEAM_ROLE_ESCALATION`, `TEAM_PERMISSION_ESCALATION`, `TEAM_FRANCHISE_OUTRANKS` | no | — |
| `LAST_OWNER`, `LAST_FRANCHISE_OWNER`, `FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED`, `FRANCHISE_INACTIVE` | no | — |
| `API_KEY_ROLE_REQUIRED`, `PLAN_FEATURE_REQUIRED` | no | — |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED` | **assistant only** | `components/assistant/agent-errors.ts:51-93`; `stores/agent.svelte.ts:707-711` |
| `PAID_ORDER_EDIT_REQUIRES_MANAGER`, `REFUND_REQUIRED`, `GATEWAY_REFUND_FAILED`, `GATEWAY_REFUND_PENDING`, `GATEWAY_METHOD_NOT_MANUAL` | no | — |
| `PAYMENT_NOT_APPLIED`, `PAYMENTS_UNAVAILABLE` | online checkout only. Shows the server message as a "payment blocked" state. | `order-online/[slug]/checkout/+page.svelte:339-347` (reads `e.data.code`) |

**Count:** 25 codes in the README list plus `PHONE_VERIFICATION_REQUIRED` = 26 required. 5 are handled anywhere (`FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED` in the assistant only; `PAYMENT_NOT_APPLIED`, `PAYMENTS_UNAVAILABLE` in online checkout only).

The backend also emits these codes, which are not in the README list but need handling (grep of `code: '…'` in `backend/src`):

| Code | Source | Meaning for the UI |
|---|---|---|
| `PHONE_VERIFICATION_REQUIRED` | `modules/customer-auth/checkout-auth.guard.ts:59` | Online checkout must show the phone OTP step |
| `OTP_RATE_LIMITED` | `lib/auth/customer-auth.config.ts:141` | Customer OTP resend throttled |
| `INVALID_ORIGIN` | `lib/auth/customer-auth-request.middleware.ts:48` | Customer-auth call from a non-allowed origin |
| `REFUND_IN_PROGRESS` | `modules/payment/payment.service.ts:974` | A refund is already running; don't retry |
| `ORDER_HAS_PAYMENTS` | `modules/order/order.service.ts:2962` | Order edit/cancel blocked by recorded payments |
| `DISCOUNT_REQUIRES_MANAGER` | `modules/order/order.service.ts:610` | Staff discount needs manager approval |
| `GATEWAY_NOT_CONFIGURED` | `lib/payments/gateway-error.util.ts:96` | Hide or disable the gateway method |
| `BUSINESS_NOT_FOUND` | `lib/common/utils/access-cache.util.ts:338` | Tenant 404 vs 403 |
| `UNAUTHENTICATED`, `FORBIDDEN` | socket join acks (`order.gateway.ts`, `waitlist.gateway.ts`) | [realtime.md](realtime.md) |

Other codes the UI checks:

| Code | Where | Note |
|---|---|---|
| `TWO_FACTOR_REQUIRED` | `(auth)/login/+page.svelte:78-81` | Never produced by Better Auth ([auth-and-session.md](auth-and-session.md) §5) |
| `PHONE_VERIFICATION_REQUIRED` | `order-online/[slug]/checkout/+page.svelte:459-462` | Reads `err.body.code` only, but `ApiError` carries `data`, so **this never matches** (the payment-code helper at `:339` reads `e?.data?.code ?? e?.body?.code`; this check at `:461` doesn't) |
| Assistant map (`agent-errors.ts:37-104`) | `NO_PROVIDER`, `NO_APPROVAL_SECRET`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `NO_TOOLS`, `INVALID_CURSOR`, `NOTHING_TO_RESUME`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `SESSION_NOT_FOUND`, `NETWORK`, `UNKNOWN` | Each has a title and body. The code is extracted from the JSON body or by regex over the raw text (`:157-180`). This is the only model of code-driven error copy in the app and is worth generalising. |

## 3. Notifications

| Capability | State |
|---|---|
| In-app notification centre | **None.** There's no bell, no inbox and no unread count. `getNotificationHistory` (`lib/api/notification.ts:20-35`, `GET /business/:id/notifications…`) has **no caller**. |
| Account notification preferences | `/dashboard/notifications` → `GET/PATCH /users/me/preferences` (`lib/api/user.ts:15-25`), saved server-side |
| Business notification settings | `settings/notifications/+page.svelte`: email, SMS and push toggles in **localStorage only** (`:12-32`). The push toggle calls `Notification.requestPermission()` (`:58`) and nothing else. |
| Push / device tokens | `registerDeviceToken` and `removeDeviceToken` exist (`notification.ts:4-18`) but **are never called**. There's no Push API subscription, no FCM, and no SW push handler. `removeDeviceToken`'s URL doesn't match the backend ([api-client.md](api-client.md) §6). |
| Realtime toasts | Plan change toast ([realtime.md](realtime.md)), KDS connect and disconnect toasts |

## 4. Banners

| Banner | Mounted in | Data | Rules |
|---|---|---|---|
| Announcement (`components/global/announcement-banner.svelte`) | `[business]` (`:77`), dashboard, franchise layouts | `GET /announcements/active` on mount (failures ignored) | Types `info`, `warning`, `critical` and `maintenance` have distinct icons and severity. Dismissed ids are stored in localStorage `dismissed-announcements` and also POSTed to `/announcements/:id/dismiss`. `isPinned` announcements can't be dismissed. Creation is in `admin/announcements`. |
| Subscription (`subscription-banner.svelte`) | `[business]` (`:78`) and dashboard layouts | `getMySubscription()` and `getSubscriptionUsage()`, i.e. **the viewing user's own** subscription. Inside a business, staff see nothing about the owner's plan, and an owner sees their own. | `past-due` (critical), `cancel-pending` (warning), orders ≥95% critical or ≥80% warning, team ≥95% or ≥80%. All link to `/dashboard/billing`. Dismissals persist forever in `dismissed-sub-warnings`. |
| Read-only (`read-only-banner.svelte`) | `[slug]` layout | `userRole` | viewer or accountant |
| Offline (`offline-indicator.svelte`) | `[slug]` layout | `navigator.onLine`, queue count | [offline.md](offline.md) |
| Impersonation | business, dashboard, franchise and admin layouts | cookie sniff (broken) | [auth-and-session.md](auth-and-session.md) §8 |
| Resume setup (`business-setup/resume-setup-banner.svelte`) | dashboard | `listIncompleteOnboarding` | Dismissals per business id in `onboarding-banner-dismissed` |
| Cookie consent | root layout | localStorage | [client-storage.md](client-storage.md) |
| PWA update and install | root layout | SW | [pwa-and-platform.md](pwa-and-platform.md) |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-ERRORS-MF-01` | P0 | 26 required codes, 5 handled; `userFriendlyError` replaces the server message for 9 statuses | Branch on `err.data.code` first (a typed map like `agent-errors.ts`), then the server message, then status text | `lib/utils/error.ts:25-48` |
| `GLOBAL-ERRORS-MF-02` | P1 | `PHONE_VERIFICATION_REQUIRED` read from `err.body.code`, so it never matches | Read `err.data.code` | `order-online/[slug]/checkout/+page.svelte:461` |
| `GLOBAL-ERRORS-MF-03` | P1 | 403s inside `.catch` fallbacks render as empty data | Boundaries for 403, feature and plan errors | §1 |
| `GLOBAL-ERRORS-MF-04` | P1 | 429 / `RATE_LIMITED` shows a generic sentence | Show when to retry | §2 |
| `GLOBAL-ERRORS-MF-05` | P2 | Announcement dismissals live in localStorage as well as the server | Server dismissal is the source of truth | §4 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-ERRORS-SA-01` | P1 | Notification centre using `getNotificationHistory` | existing `GET /business/:id/notifications` | §3 |
| `GLOBAL-ERRORS-SA-02` | P1 | Handlers for `REFUND_IN_PROGRESS`, `ORDER_HAS_PAYMENTS`, `DISCOUNT_REQUIRES_MANAGER`, `GATEWAY_NOT_CONFIGURED`, `OTP_RATE_LIMITED`, `INVALID_ORIGIN` | existing codes | §2 |
