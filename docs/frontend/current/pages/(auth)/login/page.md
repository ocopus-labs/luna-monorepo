# Login

- **Route:** `/login` · **File:** `frontend/src/routes/(auth)/login/+page.svelte` (group `+layout.server.ts`)
- **Area:** (auth) / staff sign-in

## Purpose
Staff and admins sign in with email and password or Google. The page also handles a 2FA challenge and verifying an unverified email.

## Access
- **Who:** anonymous. A signed-in user never sees it: `hooks.server.ts` redirects super admins to `/admin` and everyone else to `/dashboard`. During maintenance, non-admins are allowed to stay so they can switch accounts. The group layout repeats this check.
- **Redirects and guards:** none beyond the above.

## Inputs
- **Route params:** none.
- **Query params:**
  - `returnTo`: post-login target. Defaults to `/dashboard`. It is set by the hook (`/login?returnTo=<path+search>`) and by the API client on any browser 401 (`&reason=session-expired`, which this page ignores).
- **Parent layout data used:** none.

## Data loaded
None. The page makes no load calls.

## Client state
- `email`, `password`, `showPassword`.
- `show2FAChallenge` + `totpCode` (digits only, max 6).
- `showVerification` + `otp`. `cooldown` is a 60s resend timer driven by `setInterval` and cleared on destroy.
- Loading flags: `isLoading`, `isSendingOtp`, `isVerifying2FA`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Sign in | email + password | `POST /api/auth/sign-in/email` (`signIn.email`, `callbackURL=returnTo`) | Toast. `goto('/admin')` if `user.role==='super_admin'`, else `goto(returnTo)` | Error code `TWO_FACTOR_REQUIRED`, or a message containing "two factor"/"2fa": show the TOTP step. A message containing "email" + "verified": show the verification step (which auto-sends an OTP). Anything else: "Login failed" toast with the server message. |
| Verify TOTP | `totpCode.length===6` | `POST /api/auth/two-factor/verify-totp` (`twoFactor.verifyTotp`) | Toast, then `goto(returnTo)`. **Doesn't apply the super-admin redirect.** | "Invalid code" toast. The code is cleared. |
| Back to login (from 2FA) | — | — | Hides the TOTP step | — |
| Send/resend verification OTP | email set, not cooling down. Runs automatically when the verification step opens. | `POST /api/auth/email-otp/send-verification-otp` `{email, type:'email-verification'}` | Toast. 60s cooldown. | Toast with the server message |
| Verify email | otp set | `POST /api/auth/email-otp/verify-email` `{email, otp}` | Toast "You can now log in". Returns to the password form. | Toast |
| Continue with Google | — | `authClient.signIn.social({provider:'google', callbackURL: PUBLIC_FRONTEND_URL + returnTo})` → Better Auth redirect | Browser leaves the page | Toast |

## UI states
- Three mutually exclusive modes: password form, TOTP challenge, and email verification. The email field is locked during verification.
- Submit buttons are disabled while their request is in flight. Resend shows a countdown.

## Realtime
None.

## Validation rules
- Client side: only `required` on email and password. TOTP must be 6 digits (non-digits are stripped).
- Server: Better Auth rules (password 8–128, `requireEmailVerification: true`). A banned user gets the configured ban message.

## Navigation
- **Reached from:** hook redirect for protected routes, API-client 401 redirect, public header, `/register`, `/verify-email`, `/reset-password` (after success), the auth `+error` page.
- **Links / goes to:** `/forget-password`, `/register`, `returnTo` / `/dashboard` / `/admin`.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R15](../../../../design-refs/R15-sign-in-split.png)

- **Frame (R15):** split layout with the form on the left and a product panel on the right. The panel holds static copy only, with no data or actions, and is hidden on small screens.
- **Form:** email and password (with reveal); "Forgot password?" goes to `/forget-password` (email-OTP reset); the primary Sign in calls `POST /api/auth/sign-in/email`. Under "or continue with" there is **Google only** (`signIn.social({provider:'google'})`), no Facebook.
- **Steps inside the same frame:** the TOTP / backup-code challenge (on `twoFactorRedirect`) and the email-verification OTP step replace the form in place, with the email shown read-only. The `reason=session-expired` notice also sits above the form here.
- **Footer:** "Don't have an account? Sign up" goes to `/register`.
- **Remember me:** only as `LOGIN-SA-03` (Better Auth `rememberMe`); without it, omit the checkbox.

## Known issues and rebuild notes
- **2FA detection is message-sniffing.** Better Auth's two-factor plugin signals with `twoFactorRedirect: true` in the response data. Detect that explicitly.
- `returnTo` isn't validated. `goto()` of an absolute URL throws, and the Google `callbackURL` concatenates it raw. Only accept same-origin paths that start with a single `/`.
- After TOTP, a super admin goes to `returnTo` instead of `/admin`.
- `reason=session-expired` isn't surfaced. Show a "your session expired" notice.
- The Google callback falls back to `http://localhost:5173` when `PUBLIC_FRONTEND_URL` is unset. Derive it from `window.location.origin`.
- `RATE_LIMITED` (429) from Better Auth isn't distinguished. Session, auth client and error-code handling: see [global/](../../../global/).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `LOGIN-MF-01` | P0 | 2FA users cannot sign in: sign-in returns `twoFactorRedirect: true`, the page only looks for an error, reports success and bounces back to `/login` | Branch on `data.twoFactorRedirect` and show the TOTP step | `login/+page.svelte:75-86`; `lib/auth.ts:9` |
| `LOGIN-MF-02` | P0 | `returnTo` unvalidated and concatenated into the Google `callbackURL` (open redirect) | Accept only same-origin relative paths starting with a single `/` | `login/+page.svelte:19,346-349` |
| `LOGIN-MF-03` | P1 | After TOTP a super admin goes to `returnTo`, not `/admin` | Same post-login routing after password and after TOTP | `login/+page.svelte:113-126` |
| `LOGIN-MF-04` | P1 | `reason=session-expired` ignored | Show "your session expired" | `lib/api/client.ts:34-38` |
| `LOGIN-MF-05` | P1 | Email-unverified detection by message sniffing | Branch on the Better Auth error code | `login/+page.svelte` |
| `LOGIN-MF-06` | P1 | Google `callbackURL` falls back to `http://localhost:5173` | Derive from `window.location.origin` | `PUBLIC_FRONTEND_URL` |
| `LOGIN-MF-07` | P2 | 429 not distinguished | Show retry timing | [errors.md](../../../global/errors.md) |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `LOGIN-SA-01` | P1 | Backup-code sign-in for 2FA users | existing (Better Auth two-factor `verifyBackupCode`) | [auth-and-session.md](../../../global/auth-and-session.md) §5 |
| `LOGIN-SA-02` | P1 | Banned-account message | existing (ban hook at sign-in) | `auth.config.ts` |
| `LOGIN-SA-03` | P2 | "Remember me" (on by default). Unticked, the session cookie ends with the browser session, for shared POS terminals and tablets. | existing: Better Auth `rememberMe` on `POST /api/auth/sign-in/email` (session `expiresIn` 7 days in `auth.config.ts`) | design-refs R15 |
