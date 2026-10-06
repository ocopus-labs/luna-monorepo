# Privacy policy

- **Route:** `/privacy` · **File:** `frontend/src/routes/(public)/privacy/+page.svelte`
- **Area:** (public) / legal

## Purpose
The static privacy policy. It has 10 sections (collection, use, sharing, security, retention, rights, cookies, children, changes, contact `privacy@posplatform.in`) and reads "Last updated: February 2026".

## Access
- **Who:** intended to be anonymous, but **not on the hook's public allowlist**, so anonymous visitors are redirected to `/login`. The customer `AuthModal` links here, so storefront customers hit a staff login.
- **Redirects and guards:** as above.

## Inputs
None.

## Data loaded
None. The page is static markup.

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
- **Must be anonymous.** It is linked from the customer sign-in consent text.
- The policy should describe the end-customer data rights that exist in the backend (`POST /customer-auth/me/export`, `DELETE /customer-auth/me`) and the staff equivalents (`/users/me/export`, `DELETE /users/me`). None of them have UI yet (FE contract §2).
- Have legal review it before launch.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `PRIVACY-MF-01` | P1 | Anonymous visitors (including storefront customers from the sign-in consent link) bounce to staff `/login` | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `PRIVACY-MF-02` | P1 | Policy does not describe the data rights the backend implements | Describe customer export/delete (30-day grace, cancel) and staff export/delete | `customer-me.controller.ts:82-98` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
