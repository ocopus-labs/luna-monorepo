# Settings: Payment gateway credentials

- **Route:** `/[business]/[slug]/settings/payments/credentials` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/payments/credentials/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / money (gateways)

## Purpose
Store this business's own Stripe, Razorpay (and Dodo) keys: enable/disable, test/live mode, public key, secret key, webhook secret. Verify the connection, and copy the per-business webhook URL to paste into the provider dashboard.

## Access
- **Who:** staff session. Backend:
  - `GET /payment-credentials` and `POST /:provider/verify`: `super_admin`, `franchise_owner`, `restaurant_owner`, `manager`.
  - `PUT /:provider` and `DELETE /:provider`: **owners only** (`super_admin`, `franchise_owner`, `restaurant_owner`). Managers can view and verify but get 403 on save and delete.
- **UI gating:** none.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`.
- **Env:** `PUBLIC_BACKEND_URL` is the public backend origin used in the displayed webhook URLs ([pwa-and-platform.md](../../../../../../../global/pwa-and-platform.md)). When unset, the page uses `window.location.origin` with `:5173` replaced by `:3000` (dev only).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:payment-credentials')`) | `GET /business/:businessId/payment-credentials` (`lib/api/payment-credentials.ts#getPaymentCredentials`) | `{credentials: MaskedPaymentCredential[]}` | Error → `[]` plus `credentialsError` banner |

`MaskedPaymentCredential`:
- `provider` (`stripe`/`razorpay`/`dodo`), `enabled`, `mode` (`test`/`live`)
- `publishableKey?` (Stripe), `keyId?` (Razorpay)
- `secretKeyLastFour?`, `hasSecretKey`, `hasWebhookSecret`, `lastVerifiedAt?`
- `source`: `business`, `platform` or `none`. **Secrets are never returned.**

## Client state
- `forms[provider]`:
  - Editable: `enabled`, `mode`, `publishableKey`, `keyId`, `secretKey`, `webhookSecret`
  - UI and in-flight flags: `expanded`, `saving`, `verifying`, `deleting`
  - Saved baselines for dirty detection
- `$effect` re-syncs the editable values from credentials on every load. Secret inputs always start empty, and their placeholders show `••••<last4>` or "saved".
- `isDirty(provider)`: any non-secret field changed, or any secret typed.

Provider metadata (static):

| Provider | Public key field | Webhook URL shown | Customer-facing |
|---|---|---|---|
| `stripe` | Publishable key (`pk_…`) | `${backend}/webhook/stripe/:businessId` | yes |
| `razorpay` | Key ID (`rzp_…`) | `${backend}/webhook/razorpay/:businessId` | yes |
| `dodo` | — | `${backend}/webhook/dodo` (shared, platform-level) | no (subscription billing) |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Expand/collapse provider | — | none | — | — |
| Save | `isDirty` | `PUT /business/:businessId/payment-credentials/:provider` (`#updatePaymentCredential`) — see the payload note below | Clears secret inputs; toast; invalidate | Toast `userFriendlyError` (403 for managers) |
| Verify | credential exists and `source !== 'none'` | `POST …/payment-credentials/:provider/verify` `{}` (`#verifyPaymentCredential`) | `success` → toast and invalidate (updates `lastVerifiedAt`) | `success:false` → toast with `error`; exception → toast |
| Delete | `source === 'business'`; confirm | `DELETE …/payment-credentials/:provider` (`#deletePaymentCredential`) | Form reset; toast; invalidate | Toast |
| Copy webhook URL | — | clipboard | Toast | Toast |
| Open provider dashboard | — | external link (API keys page) | — | — |

Save payload: always `{enabled, mode}`. It adds `publishableKey` (Stripe) or `keyId` (Razorpay) only when changed, and `secretKey` / `webhookSecret` only when non-blank.

## UI states
- **Per provider:** a status label (`none` → not configured; `platform` → using platform defaults; `business` → active or inactive), a test/live label when active, and "Verified <date>".
- **Dodo** is marked platform-only, with a note that its webhook is shared.
- **Load error:** banner.
- **In-flight:** the matching control is disabled.

## Realtime
None. The webhooks themselves drive settlement server-side.

## Validation rules
- Client: none (no key-format checks).
- Server:
  - `mode ∈ {test, live}`; other fields are optional strings or booleans.
  - `provider ∈ {stripe, razorpay, dodo}`.
  - Secrets are encrypted at rest.

## Navigation
- **Reached from:** [`settings/payments`](../page.md) ("Manage credentials").
- **Links / goes to:** provider dashboards (external).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../../design-refs/README.md)): [R13](../../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Provider cards:** one each for Razorpay and Stripe; Dodo is hidden. The card header shows readiness from `GET …/payment-credentials`: not configured, test mode, live, or webhook secret missing (a blocking warning).
- **Mode:** test vs live as a two-option radio group, with the key-prefix check against the chosen mode.
- **Webhook:** the webhook URL (built from `PUBLIC_BACKEND_URL`) with copy, plus the events to subscribe (`SETTINGS-PAYMENTS-CREDENTIALS-SA-01`).
- **Actions:** the footer holds Save (owners only, `PUT`) and Verify (owners and managers, `POST …/verify`). Delete is a destructive action outside the footer.
- **Readiness:** each provider's state feeds the settings readiness count (`SETTINGS-SA-04`).

## Known issues and rebuild notes
- **No platform-collect fallback (ORD-15):** Stripe and Razorpay charges must settle into the business's own account.
  - A business without its own enabled keys has **no** online or POS gateway payment, unless the deployment sets `PAYMENTS_ALLOW_PLATFORM_COLLECT=true`.
  - `source: 'platform'` therefore now appears only for Dodo, or when that flag is set.
  - The delete confirmation still says payments "will fall back to platform defaults". Reword it to "will be unavailable".
- **Webhook secret:** Stripe and Razorpay clients are built with `webhookSecret` from the credential (`stripe.gateway.ts:64`, `razorpay.service.ts:99`). Without one, a business's webhooks can't be signature-verified. Stripe POS and online payments settle **only** by webhook, so they never settle.
- **Per-business webhooks are required for settlement.** Stripe settles server-side via `/webhook/stripe/:businessId`; Razorpay `payment.captured`/`order.paid` arrive at `/webhook/razorpay/:businessId`. The rebuild should:
  - show a clear "webhook secret missing" warning (`hasWebhookSecret=false`)
  - build the URL from `PUBLIC_BACKEND_URL`, since the `:5173`→`:3000` fallback is wrong in prod
- **Role-gate edits:** save and delete are owners-only. Make the page read-only for managers (they can still verify).
- **Validate key prefixes client-side,** and warn when the key prefix and mode disagree (e.g. a `pk_live_` key with `mode=test`).
- **Consider hiding Dodo:** it's platform billing and not tenant-configurable in practice.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENTS-CREDENTIALS-MF-01` | P0 | Nothing warns when `hasWebhookSecret=false` on an enabled Stripe or Razorpay credential. Payments can be taken and never settle. | Blocking warning per provider: "webhook secret missing — payments won't be confirmed". | `stripe.gateway.ts:64`; FIX-LOG payments batch |
| `SETTINGS-PAYMENTS-CREDENTIALS-MF-02` | P0 | The webhook URL falls back to `origin` with `:5173`→`:3000`, which is wrong in prod. The admin pastes a dead URL into Stripe/Razorpay. | Build `/webhook/{stripe,razorpay}/:businessId` from `PUBLIC_BACKEND_URL`. Refuse to show it if unset in prod. | [pwa-and-platform.md](../../../../../../../global/pwa-and-platform.md) |
| `SETTINGS-PAYMENTS-CREDENTIALS-MF-03` | P1 | The delete copy says payments "fall back to platform defaults". With ORD-15 they become unavailable. | Reword. Warn that online payment and prepaid QR will stop. | ORD-15 |
| `SETTINGS-PAYMENTS-CREDENTIALS-MF-04` | P1 | Managers can edit, and save/delete 403. | Read-only for managers (verify is allowed). Owners only for `PUT`/`DELETE`. | `payment-credentials.controller.ts:51`, `:75` |
| `SETTINGS-PAYMENTS-CREDENTIALS-MF-05` | P2 | No key-prefix or mode checks. Dodo is shown as configurable. | Validate `pk_`/`sk_`/`rzp_` prefixes against the mode. Hide Dodo. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENTS-CREDENTIALS-SA-01` | P0 | Per provider (Razorpay and Stripe): the exact webhook URL, the events to subscribe (Razorpay `payment.captured`, `order.paid`; Stripe payment-intent events) and a missing-secret warning. | Existing (`hasWebhookSecret`, per-business webhook routes). | FIX-LOG C2 and payments batch |
| `SETTINGS-PAYMENTS-CREDENTIALS-SA-02` | P1 | Gateway-error handling elsewhere refers to `PAYMENTS_UNAVAILABLE` / `GATEWAY_*`. Link those states back here ("configure a gateway"). | Existing error codes. | README error codes |
