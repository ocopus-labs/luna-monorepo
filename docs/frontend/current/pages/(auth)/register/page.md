# Register

- **Route:** `/register` · **File:** `frontend/src/routes/(auth)/register/+page.svelte`
- **Area:** (auth) / staff sign-up

## Purpose
Create a staff (business-owner) account with email and password, or with Google.

## Access
- **Who:** anonymous. Signed-in users are redirected to `/dashboard` or `/admin` by `hooks.server.ts`.
- **Redirects and guards:** none.

## Inputs
- **Route params:** none.
- **Query params:** none are read. The pricing page links to `/register?plan=pro`, but `plan` is **ignored**.
- **Parent layout data used:** none.

## Data loaded
None.

## Client state
`name`, `email`, `password`, `confirmPassword`, the show/hide toggles and `isLoading`. Nothing is persisted.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Create account | Passwords match and are at least 8 characters | `POST /api/auth/sign-up/email` (`signUp.email({email,password,name,callbackURL:'/dashboard'})`) | Toast "check your email". `goto('/verify-email?email=<email>')` | "Registration failed" toast with the server message |
| Continue with Google | — | `authClient.signIn.social({provider:'google', callbackURL: PUBLIC_FRONTEND_URL + '/dashboard'})` | Redirect | Toast |

## UI states
Submit is disabled while in flight. An inline mismatch hint appears when the confirmation is set and differs. A password-strength meter is shown (informational only).

## Realtime
None.

## Validation rules
- Client: name, email and password are `required`. Password length ≥ 8 and the two passwords must match (toasts).
- Server: Better Auth (8–128 chars, unique email). The backend sends the email-OTP verification (`overrideDefaultEmailVerification: true`) and a welcome email.

## Navigation
- **Reached from:** landing, about and pricing CTAs, `/login`.
- **Links / goes to:** `/login`, `/verify-email?email=…`, `/dashboard` (Google).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R15](../../../../design-refs/R15-sign-in-split.png)

- **Frame (R15):** split layout with the form on the left and a product panel on the right. The panel holds static copy only, with no data or actions, and is hidden on small screens. It is the same frame as [login](../login/page.md).
- **Form:** name, email, password and confirm, and the terms/privacy consent (`REGISTER-MF-02`) above the primary "Create account" (`POST /api/auth/sign-up/email`). **Google is the only** alternative.
- **After submit:** the verify-email step opens in the same frame (`/verify-email?email=…`).
- **Footer:** "Already have an account? Sign in" goes to `/login`.

## Known issues and rebuild notes
- Carry `?plan=` through onboarding, or drop it from the pricing CTAs.
- No max-length check (server max is 128).
- Terms/privacy consent isn't captured at sign-up. The consent routes have no UI caller (`docs/api-audit/09-frontend-contract.md` §2).
- Same `PUBLIC_FRONTEND_URL` localhost fallback as [login](../login/page.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `REGISTER-MF-01` | P1 | `?plan=` from pricing CTAs is ignored | Carry the chosen plan into onboarding and billing, or drop it from the CTAs | `pricing.ts` `TIER_COPY.href` |
| `REGISTER-MF-02` | P1 | Terms/privacy consent not captured | Record consent at sign-up via `POST /users/consent` | `docs/api-audit/09-frontend-contract.md` §2 |
| `REGISTER-MF-03` | P2 | No max-length check (server max 128); Google callback localhost fallback | Client max 128; origin-derived callback | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
