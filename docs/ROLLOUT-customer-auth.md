# Online-Ordering Customer Auth — Rollout Guide

Feature flag: `OnlineOrderingConfig.authEnabled` (boolean, default `false`).
Stored inside `Restaurant.settings.ordering.onlineOrdering`.

## What the flag controls

When **off** (default): online-ordering checkout works exactly as before — guest checkout, no login required.

When **on**: `/order-online/:slug/checkout` requires a customer Better Auth session. Browsing (`/menu`, `/config`) remains public. Payment-intent + Razorpay-order endpoints also require the session when the flag is on.

## Prerequisites before turning the flag on

1. **Env vars set on the backend** (both required):
   - `CUSTOMER_AUTH_SECRET` — 32+ random characters, distinct from `BETTER_AUTH_SECRET`.
   - `CUSTOMER_AUTH_BASE_URL` — e.g. `https://api.yourdomain.com`.
2. **Google OAuth credentials** (needed for the Google sign-in tab of the auth modal):
   - `CUSTOMER_AUTH_GOOGLE_CLIENT_ID`
   - `CUSTOMER_AUTH_GOOGLE_CLIENT_SECRET`
   - Authorized redirect URI on the Google OAuth client: `<CUSTOMER_AUTH_BASE_URL>/api/customer-auth/callback/google`.
3. **SMS provider** (for phone OTP tab):
   - `SMS_SENDER=console` in dev (logs OTP to server stdout).
   - For production, a real provider implementation must be added alongside `ConsoleSmsSender` in `apps/api/src/lib/sms/`. v1 does not ship one — phone OTP will only work in dev until this is done.
4. **Frontend env var**:
   - `PUBLIC_CUSTOMER_AUTH_BASE=https://api.yourdomain.com/api/customer-auth`.

## How to flip the flag per restaurant

The flag lives in the same object as other online-ordering settings. Update via the existing admin endpoint:

```
PUT /api/v1/business/<businessId>/online-ordering/settings
Content-Type: application/json

{
  "authEnabled": true
}
```

Or call the restaurant-owner settings page where online-ordering config is edited.

## Recommended rollout sequence

1. **Backend deploy** — schema migration (already on branch), env vars set. Flag stays off for every restaurant, so no customer path changes yet.
2. **Frontend deploy** — all customer-auth UI shipped but dormant because the flag is off everywhere.
3. **Pilot enablement** — flip `authEnabled=true` for ONE restaurant (ideally one with low order volume). Monitor:
   - Signup rate on `/order-online/<slug>/checkout`.
   - `customer_auth.*` log events (OTP sends, walk-in auto-links, rate-limit rejections, phone collisions).
   - Backend error logs for 401/403 spikes.
4. **1 week soak** — no issues → enable for more restaurants in batches of 5–10.
5. **Default-on** — optional: change the default in `DEFAULT_ONLINE_ORDERING_CONFIG` from `false` to `true` after most restaurants are converted. Staff-created walk-in Customer rows continue to attach automatically by phone when those customers later sign up.

## Rollback

Flip `authEnabled=false` on the affected restaurant. Existing `EndCustomer` / `Customer` linkages are preserved — they just stop being required. Next order reverts to legacy guest-checkout flow.

## Pending approval

Independent of the flag. All online orders enter `status='pending_approval'` on submission. Staff approve/reject via `/[business]/[slug]/orders/pending-approval`. This UI is live for every business from day one.

## Out-of-scope items (tracked separately)

- Email/password login for customers.
- Apple / Facebook social providers.
- Real SMS provider (MSG91, Twilio, etc.) — slot into `src/lib/sms/` behind the existing `SmsSender` port.
- Cross-account merge when phone-collision is detected during Google → phone binding (currently rejects with "already linked" message).
- Metric counters (prom-client / OTel registry) — observability has structured logs; counters are TODO'd.
