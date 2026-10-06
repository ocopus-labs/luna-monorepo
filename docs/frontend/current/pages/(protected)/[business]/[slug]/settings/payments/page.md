# Settings: Gateways & UPI (payment settings)

- **Route:** `/[business]/[slug]/settings/payments` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/payments/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / money

## Purpose
Configure UPI QR payments (VPA and merchant name, with a QR preview) and table-QR self-ordering (on/off, prepay vs. postpay). Links to gateway credentials.

## Access
- **Who:** staff session. Backend:
  - `GET`/`PUT /qr/settings`: `super_admin`, `franchise_owner`, `restaurant_owner`, `manager`.
  - `POST /qr/payment`: the same roles plus `staff`.
  - `GET`/`PUT /ordering/settings`: the same as `qr/settings`.
- **UI gating:** none.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`, `businessType`, `business.slug`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/qr/settings` (`lib/api/qr.ts#getUpiSettings`) | `{settings: {enabled, vpa, merchantName}}` | If this fails, **both** settings objects are `null`. The UPI area shows a load failure, and the self-ordering switches show defaults (off). |
| load, in parallel | `GET /business/:businessId/ordering/settings` (`lib/api/customer-order.ts#getOrderingSettings`) | `{settings: {selfOrderEnabled, requirePrepayment, …}}` | Its own error → defaults to `false/false` |
| mount and after UPI save (if enabled with a VPA) | `POST /business/:businessId/qr/payment` `{amount: 1.0, transactionNote: 'Test QR'}` (`#generatePaymentQr`) | QR preview `dataUrl` | Failure → no preview |

## Client state
- UPI form: `enabled`, `vpa`, `merchantName`, synced via `$effect`. `isSaving`.
- QR preview: `previewQr`, `isLoadingPreview`.
- Self-ordering: `selfOrderEnabled`, `requirePrepayment`, `isSavingOrdering`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Manage credentials | — | link to `settings/payments/credentials` | — | — |
| Save UPI settings | UPI loaded | `PUT /business/:businessId/qr/settings` `{enabled, vpa, merchantName}` (`#updateUpiSettings`) | Toast; `invalidateAll()`; regenerates the preview when enabled | Toast `userFriendlyError` (e.g. invalid VPA) |
| Save ordering settings | — | `PUT /business/:businessId/ordering/settings` `{selfOrderEnabled, requirePrepayment}` (`#updateOrderingSettings`) | Toast; `invalidateAll()` | Toast |

## UI states
- **UPI load failure:** message in place of the UPI section and its save control.
- **UPI off:** merchant fields and preview are hidden (but still saved as-is).
- **Preview:** loading, image, or placeholder.
- **Self-ordering off:** prepayment section hidden. When on, a how-it-works list explains the prepay vs. postpay flow (generate table QRs under Tables › Layout).

## Realtime
None. `invalidateAll()` re-runs every load, including the `[slug]` layout.

## Validation rules
- Client: merchant name `maxlength 50`. VPA isn't checked.
- Server:
  - `vpa` must match `^[\w.-]+@[\w]+$` ("Invalid UPI VPA format (e.g., merchant@upi)")
  - `merchantName` ≤ 50
  - QR `amount` ≥ 0.01

## Navigation
- **Reached from:** settings section nav ("Gateways & UPI").
- **Links / goes to:** [`settings/payments/credentials`](credentials/page.md).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Two cards with independent loads and saves:** UPI (switch, VPA checked with the server pattern, merchant name, QR preview; `PUT …/qr/settings`) and QR self-ordering (`PUT …/ordering/settings`).
- **Payment timing (R13 radio cards):** "Pay first" vs "Pay later" as radio cards (`requirePrepayment`). "Pay first" is disabled with a reason unless a gateway or UPI is ready (`SETTINGS-PAYMENTS-MF-01`).
- **Gateway summary card:** per-provider readiness, linking to [credentials](credentials/page.md) (`SETTINGS-PAYMENTS-SA-01`).

## Known issues and rebuild notes
- **Split the page:** it mixes two unrelated concerns, UPI tender and QR self-ordering (which belongs with tables or online ordering). Each has its own save.
- **Validate the VPA client-side** with the same pattern as the server.
- **Preview label:** it says "test amount: 1.00 INR" regardless of currency. UPI is India-only, so hide this section for non-INR businesses.
- **`requirePrepayment` needs a working payment path.** With no gateway keys there's no platform fallback (ORD-15), so prepay relies on UPI or self-reported payment. Self-reports now need staff confirm/reject (README "Rebuild requirements").
- **Reload scope:** replace `invalidateAll()` with targeted invalidation.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENTS-MF-01` | P0 | Prepayment can be required with no working payment path: no gateway, UPI off. Customers then can't complete QR orders, or rely on unconfirmed self-reports. | Block or warn on `requirePrepayment` unless a gateway or UPI is configured. Point staff to self-report confirm/reject. | ORD-15; C3 (FIX-LOG) |
| `SETTINGS-PAYMENTS-MF-02` | P1 | If the UPI load fails, the self-ordering switches show defaults and can be saved over the real values. | Load and save each section independently. Block a section whose load failed. | this page |
| `SETTINGS-PAYMENTS-MF-03` | P1 | The VPA isn't validated client-side. The preview label says INR. UPI is shown for non-INR businesses. | Same regex as the server (`^[\w.-]+@[\w]+$`). Hide UPI unless the currency is INR. | `qr` DTO |
| `SETTINGS-PAYMENTS-MF-04` | P2 | `invalidateAll()` after each save. | Targeted invalidation. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENTS-SA-01` | P1 | Gateway summary per provider: configured or not, enabled, mode, webhook secret present. Links to credentials. | Existing: `GET …/payment-credentials`. | ORD-15 |
