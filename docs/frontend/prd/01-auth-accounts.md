# PRD 01 — Staff auth and account

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section.
- **Customer auth** (storefront Google sign-in and guest checkout, customer sessions, storefront GDPR) is in **PRD 06**; customer phone-OTP sign-in is hidden at launch (decision 2026-10-06 SMS deferred). This PRD covers the staff identity system (Better Auth at `/api/auth`) and the account pages under `/dashboard`.

## 1. Problem and goals

Today 2FA users can't sign in, password reset sends nothing, `returnTo` is an open redirect, enabling 2FA uses the wrong password field, account deletion calls an unconfigured endpoint, and there is no consent or data-export UI (GAPS-02, -03, -04, -58; FE-11).

| # | Goal | Measured by |
|---|---|---|
| G1 | Every staff user, with or without 2FA, can sign in and land where they were going | E2E: password, Google, TOTP, backup code; `returnTo` round-trip |
| G2 | A user who forgot their password can reset it by email code in one page | E2E: request code → enter code + new password → sign in |
| G3 | Account deletion follows the decision: blocked while the user owns an active business, otherwise 30-day grace with cancel | E2E both branches |
| G4 | A user can export their data and view/withdraw every consent type | E2E export download; consent withdraw reflected in `GET /users/me/consents/effective` |
| G5 | No auth page leaks whether an account exists, or redirects off-site | Open-redirect suite and neutral reset copy test |

## 2. Personas and roles

All staff personas (00 §1) use these pages identically; there is no business role on account pages. The only role-dependent behaviour is post-sign-in routing (00 `FND-FR-23`) and the deletion pre-check (owned businesses).

| Capability | Any signed-in staff user | `super_admin` | Anonymous |
|---|---|---|---|
| Sign in, register, verify email, reset password | — (bounced to `/dashboard` / `/admin`, except during maintenance) | same | ✓ |
| Security page (password, 2FA, sessions) | ✓ | ✓ | — |
| Account settings (profile, deletion, export, consent) | ✓ (deletion blocked while owning an active business) | ✓ | — |
| Notification preferences | ✓ | ✓ | — |
| Cookie-consent banner | ✓ | ✓ | ✓ (device-only until signed in) |

Backend: Better Auth routes are mounted outside Nest (`/api/auth/*`, not in `routes.json`); account routes are `/users/me*` and `/users/consent*` (any session). Sources: `current/global/auth-and-session.md`, `current/pages/(auth)/*`, `current/pages/(protected)/dashboard/{security,settings,notifications}`.

## 3. Scope

- **In:**
  | Route | Current doc |
  |---|---|
  | `/login` | [login](../current/pages/(auth)/login/page.md) |
  | `/register` | [register](../current/pages/(auth)/register/page.md) |
  | `/verify-email` | [verify-email](../current/pages/(auth)/verify-email/page.md) |
  | `/forgot-password` (canonical; `/forget-password` 301s here) | [forget-password](../current/pages/(auth)/forget-password/page.md) |
  | `/reset-password` (legacy link flow; redirects) | [reset-password](../current/pages/(auth)/reset-password/page.md) |
  | `/dashboard/security` | [security](../current/pages/(protected)/dashboard/security/page.md) |
  | `/dashboard/settings` | [settings](../current/pages/(protected)/dashboard/settings/page.md) |
  | `/dashboard/notifications` | [notifications](../current/pages/(protected)/dashboard/notifications/page.md) |
  | Cookie-consent banner, consent interstitial, pending-deletion banner (shell components) | [client-storage.md](../current/global/client-storage.md), [errors.md](../current/global/errors.md) §4 |
- **Out / non-goals:** customer auth (PRD 06); billing and subscriptions (PRD 18); admin user management, ban, admin disable-2FA and impersonation start (PRD 18; the impersonation banner is 00 `FND-FR-27`); account language/timezone/date-format preferences (stripped by the DTO until BE-36, GAPS §5); push notifications (GAPS §5); email change (support-only, parity); passkeys, magic links, SSO other than Google.
- **Out at launch (decision 2026-10-06 SMS deferred):** any SMS or phone-number sign-in, verification or 2FA for staff; no SMS is sent from any account page. 2FA is TOTP + backup codes only.

## 4. User stories

- `AUTH-US-01`: As a staff user with 2FA, I want to sign in with my authenticator or a backup code, so that 2FA protects me instead of locking me out.
- `AUTH-US-02`: As a staff user who forgot my password, I want a code by email and to set a new password on the same page, so that I can get back in quickly.
- `AUTH-US-03`: As someone following a link while signed out, I want to land on that page after signing in, so that I don't have to find it again.
- `AUTH-US-04`: As a new owner, I want to register, verify my email and be told what to do next, so that I reach business setup.
- `AUTH-US-05`: As a security-conscious user, I want to see and revoke my sessions and change my password, so that I control access to my account.
- `AUTH-US-06`: As a user leaving the product, I want to request deletion with a grace period I can cancel, and to be told first if I still own a business, so that I don't orphan a business by accident.
- `AUTH-US-07`: As a user, I want to download my data and withdraw consent, so that I can exercise my privacy rights.
- `AUTH-US-08`: As a user, I want my notification choices to reflect what is saved, so that I don't overwrite them with defaults.

## 5. Functional requirements

### 5.1 Sign-in (`/login`)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-01` | Email + password sign-in via `signIn.email`. Branch on the Better Auth error **code**, not message text: `INVALID_EMAIL_OR_PASSWORD` → server message inline; `EMAIL_NOT_VERIFIED` → verification step (AUTH-FR-05) with an OTP auto-sent; `BANNED_USER` → banned notice (server message, support contact); 429/`TOO_MANY_ATTEMPTS` → retry timing (00 §7). | Each code renders its state; no branch depends on message substrings. | `LOGIN-MF-05`, `LOGIN-MF-07`, `LOGIN-SA-02`, GAPS-07, GAPS-21 |
| `AUTH-FR-02` | When sign-in succeeds with `data.twoFactorRedirect: true`, show the second-factor step: 6-digit TOTP (`twoFactor.verifyTotp({code, trustDevice})`) with a "Use a backup code" switch (`twoFactor.verifyBackupCode({code, trustDevice})`) and a "Trust this device for 30 days" checkbox (off by default; 30 days per Q76, revocable from the sessions list, AUTH-FR-21). `INVALID_CODE` / `INVALID_BACKUP_CODE` clear the field and show the message; `INVALID_TWO_FACTOR_COOKIE` (challenge expired) returns to the password step with "Sign in again". Back returns to the password step. No success toast or navigation happens before the second factor succeeds. | E2E: enable 2FA, sign out, sign in with TOTP → lands on `returnTo`; repeat with a backup code (consumed: second use fails); trusted device skips the step on next sign-in for 30 days; after that device's session is revoked from the sessions list, the next sign-in on it asks for the second factor again. | Q76, GAPS-03, `LOGIN-MF-01`, `LOGIN-SA-01`, `DASHBOARD-SECURITY-MF-02`, `-SA-01`, `GLOBAL-AUTH-AND-SESSION-MF-03` |
| `AUTH-FR-03` | After any successful sign-in (password, TOTP, backup code, Google, post-verify), route with 00 `FND-FR-23` using `safeReturnTo` (00 `FND-FR-22`). | Super admin + TOTP → `/admin`; staff with `returnTo=/franchise/x?tab=team` → that URL; `returnTo=//evil.com` → `/dashboard`. | `LOGIN-MF-02`, `LOGIN-MF-03`, GAPS-02 |
| `AUTH-FR-04` | "Continue with Google" calls `signIn.social({provider:'google', callbackURL: window.location.origin + safeReturnTo(returnTo), errorCallbackURL: window.location.origin + '/login'})`. An `?error=` on return shows the provider error. No `PUBLIC_FRONTEND_URL`/localhost fallback. | Callback URL in the request is same-origin; `?error=access_denied` shows "Google sign-in was cancelled". | `LOGIN-MF-06`, `REGISTER-MF-03` |
| `AUTH-FR-05` | Inline email verification (from AUTH-FR-01): email locked, 6-digit OTP (`emailOtp.verifyEmail`), resend (`sendVerificationOtp`, type `email-verification`) with 60 s cooldown; `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS` handled by code. On success return to the password step with "Email verified — sign in". | Unverified user: code sent automatically, verify, then sign in succeeds. | `LOGIN-MF-05` |
| `AUTH-FR-06` | Notices from query params: `reason=session-expired` → "Your session expired — sign in again"; `verified=1` → "Email verified"; `reset=1` → "Password updated". Notices are announced via the live region. | Each param renders its notice once. | GAPS-07, `LOGIN-MF-04`, `GLOBAL-AUTH-AND-SESSION-MF-07` |
| `AUTH-FR-07` | A signed-in user opening any `auth` route is redirected per 00 `FND-FR-23`, except during maintenance, when they may stay to switch account (00 `FND-FR-26`). A banned signed-in user isn't redirected into the app. | During maintenance `/login` renders for a signed-in staff user. | `GLOBAL-APP-SHELL-MF-06`, `GLOBAL-AUTH-AND-SESSION-SA-02` |
| `AUTH-FR-37` | **Remember me** on the email + password form: a checkbox, ticked by default, sent as `rememberMe` with `signIn.email`. Ticked, the session lasts the configured 7 days (`auth.config.ts` `expiresIn`). Unticked, the session cookie is a browser-session cookie (no `Expires`/`Max-Age`), so closing the browser ends it; the help text says "Untick on shared devices such as POS terminals and tablets". The choice carries through the second-factor step (AUTH-FR-02) and the email-verification step (AUTH-FR-05). Google sign-in isn't affected. | <ul><li>E2E, unticked: after sign-in the session cookie has no `Expires`/`Max-Age`.</li><li>Ticked (the default): the cookie expires about 7 days ahead.</li><li>Unticked with 2FA on, after the TOTP step: the cookie still has no `Expires`.</li><li>The checkbox is a labelled `Checkbox` reachable by keyboard.</li></ul> | `LOGIN-SA-03`, design-refs R15 |

### 5.2 Registration and verification (`/register`, `/verify-email`)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-08` | Register with name, email, password, confirm, using the `packages/validation` sign-up schema (name required; email format; password 8–128; confirm matches). A required "I agree to the Terms and Privacy Policy" checkbox (links to `/terms`, `/privacy`) and an optional, unticked "Send me product news" checkbox. `USER_ALREADY_EXISTS*` → "An account with this email already exists — sign in or reset your password" (links). On success → `/verify-email?email=`. | Client rejects a 129-char password; a duplicate email shows the message with links. | `REGISTER-MF-03` |
| `AUTH-FR-09` | Consent is recorded at the first authenticated session (registration doesn't create one because email verification is required): the consent choices from sign-up are held in memory/sessionStorage (device scope, no PII) and posted with `POST /users/consent {consents:[{type:'essential',granted:true},{type:'data_processing',granted:true},{type:'marketing',granted:<choice>}], version}` after first sign-in. Users with no recorded `essential`/`data_processing` consent for the current version (including Google sign-ups and pre-existing users) see a consent interstitial before any staff shell (AUTH-FR-27). | New user: after first sign-in `GET /users/me/consents/effective` shows the three types. | `REGISTER-MF-02`, `GLOBAL-DOMAIN-CONSTANTS-SA-01` |
| `AUTH-FR-10` | `?plan=<slug>` from pricing CTAs is kept as a device-scoped plan intent (registry key, cleared when used or after 7 days). After the user's first business is launched (PRD 02), the billing page opens with that plan preselected; nothing is charged automatically. Unknown slugs are dropped. | Register with `?plan=pro` → after launch, billing shows Pro preselected. | `REGISTER-MF-01` |
| `AUTH-FR-11` | `/verify-email`: if `email` is missing, show an email field; 6-digit code; resend with 60 s cooldown and the 5-minute expiry stated; codes per AUTH-FR-05. On success → `/login?verified=1&email=<email>` (no auto sign-in; backend doesn't set `autoSignInAfterVerification`). | Without `email` the page shows a field; verify → login notice. | `VERIFY-EMAIL-MF-01`, `-MF-02` |

### 5.3 Password reset (email OTP, decided 2026-10-06)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-12` | `/forgot-password` is one page with two steps. **Step 1:** email → `POST /api/auth/forget-password/email-otp {email}`. Whatever the outcome (except 429 and network errors), show the same neutral confirmation: "If an account exists for <email>, we sent a 6-digit code. It expires in 5 minutes." **Step 2:** code + new password + confirm (validation schema: 8–128, match) → `POST /api/auth/email-otp/reset-password {email, otp, password}`. Resend with 60 s cooldown. `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS` handled by code; `PASSWORD_TOO_SHORT/LONG` inline. Success → `/login?reset=1`. A "Back to sign in" link is always present. | E2E: request → read code from the test mailbox → reset → sign in with the new password; an unknown email shows the identical confirmation and timing class. | GAPS-04, `FORGET-PASSWORD-MF-01..04`, `FORGET-PASSWORD-SA-01`, `RESET-PASSWORD-MF-01`, BE-06, FIX-LOG Decision 2026-10-06 |
| `AUTH-FR-13` | Legacy routes: `/forget-password` → 301 `/forgot-password`; `/reset-password` (any `token` or `error=INVALID_TOKEN`) → `/forgot-password` with "Reset links are no longer used — request a code". | Both legacy URLs land on the OTP page with the notice. | `RESET-PASSWORD-MF-01`, `-MF-02` |

### 5.4 Session and sign-out
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-14` | Every staff sign-out entry (account menu, public header, setup wizard, deletion flow) calls `signOutEverywhere()` (00 `FND-FR-76`). | The public-header sign-out clears the same storages as the account menu. | GAPS-06, `GLOBAL-AUTH-AND-SESSION-MF-05`, `-MF-06` |
| `AUTH-FR-15` | Session-check outage and 401 handling follow 00 `FND-FR-21`/`FND-FR-25`. | — | GAPS-07 |

### 5.5 Security page (`/dashboard/security`)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-16` | Change password: current, new (8–128), confirm, and "Sign out other devices" (default on). `changePassword({currentPassword, newPassword, revokeOtherSessions})`. On success clear fields and, if others were revoked, reload the session list. Errors by code (`INVALID_PASSWORD` → inline on current). | After a change with revoke on, the list shows only the current session. | `DASHBOARD-SECURITY-MF-06` |
| `AUTH-FR-17` | Enable 2FA is a guided flow with its **own** password prompt: password → `twoFactor.enable({password})` → show a locally generated QR from `totpURI` plus the copyable secret → 6-digit verify (`verifyTotp`) → show backup codes (copy, download `.txt`, "I've saved these" required to finish). Cancel at any step leaves 2FA off. | E2E: enable from a fresh page load without touching the change-password form; QR scans in an authenticator. | GAPS-03, `DASHBOARD-SECURITY-MF-01`, `-MF-05` |
| `AUTH-FR-18` | Disable 2FA: password prompt + confirmation dialog → `twoFactor.disable({password})`. | 2FA off; next sign-in has no second factor. | `current/pages/(protected)/dashboard/security` |
| `AUTH-FR-19` | Regenerate backup codes (password required) → `twoFactor.generateBackupCodes({password})`; show once with copy/download; warn that old codes stop working. | Old code fails after regeneration. | `DASHBOARD-SECURITY-SA-02` |
| `AUTH-FR-20` | After every 2FA action, re-read `getSession()` (uncached) and render the 2FA state from it. | Enabling in another tab and reloading shows "On". | `DASHBOARD-SECURITY-MF-04` |
| `AUTH-FR-21` | Sessions: `listSessions()`; the current session is identified by matching the id/token from `getSession()`, badged, and its revoke action is replaced by "Sign out" (runs `signOutEverywhere`). Revoke one (`revokeSession({token})`, confirm) and "Sign out all other devices" (`revokeOtherSessions()`); reload after each. Show device/browser (from user agent), created and expires times in the device timezone with the zone shown. Section states per 00 §6. | The current session is never `sessions[0]` by assumption; revoking another session removes it from the list. | GAPS-07, `DASHBOARD-SECURITY-MF-03` |
| `AUTH-FR-22` | Lost-device guidance: the 2FA panel explains backup codes and that support can reset 2FA (no self-serve recovery beyond backup codes). | Copy present with `PUBLIC_SUPPORT_EMAIL`. | `current/pages/(protected)/dashboard/security` known issues |

### 5.6 Account settings (`/dashboard/settings`)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-23` | Profile: name (required, trimmed, ≤ 100) via `updateUser({name})`; email read-only with "Contact support to change" (`mailto:` `PUBLIC_SUPPORT_EMAIL`); photo by **upload** through the shared image endpoint (BE-CAT-02, Cloudinary; Q70/Q18): the file (JPEG/PNG/WebP, ≤ 5 MB before compression) is compressed client-side to a ≤ 1600 px WebP, uploaded, and the returned URL saved via `updateUser({image})`; or remove. Form seeds from the session reactively (00 `FND-FR-33`). | A 6 MB file is rejected inline before upload; a 4000 px JPEG is uploaded as a ≤ 1600 px WebP and the avatar updates without reload; saved name appears in the account menu without reload; until BE-CAT-02 is live the photo control is not rendered (capability `backed:false`). | `DASHBOARD-SETTINGS-MF-04`, Q70, Q18, BE-CAT-02, FIX-LOG 2026-10-06 |
| `AUTH-FR-24` | Language, timezone and date-format preferences are **not rendered** until BE-36 stores them (capability `backed:false`, 00 §4). | No preference controls on the page. | `DASHBOARD-SETTINGS-MF-02`, GAPS-40, BE-36 |
| `AUTH-FR-25` | **Deletion pre-check (decision: blocked while owning an active business; Q69 adds founding franchise owners).** The danger zone loads the businesses the user owns (role `restaurant_owner`, status `active`; from `GET /business` with per-business role, BE-34) and the active franchises the user founded (`GET /franchise`, `ownerId` = user). If any exist, list them with links to transfer ownership (business Team page / franchise console) or delete the business (`/dashboard/businesses`), and keep "Delete account" disabled with "Transfer or delete these first". A server rejection for the same rule (BE-12 code) renders the same list. | User owning one active business can't submit; after deleting it, the action enables. Given a user with no direct business who is the founding owner of an active franchise, the action is disabled and the franchise is listed. | GAPS-58, `DASHBOARD-SETTINGS-SA-01`, BE-12, BE-34, Q69, FIX-LOG Decision 2026-10-06 |
| `AUTH-FR-26` | **Deletion request.** Typed confirmation (`DELETE`) explaining: a 30-day grace period, sign-in still works to cancel, after which the account is anonymised (not "permanent, cannot be undone"). Calls `DELETE /users/me` (202). Never calls Better Auth `deleteUser`. On 202 the page shows the pending state with the scheduled date (`deletionRequestedAt + 30 days`, BE-12) and a Cancel action (`POST /users/me/cancel-deletion`). | E2E: request → pending with date → cancel → normal state; network log has no `/api/auth/delete-user`. | GAPS-58, `DASHBOARD-SETTINGS-MF-01`, `-MF-03`, `-SA-01`, FE-11, BE-12 |
| `AUTH-FR-27` | While deletion is pending, every staff shell shows a persistent banner "Your account will be deleted on <date>" with Cancel. The date comes from the server (BE-12); until BE-12 exposes it, the banner shows only on the settings page after the 202 in that session. | Reload after requesting: banner on dashboard and tenant shells (with BE-12). | GAPS-58, BE-12 |
| `AUTH-FR-28` | **Download my data:** `POST /users/me/export` → save `data` as `account-data-<YYYY-MM-DD>.json` client-side; button busy while running; 429 per 00 §7. | File downloads and parses as JSON. | `DASHBOARD-SETTINGS-SA-02` |
| `AUTH-FR-29` | **Privacy and consent:** show the effective state per type (`GET /users/me/consents/effective`) for `essential` (always on, not withdrawable), `analytics`, `marketing`, `data_processing`; withdraw via `POST /users/consent/:type/revoke` (confirm; for `data_processing`, explain the server's consequence message); grant via `POST /users/consent {consents:[{type, granted:true}], version}`; history list from `GET /users/me/consents` (type, granted/revoked, date, policy version). Types come from `packages/domain` `CONSENT_TYPES`. | Withdraw marketing → effective shows off and history gains a row. | GAPS-58, `DASHBOARD-SETTINGS-SA-03`, `GLOBAL-DOMAIN-CONSTANTS-SA-01` |
| `AUTH-FR-30` | **Consent interstitial** (from AUTH-FR-09): before any staff shell renders, if the effective consent lacks `essential` or `data_processing` for the current policy version, show a blocking page to accept (with Terms/Privacy links) or sign out. | A user with no consent record is held on the interstitial; accepting continues to `returnTo`. | `REGISTER-MF-02` |
| `AUTH-FR-31` | **Cookie-consent banner** (root layout): essential (fixed) and analytics choice, stored as a device key; when signed in, also `POST /users/consent` through the API client (`apiUrl`, fixing FE-04); choices made anonymously are posted at the next sign-in. Analytics scripts load only after `analytics` is granted. | In production config the consent POST goes to `${PUBLIC_API_BASE}/users/consent`; no analytics request before consent. | FE-04, GAPS-52 |

### 5.7 Notification preferences (`/dashboard/notifications`)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `AUTH-FR-32` | Load `GET /users/me/preferences` (uncached) into a `Section`; a failed load shows the error state and disables Save (00 `FND-FR-36`). | Force a 500: toggles not rendered as saved values; Save disabled. | `DASHBOARD-NOTIFICATIONS-MF-01`, GAPS-14 |
| `AUTH-FR-33` | Toggles for every DTO boolean except push: `emailNotifications` (master), `orderAlerts`, `paymentAlerts`, `securityAlerts`, `weeklyDigest`, `marketingEmails`. Sub-toggles are disabled (values kept) while the master is off. Save sends `PATCH /users/me/preferences` and renders the response. | `paymentAlerts` is present and round-trips. | `DASHBOARD-NOTIFICATIONS-SA-02`, `-MF-03` |
| `AUTH-FR-34` | No push toggle at launch (push is out of scope, GAPS §5). | No push control. | `DASHBOARD-NOTIFICATIONS-MF-02`, GAPS-40 |
| `AUTH-FR-35` | The `marketing` consent record is the source of truth (Q68). The marketing toggle renders from effective `marketing` consent, not from `marketingEmails`; turning it on grants and off revokes `marketing` consent, and the same save mirrors `marketingEmails` (consent call first; if it fails, revert the toggle and show the error; never write the preference alone). | Toggle off → `marketing` revoked in effective consent. Given `marketingEmails: true` but `marketing` revoked, the toggle renders off. | `DASHBOARD-NOTIFICATIONS-SA-01`, Q68 |
| `AUTH-FR-36` | **Creating a business cancels a pending deletion (Q69).** While deletion is pending, the business setup wizard (PRD 02) shows before launch: "Creating a business cancels your pending account deletion." After a successful create the server cancels the deletion (BE-12) and the pending-deletion banner (AUTH-FR-27) is gone on the next context load. | Given a pending deletion, when the user launches a business, then the wizard showed the notice, `GET /users/me` returns no `deletionRequestedAt`, and no shell shows the deletion banner. | Q69, BE-12, FIX-LOG 2026-10-06 |

## 6. Data and contracts

**Endpoints**
| Method + path | Use | Contract type |
|---|---|---|
| `POST /api/auth/sign-in/email`, `POST /api/auth/sign-in/social` | Sign-in | Better Auth client (`authClient`), wrapped in `client-core` |
| `POST /api/auth/two-factor/verify-totp`, `/verify-backup-code`, `/enable`, `/disable`, `/generate-backup-codes` | 2FA | Better Auth `twoFactorClient` |
| `POST /api/auth/sign-up/email` | Register | Better Auth |
| `POST /api/auth/email-otp/send-verification-otp`, `/email-otp/verify-email` | Verify | `emailOTPClient` |
| `POST /api/auth/forget-password/email-otp`, `/email-otp/reset-password` | Reset | `emailOTPClient` |
| `GET /api/auth/get-session`, `/list-sessions`; `POST /api/auth/revoke-session`, `/revoke-other-sessions`, `/change-password`, `/update-user`, `/sign-out` | Sessions, profile | Better Auth |
| `DELETE /users/me` (202), `POST /users/me/cancel-deletion` | Deletion | `contract`: `DeletionResponse` (needs `deletionRequestedAt`, BE-12) |
| `POST /users/me/export` | Export | `UserExportResponse {message, data}` |
| `GET /users/me/consents`, `GET /users/me/consents/effective`, `POST /users/consent`, `POST /users/consent/:type/revoke` | Consent | `ConsentRecord`, `EffectiveConsent`, `RecordConsentDto {consents[{type,granted}], version?}` |
| `GET/PATCH /users/me/preferences` | Notification prefs | `UserPreferences` (7 booleans) |
| `GET /business` | Owned-business pre-check | `BusinessSummary` + caller role (BE-34) |

- **Better Auth client config** (`client-core`): base from the API origin; plugins `emailOTPClient`, `twoFactorClient` (no `twoFactorPage` redirect; the page handles `twoFactorRedirect`), `dodopaymentsClient` only where billing needs it. Better Auth error codes used here are pinned in `packages/contract` from `better-auth@1.6.23`: `INVALID_EMAIL_OR_PASSWORD`, `EMAIL_NOT_VERIFIED`, `BANNED_USER`, `TOO_MANY_ATTEMPTS`, `INVALID_CODE`, `INVALID_BACKUP_CODE`, `INVALID_TWO_FACTOR_COOKIE`, `TWO_FACTOR_NOT_ENABLED`, `INVALID_OTP`, `OTP_EXPIRED`, `USER_ALREADY_EXISTS`, `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `INVALID_PASSWORD`.
- **Domain:** `CONSENT_TYPES` (`essential`, `analytics`, `marketing`, `data_processing`), current policy version, plan slugs.
- **Validation:** `signUpSchema`, `signInSchema`, `otpSchema` (6 digits), `passwordSchema` (8–128), `resetSchema`, `profileSchema` (name ≤ 100, https image URL).
- **Client state:** no persisted auth state beyond Better Auth cookies. Registry keys: `device:cookie-consent`, `device:plan-intent` (7-day expiry), `session:pending-signup-consent` (no PII). Queries: `user:preferences`, `user:consents`, `user:sessions` (uncached; invalidated by their mutations).
- **Realtime:** none.

## 7. States and errors

| Screen | Loading | Empty | Error (retry) | Forbidden | Feature-disabled / grace | Offline |
|---|---|---|---|---|---|---|
| Login / register / verify / reset | button busy | — | inline server message; network → "Can't reach the server" | banned notice | n/a | "You're offline" on submit |
| Security | per-section skeleton | sessions: "Only this session" | per section | n/a | n/a | actions disabled |
| Account settings | skeleton for owned-business check and consent | consent history: "No changes yet" | per section; deletion disabled while the pre-check failed | n/a | n/a | actions disabled |
| Notifications | skeleton | — | error + Save disabled | n/a | n/a | Save disabled |

**Codes:** the Better Auth codes in §6 (behaviour in §5); `RATE_LIMITED`/429 (00 §7, countdown); BE-12 owned-business rejection (renders AUTH-FR-25 list); 401 → staff policy.

## 8. Non-functional requirements

- **Security:** no account enumeration on reset (neutral copy, same response class); `safeReturnTo` on every redirect; QR codes generated locally; backup codes and TOTP secrets never stored client-side beyond the open dialog; password fields `autocomplete` set correctly (`current-password`, `new-password`, `one-time-code`).
- **Accessibility:** OTP inputs support paste and screen readers (single labelled field or grouped with one label); step changes move focus to the step heading; countdowns announced politely; keyboard-only sign-in with TOTP passes.
- **Performance:** auth pages ≤ 100 KB JS gzip; no tenant code loaded.
- **PII:** emails shown only to their owner; never logged to telemetry.
- **Timezone:** account pages have no business context; session times use the device zone with the zone label.

## 9. Edge cases

1. **Google sign-in for a 2FA user:** Better Auth may return `twoFactorRedirect` after the OAuth callback; the login page detects the pending challenge on load and shows the second-factor step.
2. **Backup codes exhausted:** the backup path shows "No codes left — contact support" after `INVALID_BACKUP_CODE` and links to support.
3. **Reset requested for a Google-only account (no password):** show the server's response verbatim; the neutral step-1 copy is unchanged.
4. **OTP requested repeatedly:** cooldown 60 s; `TOO_MANY_ATTEMPTS` disables the form until `Retry-After`.
5. **`returnTo` points at an auth route or a deleted business:** auth route → `/dashboard`; deleted business → the tenant "deleted" screen (00 §3.2).
6. **User deletes their last business, then requests account deletion in the same session:** the pre-check re-runs uncached before enabling the action.
7. **Deletion pending and the user creates a business:** creating the business cancels the pending deletion, with notice (Q69, AUTH-FR-36).
8. **Consent interstitial and impersonation:** a super admin impersonating a user isn't shown the interstitial (consent is the user's, not the admin's); the shell shows the impersonation banner only.
9. **Revoking the session in use from another device:** this device's next request is 401 → login with `reason=session-expired`.
10. **Change password with "sign out other devices" while an offline queue exists on another device:** that device's replay pauses on 401 (00 `FND-FR-70`).

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| 2FA detection by error/message, success toast then bounce (`LOGIN-MF-01`) | `twoFactorRedirect` step with TOTP, backup code, trust device | 2FA users locked out |
| `returnTo` raw into `goto` and Google callback (`LOGIN-MF-02`) | `safeReturnTo`, origin-derived callback | Open redirect |
| TOTP skips super-admin routing (`LOGIN-MF-03`) | One post-sign-in router | Consistency |
| `/forget-password` calls a non-existent route (`FORGET-PASSWORD-MF-01`) | Email-OTP reset on one page | Decision 2026-10-06 |
| Verify jumps to `/dashboard` unauthenticated (`VERIFY-EMAIL-MF-01`) | `/login?verified=1` | Avoid bounce |
| No "Remember me"; every session lasts 7 days (`LOGIN-SA-03`) | "Remember me", on by default; unticked gives a browser-session cookie (AUTH-FR-37) | Shared POS terminals and tablets; design-refs R15 |
| `?plan=` ignored (`REGISTER-MF-01`) | Plan intent carried to billing | Pricing CTA works |
| No consent capture (`REGISTER-MF-02`, `DASHBOARD-SETTINGS-SA-03`) | Consent at first sign-in, privacy section, interstitial | GDPR |
| 2FA enable uses the change-password field (`DASHBOARD-SECURITY-MF-01`) | Dedicated password prompt | Enable failed |
| Current session guessed as `sessions[0]` (`DASHBOARD-SECURITY-MF-03`) | Matched by id/token | Wrong badge, self-revoke |
| Account delete via Better Auth `deleteUser` (`DASHBOARD-SETTINGS-MF-01`) | `DELETE /users/me`, grace + cancel, blocked while owning a business | FE-11, Decision 2026-10-06 |
| Preferences saved but stripped (`DASHBOARD-SETTINGS-MF-02`) | Section removed until BE-36 | No fake success |
| Profile photo by URL only (`DASHBOARD-SETTINGS-MF-04`) | Upload through the image endpoint, compressed to WebP | Q70 |
| Notification load failure shows defaults (`DASHBOARD-NOTIFICATIONS-MF-01`) | Error state, Save blocked | Overwrote real prefs |
| Push toggle stores a flag (`DASHBOARD-NOTIFICATIONS-MF-02`) | Removed | Out of scope |
| Cookie consent POST to relative URL (FE-04) | `apiUrl` | 404 in prod |

## 11. Dependencies and open questions

**Backend dependencies**
| BE | Needed for | Status |
|---|---|---|
| BE-06 email-OTP reset (decided) | AUTH-FR-12 | queued; the OTP plugin is already configured, so the frontend can ship against it |
| BE-12 `deletionRequestedAt` on profile, owned-business rule with a code (incl. founding owner of an active franchise), business create cancels a pending deletion, accurate 202 copy | AUTH-FR-25..27, AUTH-FR-36 | fixed (account-area batch) |
| BE-CAT-02 image upload endpoint returning a URL (Cloudinary, 5 MB) | AUTH-FR-23 photo upload | fixed (account-area batch): `POST /uploads/images` |
| BE-34 caller role per business in `GET /business` | AUTH-FR-25 pre-check | not queued |
| BE-36 preferences fields | AUTH-FR-24 (section stays hidden until then) | fixed (account-area batch) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q70 → profile photo is uploaded via the catalog image endpoint (BE-CAT-02; Cloudinary, 5 MB, 1600 px WebP per Q18); AUTH-FR-23.
- Resolved: Q68 → the `marketing` consent record is the source of truth; the preference toggle writes consent; AUTH-FR-35.
- Resolved: Q69 → yes and yes: the founding owner of an active franchise is blocked, and creating a business cancels a pending deletion (with notice); AUTH-FR-25, AUTH-FR-36.
- Resolved: Q76 → trust this device for 30 days, revocable from the sessions list; AUTH-FR-02.

## 12. Release criteria

- [ ] E2E: password sign-in; Google sign-in (stubbed provider); TOTP sign-in; backup-code sign-in (single use); trust device; super-admin routing after TOTP.
- [ ] E2E: open-redirect suite on `returnTo` (login, register, Google callback, every guard).
- [ ] E2E: register → verify (code from test mailbox) → login notice → consent recorded at first sign-in; interstitial for a user without consent.
- [ ] E2E: email-OTP reset end to end; unknown email shows identical copy; resend cooldown; `TOO_MANY_ATTEMPTS`.
- [ ] E2E: enable 2FA from a fresh page, regenerate backup codes, disable 2FA.
- [ ] E2E: sessions — current badge correct, revoke other, sign out all others after password change.
- [ ] E2E: deletion blocked with an owned business and with a founded active franchise; deletion request → pending with date → cancel; creating a business cancels a pending deletion (with BE-12).
- [ ] E2E: profile photo upload compresses to WebP ≤ 1600 px and rejects files over 5 MB (with BE-CAT-02).
- [ ] E2E: data export downloads valid JSON; consent withdraw/grant updates effective state and history.
- [ ] E2E: notification prefs failed load blocks Save; `paymentAlerts` round-trips.
- [ ] Logout from every entry point passes the 00 §11 hygiene test.
- [ ] axe zero serious/critical on all eight routes; keyboard-only sign-in with TOTP and OTP reset.
