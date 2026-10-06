# Settings: Payment methods

- **Route:** `/[business]/[slug]/settings/payment-methods` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/payment-methods/+page.svelte` (no load file)
- **Area:** Tenant app / settings / money

## Purpose
Choose the outlet currency and which tenders the till accepts (cash, card, digital).

## Access
- **Who:** staff session. Backend `PATCH /business/:id/settings` allows `restaurant_owner`, `franchise_owner` and `manager`. The UI does no role check.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `business.settings.currency`, `business.settings.paymentMethods`, `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout | `GET /business/slug/:slug/context` | `settings.currency`, `settings.paymentMethods` | `paymentMethods` may be an array or, on older records, a JSON string; both are parsed. |

## Client state
- `currency`: a code from `CURRENCY_CONFIG` (`lib/utils/i18n.ts`, 11 currencies). Defaults to `INR`.
- `enabled{cash, card, digital}`: from saved values. When nothing is saved: cash on, card on, digital off.
- Derived `selected[]`.
- `saving`.

| Method id | Meaning |
|---|---|
| `cash` | Notes and coins (cash drawer) |
| `card` | Card machine or terminal |
| `digital` | UPI, wallets, QR |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change currency, toggle methods | — | none | — | — |
| Save | at least 1 method | `PATCH /business/:id/settings` `{currency, paymentMethods: selected}` (`lib/api/business.ts#updateBusinessSettings`) | Invalidates `app:settings` and `app:business-data`; toast | Toast `Failed to save payment methods: <message>` |

Saving `currency` also mirrors it to the `Restaurant.currency` column on the server.

## UI states
- **No methods selected:** inline warning and save disabled.
- **Saving:** disabled with a label.
- A footer points to "Gateways & UPI" for gateway and UPI setup (text only, no link).

## Realtime
None.

## Validation rules
- Client: at least one method.
- Server: `currency` string (no whitelist); `paymentMethods` string[].

## Navigation
- **Reached from:** settings section nav ("Payment methods").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **One form card:** tender switches from the shared vocabulary (`cash`, `card`, `upi`, `digital`), with at least one on. Each tender that relies on a gateway shows the payments-readiness indicator from `GET …/payment-credentials` and links to credentials (`SETTINGS-PAYMENT-METHODS-SA-01`).
- **Currency:** shown read-only (INR at launch), not a picker.
- **Saving:** the sticky Save sends `PATCH /business/:id/settings {paymentMethods}`.

## Known issues and rebuild notes
- **`settings.paymentMethods` has no consumer.** The page text says only enabled methods appear when closing an order, but no POS or backend code reads this setting. Either wire it into the POS tender list or drop it.
- **Vocabulary mismatch:** onboarding (`business-setup/payment-tax-step.svelte`) writes `cash`/`upi`/`card`, while this page writes `cash`/`card`/`digital`. A business from onboarding shows "digital" as off. Pick one set (shared constant, [domain-constants.md](../../../../../../global/domain-constants.md)).
- **Currency change only relabels** existing prices, with no conversion and no confirmation. Add a confirm step; changing currency with gateways or history in place is risky.
- **Currency is edited here,** but the General page sends `currency` unchanged on its save, so the two can't conflict today. Keep a single owner of `currency` in the rebuild.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENT-METHODS-MF-01` | P1 | `settings.paymentMethods` has no consumer. The page claims it filters the close-order tenders, but it doesn't. | Wire it into the POS tender list, or drop it. | this page |
| `SETTINGS-PAYMENT-METHODS-MF-02` | P1 | Onboarding writes `cash/upi/card` and this page writes `cash/card/digital`. | One shared constant. | [domain-constants.md](../../../../../../global/domain-constants.md) |
| `SETTINGS-PAYMENT-METHODS-MF-03` | P1 | Changing currency relabels prices with no confirmation. The server accepts any string. | Confirm step, with a warning about gateways and history. Restrict to supported codes (backend fix queued). | FIX-LOG queued "currency accepted as any string" |
| `SETTINGS-PAYMENT-METHODS-MF-04` | P2 | The footer mentions "Gateways & UPI" without a link. | Link to `settings/payments`. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-PAYMENT-METHODS-SA-01` | P1 | When `card` or `digital` relies on a gateway, show whether one is configured (link to credentials). | Existing: `GET …/payment-credentials`. | ORD-15 |
