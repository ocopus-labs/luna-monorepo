# Forgot password

- **Route:** `/forget-password` (alias `/forgot-password` → 301 here via `(auth)/forgot-password/+page.server.ts`) · **File:** `frontend/src/routes/(auth)/forget-password/+page.svelte`
- **Area:** (auth) / account recovery

## Purpose
Request a password-reset email.

## Access
- **Who:** anonymous. Signed-in users are redirected by `hooks.server.ts`.
- **Redirects and guards:** none.

## Inputs
None.

## Data loaded
None.

## Client state
`email`, `emailError`, `isLoading`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Send reset link | email passes the regex | `POST /api/auth/forget-password` `{email, redirectTo: origin + '/reset-password'}` (`authClient.forgetPassword`, cast `as any`) | Toast "reset email sent". The field is cleared and the user stays on the page. | Toast with the server message |

## UI states
Inline field error. The button is disabled with a "Sending…" label while in flight. There is no persistent "check your inbox" state.

## Realtime
None.

## Validation rules
Email is required and must match `^[^\s@]+@[^\s@]+\.[^\s@]+$`.

## Navigation
- **Reached from:** `/login` ("Forgot your password?"), `/reset-password` (invalid token), `/forgot-password`.
- **Links / goes to:** nothing. There is no link back to `/login`.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R15](../../../../design-refs/R15-sign-in-split.png)

- **Frame (R15):** split layout with the form on the left and a product panel on the right. The panel holds static copy only, with no data or actions, and is hidden on small screens. It is the same frame as [login](../login/page.md).
- **Form side:** the two-stage OTP reset. First the email (`POST /api/auth/forget-password/email-otp`), then a neutral "if an account exists, we sent a code" message, then the code, new password and confirm (`POST /api/auth/email-otp/reset-password`).
- **Resend:** a cooldown and 429 retry timing under the code field.
- **Footer:** where R15 has "Sign up", a back-to-login link (`FORGET-PASSWORD-MF-04`). No Google button on this page.

## Known issues and rebuild notes
- **The flow is broken end to end.** The backend's Better Auth 1.6 has no `/forget-password` route. The link flow is `/request-password-reset`, and it also needs `emailAndPassword.sendResetPassword`, which `backend/src/lib/auth/auth.config.ts` doesn't configure. Every request fails (the page also calls `authClient.forgetPassword` through an `as any` cast, `forget-password/+page.svelte:42`, so a missing client method throws before any request).
  - The only working reset path the backend offers is the email-OTP plugin: `POST /api/auth/forget-password/email-otp` `{email}`, then `POST /api/auth/email-otp/reset-password` `{email, otp, password}`.
  - **Rebuild:** either configure `sendResetPassword` and call `requestPasswordReset`, or switch to the OTP reset (one page: email, then code plus new password). Coordinate with the backend.
- Show the same success message whether or not the account exists (no enumeration), and add a back-to-login link.
- Pick one route spelling.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FORGET-PASSWORD-MF-01` | P0 | Password reset is dead: the page calls `forgetPassword` (no such Better Auth 1.6 route) and the backend configures no `sendResetPassword`, so no email is ever sent | Use the working email-OTP reset: `POST /api/auth/forget-password/email-otp {email}`, then `POST /api/auth/email-otp/reset-password {email, otp, password}` (or configure `sendResetPassword` and call `requestPasswordReset`) | `forget-password/+page.svelte:42`; `backend/src/lib/auth/auth.config.ts:64-69,112-120` |
| `FORGET-PASSWORD-MF-02` | P1 | Success toast differs from failure, so account existence can leak; no persistent "check your inbox" state | Same neutral confirmation whether or not the account exists; persistent sent state with resend cooldown | this page |
| `FORGET-PASSWORD-MF-03` | P1 | `RATE_LIMITED` / 429 shown as a generic failure | Show when to retry | [errors.md](../../../global/errors.md) |
| `FORGET-PASSWORD-MF-04` | P2 | No link back to `/login`; two route spellings | Back-to-login link; one canonical route | `(auth)/forgot-password/+page.server.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FORGET-PASSWORD-SA-01` | P1 | Single-page OTP reset (email, then code + new password) with 5-minute expiry and resend | existing (email-OTP plugin, `type: forget-password`) | `auth.config.ts:112-120` |
