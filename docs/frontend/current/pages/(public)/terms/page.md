# Terms of service

- **Route:** `/terms` · **File:** `frontend/src/routes/(public)/terms/+page.svelte`
- **Area:** (public) / legal

## Purpose
The static terms of service. It has 12 sections (acceptance, accounts, use, subscription and billing, data, availability, IP, liability, termination, governing law, changes, contact `legal@posplatform.in`) and reads "Last updated: February 2026".

## Access
- **Who:** intended to be anonymous, but **not on the hook's public allowlist**, so anonymous visitors are redirected to `/login`. It is linked from the customer `AuthModal`.
- **Redirects and guards:** as above.

## Inputs
None.

## Data loaded
None. The page is static.

## Client state
None.

## User actions
None.

## UI states
Static.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** footer, customer `AuthModal`.
- **Links / goes to:** none.

## Known issues and rebuild notes
- Must be anonymous.
- Have legal review it before launch.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TERMS-MF-01` | P1 | Anonymous visitors bounce to `/login` | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `TERMS-MF-02` | P2 | Legal review pending | Reviewed copy before launch | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
