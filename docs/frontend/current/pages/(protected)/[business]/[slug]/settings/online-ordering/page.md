# Settings: Online ordering

- **Route:** `/[business]/[slug]/settings/online-ordering` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/online-ordering/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / operations (online storefront)

## Purpose
Turn the public online store (`/order-online/:slug`) on or off and configure it:
- order types
- customer sign-in rules
- minimum order and prep time
- accepted payment methods

It also gives a shareable link and QR code.

## Access
- **Who:** staff session. Backend `GET`/`PUT /business/:businessId/online-ordering/settings` allow `super_admin`, `franchise_owner`, `restaurant_owner` and `manager`. The UI does no role check.
- **Redirects and guards:** `[slug]` layout only. There's no feature gate.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`, `business.slug`, `business.settings.currency` (symbol only; falls back to `USD`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:online-ordering-settings')`) | `GET /business/:businessId/online-ordering/settings` (`lib/api/online-ordering.ts#getOnlineOrderingSettings`) | `{settings: OnlineOrderingConfig}` | **On error it falls back to defaults** and sets `onlineOrderingError`. The page shows an error banner, but the form stays editable and saveable over the real config. |

`OnlineOrderingConfig` (backend default in brackets):

| Field | Type | Default |
|---|---|---|
| `enabled` | bool | false |
| `acceptsTakeaway` | bool | true |
| `acceptsDelivery` | bool | false |
| `authEnabled` | bool | false |
| `requirePhoneVerification` | bool | false |
| `minOrderAmount` | number | 0 |
| `estimatedPrepTime` | minutes | 30 |
| `acceptedPaymentMethods` | string[] | `['cash','online']` |

## Client state
- `initialSettings`, `settings`: copies of the config. `hasChanges` compares them as JSON.
- `saving`.
- `orderingUrl` = `${origin}/order-online/${slug}`.
- `qrImageUrl`: a **third-party service** (`api.qrserver.com`) renders the QR from the URL.
- Payment method catalogue:

| Value | Meaning |
|---|---|
| `cash` | cash on pickup/delivery |
| `online` | gateway |
| `card` | card at pickup/delivery |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle store, order types, sign-in, phone verification | — | none | `hasChanges` | — |
| Toggle a payment method | — | none | — | — |
| Save | `hasChanges` | `PUT /business/:businessId/online-ordering/settings` with the full config (`#updateOnlineOrderingSettings`) | Resets the baseline to the server response; toast; invalidate | Toast `Failed: <message>` |
| Copy link | — | clipboard | Toast | Toast |
| Open store | — | new tab to `orderingUrl` | — | — |
| Download QR | — | `fetch(qrImageUrl)` → blob → `<slug>-online-ordering-qr.png` | Toast | Toast "Download failed" |

## UI states
- **Load error:** banner with the message; the form still shows defaults.
- **Store disabled:** only the master switch, the change indicator and save are shown. The other sections are hidden.
- **`authEnabled` off:** the phone-verification switch is hidden.
- **Header badge:** Enabled or Disabled. There's an "unsaved changes" indicator, and save is disabled without changes.

## Realtime
None.

## Validation rules
- Client:
  - When enabled: at least one of takeaway or delivery, and at least one payment method.
  - `minOrderAmount ≥ 0` and `estimatedPrepTime ≥ 0`.
- Server:
  - `minOrderAmount` 0–100000
  - `estimatedPrepTime` **1–300**: the client allows 0, which the server rejects
  - `acceptedPaymentMethods` string[] ≤ 10
  - Booleans as typed

## Behaviour of the sign-in flags (storefront)
| `authEnabled` | `requirePhoneVerification` | Checkout |
|---|---|---|
| false | — | Guest checkout; no sign-in |
| true | false | Customer must sign in (Google is enough); phone collected but not verified |
| true | true | Customer must sign in **and** OTP-verify their phone (`CheckoutAuthGuard` rejects otherwise) |

## Navigation
- **Reached from:** settings section nav ("Online ordering").
- **Links / goes to:** the public store `/order-online/:slug` (new tab).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Card header:** the store on/off switch, with share link, open store and a QR generated in the app.
- **Fields:** order types and sign-in rules as switches; minimum order as a ₹ money input; prep time 1–300.
- **Payment options:** "Pay online" is disabled with "No payment gateway ready" or "Webhook secret missing", from readiness, with a link to credentials (`SETTINGS-ONLINE-ORDERING-SA-01`).
- **Saving:** the sticky Save is enabled only when something changed. The form isn't rendered after a failed load (`SETTINGS-ONLINE-ORDERING-MF-01`).

## Known issues and rebuild notes
- **Don't save over defaults after a failed load.** Block the form or offer a retry instead.
- **Prep time:** align the client minimum with the server (≥ 1).
- **QR codes:** generate them locally. Today the store URL goes to a third-party QR service.
- **Online payment needs gateway keys.** There's no platform-collect fallback (ORD-15): `online` only works when the business has its own enabled Razorpay or Stripe keys ([payments/credentials](../payments/credentials/page.md)). Warn when `online` is ticked and no gateway is configured.
- **Delivery zones and fees** aren't configured here. Checkout uses its zone config.
- **Currency symbol** uses a local 10-entry map with fallback to `USD`. Use the shared formatting helpers ([formatting.md](../../../../../../global/formatting.md)).
- **Error codes:** use `userFriendlyError` and the coded errors instead of the raw `Failed: <message>` ([errors.md](../../../../../../global/errors.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-ONLINE-ORDERING-MF-01` | P0 | After a failed load the form shows defaults and can **save them over the real config** (it can disable the store or change payment methods). | Block the form on a load error and offer retry. | this page |
| `SETTINGS-ONLINE-ORDERING-MF-02` | P0 | `online` can be ticked with no gateway configured, so customers reach checkout and payment is impossible (no platform fallback). | Validate against `GET …/payment-credentials`. Warn, or refuse `online` unless an enabled Stripe/Razorpay credential with a webhook secret exists. | ORD-15; `payment-credentials.service.ts:142` |
| `SETTINGS-ONLINE-ORDERING-MF-03` | P1 | Prep time 0 is allowed on the client, but the server needs 1–300. | Match the server bounds. | `online-order` DTO |
| `SETTINGS-ONLINE-ORDERING-MF-04` | P1 | The QR code is rendered by a third party (`api.qrserver.com`), which leaks the store URL and adds a dependency. | Generate QR codes locally. | this page |
| `SETTINGS-ONLINE-ORDERING-MF-05` | P2 | The currency symbol comes from a local map with a USD fallback. Errors show as raw "Failed: …". | Shared money formatting. Coded errors. | [formatting.md](../../../../../../global/formatting.md) |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-ONLINE-ORDERING-SA-01` | P0 | "No gateway configured" warning next to `online`, linking to credentials. Also flag `hasWebhookSecret=false` (webhook settlement can't be verified). | Existing: `GET …/payment-credentials` (MANAGER+). | ORD-15 |
| `SETTINGS-ONLINE-ORDERING-SA-02` | P2 | Show that online and QR totals use the same tax source as POS (regime, else the flat rate) and include the taxable service charge. | Existing. | FIX-LOG Decisions 2026-10-05/06 |
