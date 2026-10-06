# Integrations

- **Route:** `/integrations` · **File:** `frontend/src/routes/(public)/integrations/+page.svelte`
- **Area:** (public) / marketing

## Purpose
A catalogue of available and upcoming integrations, grouped by category.

## Access
- **Who:** intended to be anonymous, but **not on the hook's public allowlist**, so anonymous visitors are redirected to `/login`.
- **Redirects and guards:** as above.

## Inputs
None.

## Data loaded
None. A static `categories` array holds the entries, each with a status:

| Category | Live | Coming |
|---|---|---|
| Payments | UPI, Card | Razorpay |
| Tax | GST invoicing | Tally export |
| Hardware | Thermal printers | Barcode scanners |
| Communication | Email | WhatsApp Business |
| Delivery | — | Zomato, Swiggy, ONDC |
| Developer | REST API, Webhooks, MCP Server | — |

## Client state
None.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Contact CTA | — | — | `/contact` | — |
| Pricing CTA | — | — | `/pricing` | — |

## UI states
Static.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** footer.
- **Links / goes to:** `/contact`, `/pricing`.

## Known issues and rebuild notes
- The statuses are stale. Razorpay (online and POS), Stripe and Dodo are implemented, yet Razorpay shows as "coming" and Stripe isn't listed at all.
- Derive the list from a maintained config.
- The page needs an anonymous route.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `INTEGRATIONS-MF-01` | P1 | Anonymous visitors bounce to `/login` | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `INTEGRATIONS-MF-02` | P1 | Statuses stale: Razorpay shown as "coming", Stripe and Dodo missing | Maintained config reflecting shipped gateways | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
