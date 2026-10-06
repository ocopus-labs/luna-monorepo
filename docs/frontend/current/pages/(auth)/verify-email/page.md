# Verify email

- **Route:** `/verify-email?email=…` · **File:** `frontend/src/routes/(auth)/verify-email/+page.svelte`
- **Area:** (auth) / sign-up verification

## Purpose
Enter the 6-digit code emailed at sign-up to verify the account.

## Access
- **Who:** anonymous. Signed-in users are redirected by `hooks.server.ts`.
- **Redirects and guards:** none. Without `email`, the copy reads "your email address" and both verify and resend are silent no-ops.

## Inputs
- **Query params:** `email` (set by `/register`).

## Data loaded
None. The page doesn't auto-send a code; it relies on the one sent at sign-up.

## Client state
`otp` (digits only, max 6), `cooldown` (60s after a resend), `isVerifying`, `isSending`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Verify | otp + email | `POST /api/auth/email-otp/verify-email` `{email, otp}` | Toast. Full reload to `/dashboard` (`window.location.href`). | Toast |
| Resend | email, not cooling down | `POST /api/auth/email-otp/send-verification-otp` `{email, type:'email-verification'}` | Toast. 60s cooldown. | Toast |

## UI states
Resend shows "Resend (Ns)" while cooling down. Verify is disabled until a code is entered.

## Realtime
None.

## Validation rules
6 numeric digits. The OTP expires after 5 minutes (backend `expiresIn: 300`).

## Navigation
- **Reached from:** `/register`.
- **Links / goes to:** `/dashboard`, `/login`.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R15](../../../../design-refs/R15-sign-in-split.png)

- **Frame:** the same split frame as [login](../login/page.md). The form side holds a 6-digit code input, Verify (`POST /api/auth/email-otp/verify-email`) and Resend with its 60 s cooldown.
- **Email:** shown read-only from `?email`. Without it, an email field is shown instead (`VERIFY-EMAIL-MF-02`).
- **On success:** go to `/login?verified=1` and show "verified, please sign in" in the same frame (`VERIFY-EMAIL-MF-01`).
- **Footer:** a back-to-login link.

## Known issues and rebuild notes
- After verifying, the user **isn't signed in**: the backend doesn't set `autoSignInAfterVerification`. The jump to `/dashboard` therefore bounces to `/login?returnTo=/dashboard`.
  - Either go to `/login` with a "verified, please sign in" notice, or enable auto sign-in on the backend.
- If `email` is missing, show an email field instead of silently doing nothing.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `VERIFY-EMAIL-MF-01` | P1 | After verifying, the user is not signed in, so the jump to `/dashboard` bounces to `/login` | Go to `/login` with a "verified, please sign in" notice (or enable `autoSignInAfterVerification` on the backend) | `backend/src/lib/auth/auth.config.ts` |
| `VERIFY-EMAIL-MF-02` | P1 | Without `email`, verify and resend silently do nothing | Show an email field | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
