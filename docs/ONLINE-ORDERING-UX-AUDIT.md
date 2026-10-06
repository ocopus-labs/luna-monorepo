# Online Ordering — Flow Test & UX Audit

**Date:** 2026-07-20 · **Branch:** `feat/customer-auth` · **Method:** live flow test against local backend (:3000) + frontend (:5173), tenant `apla-adda`, plus source audit.

Findings marked **[VERIFIED LIVE]** were reproduced against the running stack, with the observed response recorded.

---

## P0 — Blockers: the flow cannot be completed today

### 1. Phone-first signup is impossible — new customers get a 500 **[VERIFIED LIVE]**

`POST /api/customer-auth/phone-number/verify` with a **valid, fresh OTP** for a phone that has no `EndCustomer` row:

```
verify:[500] {"message":"Failed to update user","code":"FAILED_TO_UPDATE_USER"}
```

The same call for a phone that *does* have a row returns `200` with a session token. So OTP login only works for customers who already exist — i.e. those who signed up with Google first.

**Root cause:** `apps/api/src/lib/auth/customer-auth.config.ts:94-138` configures the Better Auth `phoneNumber()` plugin **without `signUpOnVerification`**. In `node_modules/better-auth/dist/plugins/phone-number/routes.mjs:313-330`, when no user matches the phone and `signUpOnVerification` is absent, `user` stays `null` and execution falls to `if (!user) throw FAILED_TO_UPDATE_USER` — a 500.

**Impact:** phone-first signup is *the* primary journey for Indian food ordering. Every brand-new customer hits an opaque "something went wrong" at the login step.

**Fix:** add `signUpOnVerification: { getTempEmail, getTempName }` to the plugin config. Note `EndCustomer.email` is `@unique` and nullable, so `getTempEmail` must generate a stable unique value (e.g. `${phone}@phone.local`).

---

### 2. Session cookie is unusable on localhost — login never sticks **[VERIFIED LIVE]**

A successful verify returns `200` with a user object, but `GET /api/customer-auth/get-session` immediately returns `null`. Response header:

```
set-cookie: __Secure-customer.session_token=...; Domain=rohitk06.in; Path=/; HttpOnly; Secure; SameSite=Lax
```

Three separate reasons a browser on `http://localhost:5173` discards this: the `__Secure-` prefix requires HTTPS, the `Secure` attribute requires HTTPS, and `Domain=rohitk06.in` does not match `localhost`.

**Root cause:** `apps/api/.env` is configured for staging, not local dev:

```
NODE_ENV=production          # drives useSecureCookies + secure:true
COOKIE_DOMAIN=rohitk06.in    # drives crossSubDomainCookies
```

Both files already carry commented-out local values (`.env:29`, `.env:32`).

**Impact:** locally, customer auth silently appears broken for *every* authenticated feature — checkout, saved addresses, order history, reorder, loyalty. This is likely the source of much of the "UX issues" you're seeing, and it makes every other bug harder to diagnose.

**Fix:** use `NODE_ENV=development` and `COOKIE_DOMAIN=localhost` (or unset) for local work. Longer term, decouple cookie security from `NODE_ENV` — key it off whether `CUSTOMER_AUTH_BASE_URL` is https.

---

### 3. "Back to menu" sends the customer to the staff login page **[VERIFIED LIVE]**

`frontend/src/routes/order-online/[slug]/checkout/+page.svelte:434` and `:914` call `goto(\`/${slug}\`)`, but the storefront lives at `/order-online/[slug]`. There is no root-level `[slug]` route and no `reroute` hook.

```
GET /apla-adda  ->  307  ->  /login?returnTo=%2Fapla-adda
```

`/apla-adda` falls through to the `(protected)` group, so the customer is redirected to the **staff** login screen. Line `:829` in the same file gets it right (`/order-online/${slug}`), which shows these two were simply missed.

**Worst path:** landing on checkout with an empty cart triggers this automatically — the customer never chose to navigate.

---

### 4. No SMS provider is wired — no OTP is ever delivered **[VERIFIED LIVE]**

`apps/api/src/lib/sms/sms.module.ts:5-14` resolves to `ConsoleSmsSender` for every value of `SMS_SENDER`, including the `default:` branch — the switch has exactly one case. Observed in the server log:

```
[ConsoleSmsSender] [SMS→+919876543210] Your verification code is 867871
```

Every OTP is written to logs in plaintext, next to the phone number it belongs to. Ship as-is and no customer can log in; meanwhile the logs become a credential store.

---

## P1 — Correctness & abuse

### 5. No phone normalization anywhere — one person becomes many customers

There is no canonical phone form in the codebase. The only function named `normalizePhone` (`apps/api/src/modules/notification/order-notification.listener.ts:65`) counts digits and returns the **original** string.

The dedup key is a blind index that applies an *email* normalizer to phones (`apps/api/src/lib/crypto/field-encryption.ts:104-109`):

```js
.update(value.toLowerCase().trim())   // lowercase + trim only; interior spaces survive
```

So `9876543210`, `+919876543210`, and `+91 98765 43210` are three distinct identities through the whole stack.

**This is the default outcome, not an edge case**, because the two forms disagree with each other:

| Site | Rule | Effect |
|---|---|---|
| `PhoneOtpForm.svelte:22-24` | **requires** leading `+` | OTP path stores `+91…` |
| `checkout/+page.svelte:325-326` | `/^\+?[\d\s-]{7,20}$/` — `+` optional | guest path stores `9876…` |

A customer who orders as a guest and later signs in gets a **second** `Customer` row (`customer-linker.service.ts:113-118` finds no match). Consequences: split order history, split loyalty balance, and the walk-in auto-link never fires.

**Money path:** `online-order.service.ts:735-746` computes `isFirstOrder: priorOrders === 0` against that fresh duplicate — so a first-order coupon is re-claimable indefinitely by varying your own phone format.

**Schema note:** `@@unique([restaurantId, phone])` (`schema.prisma:341`) is dead weight under AES-GCM with a random IV — every ciphertext differs, so it can never fire. All real dedup rests on the un-normalized hash at `:342`.

---

### 6. OTP rate limiter is bypassed by reformatting **[VERIFIED LIVE]**

`customer-otp-rate-limiter.ts:51-79` keys its 3/hour cap on the **raw string**. Isolated test (after letting the generic IP throttler reset):

```
+91 9000000001   -> [200] {"message":"code sent"}
9000000001       -> [200] {"message":"code sent"}
+91-9000000001   -> [200] {"message":"code sent"}
+919000000001    -> [429] {"code":"OTP_RATE_LIMITED"}   <- control, same handset
```

Three permutations of a handset already at its cap all sent fresh OTPs. This is an **SMS-pumping vector**: unlimited billable messages to any number, and a flooding attack on the victim. The 5/hour IP limit is the only backstop and falls away behind a proxy pool.

The identical flaw sits in the order spam guard (`online-order.service.ts:525-542`, keyed `${businessId}:${phone}` raw) — "3 orders per 10 minutes" is bypassed with one space.

---

### 7. OTP endpoint accepts arbitrary strings **[VERIFIED LIVE]**

```
"123" -> [200] {"message":"code sent"}
"abc" -> [200] {"message":"code sent"}
```

`customer-auth.config.ts:94` never passes `phoneNumberValidator`, and Better Auth only validates when that option is present (`routes.mjs:53-54`, `:145-146`). Junk goes straight to the SMS sender — real spend at a real gateway.

Neither the backend regex (`^\+?[\d\s-]+$`, `customer-order.dto.ts:206-208`) nor the frontend one requires a single digit: `"-------"` passes both and creates a valid order.

---

### 8. No country-code handling

No `libphonenumber`, no default region, no E.164 conversion anywhere. Placeholders contradict each other — `+91` at `PhoneOtpForm.svelte:97` and checkout `:1055`, `+1` at `first-store-step.svelte:86` and `reservations/+page.svelte:516`. Outbound SMS passes the number through unchanged, so a customer who typed `9876543210` gets a message dispatched with no country code, and `09876543210` (a very common way to write it) is stored with the leading `0` — invalid E.164, rejected by any real gateway.

> **The single highest-leverage fix for 5–8** is one shared `toE164(input, defaultRegion)` applied at every boundary: before `blindIndex`, before both rate-limiter keys, and before persisting `EndCustomer.phoneNumber`, plus a `phoneNumberValidator` on the plugin. That collapses six findings. It needs a backfill of existing `phoneIndex` values, since re-normalizing changes every hash.

---

## P2 — UX friction

### 9. No OTP resend button, against a 3/hour cap

`PhoneOtpForm.svelte:134-140` offers only "Change number", which resets to the phone step — and re-submitting **consumes one of the three sends**. A customer with a delayed SMS is locked out of checkout for a full hour after three attempts, told only `"Too many OTP requests. Please try again later."` with no indication of how long. There is no cooldown timer, so all three can be burned in ten seconds.

### 10. Wrong vs expired OTP are conflated **[VERIFIED LIVE]**

An expired code returns `{"message":"Invalid OTP","code":"INVALID_OTP"}` — identical to a wrong code. The user isn't told to request a new one, and there's no button to do so (see #9).

### 11. Validation fires only on submit, into a single shared banner

`checkout/+page.svelte:334-358` validates only inside `handleContinue`. No blur, no keystroke. The customer fills the whole form, taps "Place order", and only then learns the phone is wrong — via one shared `errorMessage` at `:982-989` with no `aria-invalid`, no `aria-live`, no field association, and no focus management or scroll-into-view. On mobile, a submit tap near the bottom of the form can produce **no visible feedback at all**.

Fixing one field leaves the stale message until the next submit. And the copy — `"Please enter a valid phone number"` — never says what valid means, which matters a lot given #5 and #8.

**Three inconsistent error channels in one flow:** form errors → banner; coupon errors → inline (`:1557`); all payment outcomes → toast (`:510-600`).

### 12. Checkout phone field is a raw `<input>` missing autofill

`checkout/+page.svelte:1051-1057`:

```svelte
<input id="phone" type="tel" bind:value={customerPhone} placeholder="+91 XXXXX XXXXX" ... />
```

No `autocomplete="tel"` — no OS autofill on the highest-friction field in the funnel, on mobile, mid-checkout. Also no `inputmode`, no `maxlength`, no paste sanitization. `PhoneOtpForm.svelte:93-101` does set `autocomplete="tel"`, so the two paths differ.

Both this and `:1044`'s raw `<label>` violate the mandatory shadcn `Field.Field` convention in `CLAUDE.md` — which is likely *why* the banner in #11 exists, since raw inputs have no `Field.Error` slot.

A subtle amplifier of #5: `:203-204` prefills from `user.phoneNumber ?? user.phone`, so a signed-in user carries the `+`-prefixed OTP format while a guest types the local format — the two paths are actively driven toward different strings.

### 13. AddressBook has no client-side validation

`AddressBook.svelte:110-118` checks only `line1 && city && pincode` via a toast. The backend enforces `@Matches` on both `contactPhone` and `pincode` (`address.dto.ts:24-56`), so a bad value surfaces as an opaque server error string.

### 14. Two feature flags gate one perceived journey **[VERIFIED LIVE]**

`settings.ordering.selfOrderEnabled` (dine-in QR) and `settings.ordering.onlineOrdering.enabled` (storefront) are separate, and both return **400** on the public storefront:

```
GET /order-online/:slug/menu -> 400 "Online ordering is not enabled for this business"
GET /public/order/:slug      -> 400 "Self-ordering is not enabled for this business"
```

A 400 on a public storefront is the wrong shape — this is a valid business that hasn't switched a feature on. It should be a 404 or a friendly "not accepting online orders right now" page, not an error. Worth confirming the frontend doesn't render a raw error here.

---

## P3 — Operational

### 15. Outbox poller is in a permanent failure loop **[VERIFIED LIVE]**

Every 5 seconds, forever, since boot:

```
WARN [OutboxPollerService] Failed to process outbox event cmrl5x5720002ui3s65dhzu21: Error: Custom Id cannot contain :
WARN [OutboxPollerService] Failed to process outbox event cmrsoe2bk0002ui84eio5sz0z: Error: Custom Id cannot contain :
DEBUG [OutboxPollerService] Processed 2 outbox events
```

Two poison messages with no retry cap and no dead-letter path. They will never drain, and they mask any genuine outbox failure behind constant noise. Note the DEBUG line reports them as "Processed", so the success metric is lying.

### 16. `BLIND_INDEX_KEY` unset while `NODE_ENV=production` **[VERIFIED LIVE]**

```
WARN [EnvValidation] BLIND_INDEX_KEY is not set in production: blind indexes will be empty,
so search over encrypted fields (email/phone) will not match.
```

`blindIndex()` returns `''` for every input, so **all** encrypted-field lookups collapse to one bucket. Locally this is a symptom of #2's env misconfiguration, but the same warning in a real production deploy would be a silent data-integrity failure — and it is only a WARN.

### 17. In-memory limiter maps never evict

`customer-otp-rate-limiter.ts:15-17` and `online-order.service.ts:521` are unbounded `Map`s that grow for the process lifetime. Being per-process, every limit also multiplies by instance count as soon as this scales past one node (acknowledged in the `TODO` at `:3`).

---

## Suggested order of work

1. **#2** (env/cookies) first — everything else is hard to test until login persists locally.
2. **#1** (`signUpOnVerification`) and **#3** (`goto` paths) — small, self-contained, unblock the journey.
3. **#5–8** via one shared `toE164()` helper + `phoneNumberValidator`, with the `phoneIndex` backfill.
4. **#4** — wire a real SMS provider and stop logging codes.
5. **#9–13** — the UX pass: resend + cooldown, inline validation via `Field.Field`, `autocomplete="tel"`.

---

## Test environment changes (not committed)

To exercise the flow I modified the local dev DB for tenant `apla-adda`:

- `restaurant.settings.ordering` was `null`; set to `{selfOrderEnabled: true, onlineOrdering: {enabled: true, authEnabled: true, requirePhoneVerification: true}}`. Original backed up to the session scratchpad as `settings-backup.json`.
- Created `EndCustomer` `+919000000077` ("Test Customer") to prove finding #1.

Both are left in place so the flow stays testable; revert whenever you like.
