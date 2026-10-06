# Review notes: public, customer and global docs

Scope: 23 pages under `current/pages/` (`(auth)`, `(public)`, `(order)`, `order-online`, `maintenance`) and the 13 files in `current/global/`. Each file now ends with `## Must fix in the rebuild` and `## Should add`. Checked against `frontend@b6504fd` and `backend` on `fix/pre-launch-audit`, `docs/api-audit/FIX-LOG.md` and `flows/03-online-ordering-customers.md`.

## Counts

| | P0 | P1 | P2 | Total |
|---|---|---|---|---|
| Must fix, pages | 22 | 55 | 8 | 85 |
| Must fix, global | 19 | 50 | 13 | 82 |
| Should add, pages | 11 | 11 | 3 | 25 |
| Should add, global | 5 | 12 | 2 | 19 |

## Cross-cutting problems

| # | Problem | Affected pages | Owning global row | Backend work? |
|---|---|---|---|---|
| 1 | Anonymous allowlist covers only `/`, `/pricing`, `/about`, `/order*`. Other public routes 307 to `/login`. | DISPLAY-SLUG, DELIVERY-TRACK-TOKEN, WAITLIST-TRACK-TOKEN, CONTACT, BLOG, INTEGRATIONS, PRIVACY, TERMS | `GLOBAL-APP-SHELL-MF-01` | no |
| 2 | A customer 401 goes to the staff `/login` because the client 401 handler is global | ORDER-ONLINE-SLUG-CHECKOUT, ORDER-ONLINE-SLUG-ACCOUNT | `GLOBAL-AUTH-AND-SESSION-MF-01`, `GLOBAL-API-CLIENT-MF-01` | no |
| 3 | `returnTo` is not validated (open redirect through the Google `callbackURL`) | LOGIN | `GLOBAL-AUTH-AND-SESSION-MF-02` | no |
| 4 | 2FA sign-in is impossible because `twoFactorRedirect` is ignored | LOGIN | `GLOBAL-AUTH-AND-SESSION-MF-03` | no |
| 5 | Password reset is dead: there's no `/forget-password` route and no `sendResetPassword`. The email-OTP reset works but isn't used. | FORGET-PASSWORD, RESET-PASSWORD | — | optional (`sendResetPassword`) |
| 6 | The shared 30 s GET cache affects pollers, socket refetches and post-mutation reloads | DISPLAY-SLUG, ORDER-TRACK-TRACKINGTOKEN, WAITLIST-TRACK-TOKEN, DELIVERY-TRACK-TOKEN, ORDER-ONLINE-SLUG-ACCOUNT | `GLOBAL-API-CLIENT-MF-03`, `GLOBAL-REALTIME-MF-04` | no |
| 7 | Duplicate orders on retry. Order creation has no idempotency key. | ORDER-ONLINE-SLUG-CHECKOUT, ORDER-SLUG-TABLENUMBER-CHECKOUT (and offline POS) | `GLOBAL-API-CLIENT-SA-01`, `GLOBAL-OFFLINE-MF-01` | **yes** (FIX-LOG "Idempotent order creation", queued) |
| 8 | Online and QR totals are client subtotals with no tax. There's no public quote route. | ORDER-SLUG-TABLENUMBER, ORDER-SLUG-TABLENUMBER-CHECKOUT, ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-CHECKOUT | `GLOBAL-API-CLIENT-SA-02` | **yes** |
| 9 | Delivery fee and zones are never charged or checked, and the polygon axes are swapped | ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-CHECKOUT | — | **yes**: CUS-14, CUS-15 queued |
| 10 | Store hours are ignored on the client and the server | ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-CHECKOUT | — | **yes**: CUS-14 queued |
| 11 | The self-report "I've paid" flow never calls `POST /public/order/track/:token/payment`. `createCustomerPayment` is dead code, so the C3 confirm/reject flow never gets input. | ORDER-SLUG-TABLENUMBER-CHECKOUT, ORDER-TRACK-TRACKINGTOKEN | — | no (C3 fixed) |
| 12 | Phone OTP is unreachable in practice: `googleOnly` everywhere, console-only SMS, a new phone returns 500, the bind returns 500, and the `PHONE_VERIFICATION_REQUIRED` check reads `body.code` | ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-CHECKOUT, ORDER-ONLINE-SLUG-ACCOUNT | `GLOBAL-ERRORS-MF-02` | **yes**: CUS-06/07/08 queued |
| 13 | The contact form has no endpoint and shows fake success | CONTACT | — | **yes** (anonymous lead endpoint) |
| 14 | The maintenance probe uses relative `/api` and never recovers. Recovery always lands on `/dashboard`. | MAINTENANCE | `GLOBAL-APP-SHELL-MF-08` | no |
| 15 | The order item contract isn't followed. Carts store client-priced lines, reorder drops modifiers, and online/QR still accept unknown modifier ids. | ORDER-SLUG-TABLENUMBER, ORDER-SLUG-TABLENUMBER-CHECKOUT, ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-CHECKOUT, ORDER-ONLINE-SLUG-ACCOUNT | `GLOBAL-CLIENT-STORAGE-SA-01` | **yes** for the online/QR validator (CUS-17). `validateModifierPrices` in `online-order.service.ts:96` and `customer-order.service.ts:68` skips unknown ids. |
| 16 | Storefront GDPR has no UI: export, delete and cancel-deletion | ORDER-ONLINE-SLUG-ACCOUNT, PRIVACY | — | routes exist. The profile must expose `deletionRequestedAt` (CUS-20/21). |
| 17 | Refund and balance states (`partial`, `partially_refunded`, `refunded`, `refundRequired`, cancelled-prepaid) aren't modelled on customer pages | ORDER-TRACK-TRACKINGTOKEN, ORDER-ONLINE-SLUG-CHECKOUT, ORDER-ONLINE-SLUG-ACCOUNT | — | refund automation on reject is CUS-13 (queued) |
| 18 | The PWA caches authenticated `/api/*` (30 min) and `__data.json` (1 h), including customer PII | ORDER-ONLINE-SLUG, ORDER-ONLINE-SLUG-ACCOUNT | `GLOBAL-PWA-AND-PLATFORM-MF-01/02` | no |
| 19 | Logout leaves IndexedDB, the SW caches and per-user keys | all staff pages | `GLOBAL-AUTH-AND-SESSION-MF-05`, `GLOBAL-CLIENT-STORAGE-MF-01` | no |
| 20 | Error codes: 26 required, 5 handled. The backend also emits 8 more (`REFUND_IN_PROGRESS`, `ORDER_HAS_PAYMENTS`, `DISCOUNT_REQUIRES_MANAGER`, `GATEWAY_NOT_CONFIGURED`, `OTP_RATE_LIMITED`, `INVALID_ORIGIN`, `BUSINESS_NOT_FOUND`, socket `UNAUTHENTICATED`/`FORBIDDEN`). These are now listed in `errors.md` §2. | all | `GLOBAL-ERRORS-MF-01` | no |
| 21 | Socket: KDS disconnects the shared socket, and join acks are ignored | DISPLAY-SLUG (ack), staff pages | `GLOBAL-REALTIME-MF-01/02` | no |
| 22 | There's no capability map. Franchise roles are missing, `owner` is invented, `ai-assistant` is missing and the plan logic drifts. | staff pages; PRICING (catalogue) | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-01`, `-SA-01` | no |
| 23 | i18n is unused (`t()` is never called) | all | `GLOBAL-FORMATTING-MF-04` | no |

## Corrections made in place

| File | Correction |
|---|---|
| `global/domain-constants.md` §2 `SidebarRole` | Replaced "unverified": `franchise_owner` and franchise `manager`/`viewer` **do** surface as the business `userRole` (`business-membership.util.ts:185-218`) |
| `global/errors.md` §2 | Added the count (26 required, 5 handled) and a table of the 8+ extra backend codes with their sources. Clarified that `:339` reads `data.code ?? body.code` but the phone check at `:461` reads only `body.code`. |
| `global/app-shell.md` §5 | Named `search.ts#globalSearch` and its caller |
| `pages/(order)/order/track/[trackingToken]/page.md` | `createCustomerPayment` has no caller |
| `pages/order-online/[slug]/checkout/page.md` | Named the Stripe and Razorpay client functions with their line numbers |
| `pages/order-online/[slug]/account/page.md` | Named the 4 address functions and their callers in `AddressBook.svelte` |
| `pages/(public)/page.md` | "Hotel" confirmed at `+page.svelte:77`, not in `BUSINESS_TYPES` |
| `pages/(auth)/forget-password/page.md` | Noted the `as any` cast on `authClient.forgetPassword` |

## Coverage (`node docs/frontend/_coverage.js`)

Before: 9 unnamed functions in scope (customer-me ×4, online-order ×3, customer-order ×1, search ×1). After: 0 in scope. The remaining unnamed functions (`table.ts` ×4, `order.ts#deleteOrder`) belong to staff pages, which are out of scope here.

## Dead API functions (in-scope modules)

| Function | File | Route | Note |
|---|---|---|---|
| `createCustomerPayment` | `frontend/src/lib/api/customer-order.ts:140` | `POST /public/order/track/:trackingToken/payment` | No caller. The rebuild must wire it to the QR "I've paid" step and the tracker (cross-cutting #11). |

Every other function in customer-order, online-order, customer-me, reviews (customer), waitlist (track), delivery (track) and search has a caller.
