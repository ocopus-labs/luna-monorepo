# Reset password

- **Route:** `/reset-password?token=…` · **File:** `frontend/src/routes/(auth)/reset-password/+page.svelte`
- **Area:** (auth) / account recovery

## Purpose
Set a new password using the token from a reset email.

## Access
- **Who:** anonymous. Signed-in users are redirected by `hooks.server.ts`.
- **Redirects and guards:** without a `token` query param, the page shows an "Invalid or missing reset token" state with a link to `/forget-password`.

## Inputs
- **Query params:** `token` (required).

## Data loaded
None. The token isn't pre-validated.

## Client state
`password`, `confirmPassword`, the show toggles, `passwordError`, `isLoading`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Reset password | Password ≥ 8 and matches the confirmation | `POST /api/auth/reset-password` `{newPassword, token}` (`authClient.resetPassword`) | Toast, then `goto('/login')` after 2s | Toast with the server message (for example, an expired token) |

## UI states
Form or invalid-token state. Inline error or "passwords match" hint. A strength meter. The button is disabled while in flight.

## Realtime
None.

## Validation rules
Required, ≥ 8 characters, and must match the confirmation. The server enforces 8–128.

## Navigation
- **Reached from:** the reset email link (`redirectTo` set by `/forget-password`).
- **Links / goes to:** `/login`, `/forget-password`.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R15](../../../../design-refs/R15-sign-in-split.png)

- **If the link flow is kept:** the same split frame as [login](../login/page.md), with new password and confirm on the form side. A missing token or `?error=INVALID_TOKEN` replaces the form with a "request a new link" action to `/forget-password`.
- **If the OTP reset is adopted:** this route redirects to `/forget-password` and has no frame of its own.
- **Footer:** a back-to-login link. No Google button.

## Known issues and rebuild notes
- It is unreachable today because no reset email is ever sent (see [forget-password](../forget-password/page.md)). If the rebuild uses the email-OTP reset, this page merges into the request page.
- Better Auth's link flow redirects to `redirectTo?token=…`, or to `?error=INVALID_TOKEN` on a bad link. Handle the `error` param.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `RESET-PASSWORD-MF-01` | P0 | Unreachable: no reset email is ever sent (see `FORGET-PASSWORD-MF-01`) | Either merge into the OTP reset page or make the link flow work end to end | [forget-password](../forget-password/page.md) |
| `RESET-PASSWORD-MF-02` | P1 | Better Auth `?error=INVALID_TOKEN` not handled | Show an expired/invalid-link state with "request a new one" | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
