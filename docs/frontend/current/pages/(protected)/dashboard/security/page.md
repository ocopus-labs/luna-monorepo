# Security

- **Route:** `/dashboard/security` · **File:** `frontend/src/routes/(protected)/dashboard/security/+page.svelte`
- **Area:** `(protected)/dashboard` › account

## Purpose
Lets the user change their password, turn TOTP two-factor authentication on or off, and review or revoke their sign-in sessions.

## Access
- **Who:** any signed-in staff user.
- **Redirects and guards:** inherited (login redirect).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** none.

## Data loaded
Every call goes through the Better Auth client (`lib/auth.ts`, plugin `twoFactorClient`). It's mounted at `/api/auth/*` outside Nest, so none of these routes are in `routes.json`. See [auth-and-session.md](../../../../global/auth-and-session.md).

| When | Call | Purpose | Notes |
|---|---|---|---|
| `onMount` | `authClient.listSessions()` → `GET /api/auth/list-sessions` | Session list | Errors are only logged |
| `onMount` | `authClient.getSession()` → `GET /api/auth/get-session` | Reads `user.twoFactorEnabled` | Errors are ignored, and 2FA is then treated as off |

## Client state
- **Password:** `currentPassword`, `newPassword`, `confirmPassword`, three show/hide flags, `revokeOtherOnChange` and `isChangingPassword`.
- **Sessions:** `sessions[]`, `isLoadingSessions`, `isRevokingAll`, `revokingSessionId`.
- **2FA:** `twoFactorEnabled`, `totpUri`, `backupCodes[]`, `verifyCode`, `disablePassword`.
- **2FA view flags:** `show2FASetup`, `showBackupCodes`, `showDisable2FA`. These run the 2FA panel as a small state machine: idle → setup (secret + verify) → backup codes → idle, or idle → disable-confirm → idle.
- **Derived per session:** device and browser parsed from the user agent (Mobile/Tablet/Desktop; Firefox/Edge/Chrome/Safari), plus the created date.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change password | All 3 fields filled, `new === confirm`, `new.length ≥ 8` | `changePassword({currentPassword, newPassword, revokeOtherSessions})` → `POST /api/auth/change-password` | Toast, fields cleared | Toast with `result.error.message` |
| Enable 2FA (start) | 2FA off | `twoFactor.enable({password: currentPassword})` → `POST /api/auth/two-factor/enable` | Shows the secret parsed from `totpURI` (copyable) plus the raw URI, and holds the backup codes | Toast, setup closed |
| Verify 2FA | 6-digit code | `twoFactor.verifyTotp({code})` → `POST /api/auth/two-factor/verify-totp` | `twoFactorEnabled = true`, backup codes shown | Toast "Invalid code". The code field is cleared. |
| Cancel setup | setup open | none | Clears the URI and closes | — |
| Copy backup codes | codes shown | clipboard | Toast | — |
| Done with codes | — | none | Back to idle | — |
| Disable 2FA | password entered | `twoFactor.disable({password})` → `POST /api/auth/two-factor/disable` | Off, toast | Toast |
| Revoke a session | not the current one | `authClient.revokeSession({token})` → `POST /api/auth/revoke-session` | Toast, list reloaded | Toast |
| Sign out other sessions | more than 1 session | `revokeOtherSessions()` → `POST /api/auth/revoke-other-sessions` | Toast, list reloaded | Toast |

## UI states
- **Sessions:** loading · empty ("no sessions") · list. The current session is badged and can't be revoked.
- **2FA:** off with an enable action · setup (secret + 6-digit input) · backup codes · on with a disable action · disable confirm (password input).
- **Busy:** each action disables itself while it runs.

## Realtime
None.

## Validation rules
- New password: at least 8 characters, and must match the confirmation. Both are checked client-side and shown as toasts. The server enforces its own policy.
- TOTP code: exactly 6 characters.
- The change-password action stays disabled until all three fields are filled.

## Navigation
- **Reached from:** the account section of the dashboard sidebar.
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../design-refs/README.md)): [R13](../../../../../design-refs/R13-settings-section-form-completion.png)

- **Section nav (R13):** Password, Two-factor and Sessions, one card each, each submitting on its own. There's no shared save footer.
- **Two-factor card:** shows the current state. When off: Enable (password prompt), then QR and verify, then backup codes. When on: Disable and "regenerate backup codes" (`DASHBOARD-SECURITY-SA-02`).
- **Sessions card:** lists the Better Auth sessions, marks the current one from `getSession()`, and offers revoke per row and "sign out other sessions".

## Known issues and rebuild notes
- **Enabling 2FA reuses the wrong password field.** `twoFactor.enable` is passed the *change-password form's* `currentPassword`, which is usually empty. Enabling 2FA therefore fails unless the user happened to type their current password into the password card first. The rebuild needs a dedicated password prompt for enabling.
- **The current session is guessed.** It's taken to be `sessions[0]`, which is wrong. Compare against the token or id of `getSession()`.
- **"Sign out other devices" never refreshes the list.** It resets `revokeOtherOnChange = false` *before* checking it, so the session list isn't reloaded after a password change that revoked other sessions.
- **There's no QR code.** Only the secret and the raw `otpauth://` URI are shown. The rebuild should render a QR code from `totpURI`.
- **Backup codes are only shown once.** There's no regenerate or view action (Better Auth supports `generateBackupCodes`).
- **2FA state is never refreshed.** It's read once from `getSession()`, so if the session cache is stale, the panel shows the wrong state.
- **Admins can disable a user's 2FA** with `POST /admin/users/:id/disable-2fa` (see [admin/users/[id]](../../admin/users/[id]/page.md)). There's no user-facing recovery flow.
- **2FA sign-in is broken on the login page.** Better Auth answers `signIn.email` for a 2FA user with success and `data.twoFactorRedirect: true`, not an error. `(auth)/login/+page.svelte:76-100` only checks for an error code (`TWO_FACTOR_REQUIRED`, which Better Auth doesn't send) or message, so it toasts success and navigates without a session, and the protected layout bounces the user back to `/login`. Turning 2FA on here locks the user out. See the [login doc](../../../(auth)/login/page.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-SECURITY-MF-01` | P0 | Enabling 2FA passes the change-password form's `currentPassword` (usually empty), so enabling fails. | Dedicated password prompt for enabling. | `security/+page.svelte:165` |
| `DASHBOARD-SECURITY-MF-02` | P0 | After 2FA is on, sign-in ignores `twoFactorRedirect` and loops back to `/login`. | Sign-in handles the 2FA challenge (see DASHBOARD-SECURITY-SA-01). | `(auth)/login/+page.svelte:76-100` |
| `DASHBOARD-SECURITY-MF-03` | P1 | The current session is guessed as `sessions[0]`; the user can revoke the session they are using and the badge lies. | Compare against the `getSession()` token. | `security/+page.svelte:605` |
| `DASHBOARD-SECURITY-MF-04` | P1 | 2FA state is read once from a possibly stale session. | Re-read after every 2FA action. | Known issues |
| `DASHBOARD-SECURITY-MF-05` | P1 | No QR code; only the secret and raw URI. | Render a QR from `totpURI`. | Known issues |
| `DASHBOARD-SECURITY-MF-06` | P2 | `revokeOtherOnChange` is reset before it is checked, so the list isn't reloaded. | Reload the session list after a password change that revoked sessions. | `security/+page.svelte:99` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-SECURITY-SA-01` | P0 | 2FA challenge on sign-in: on `twoFactorRedirect`, show TOTP entry (`twoFactor.verifyTotp`), backup-code entry (`twoFactor.verifyBackupCode`) and optional trust-device. | existing (Better Auth `twoFactor` plugin) | Known issues, login doc |
| `DASHBOARD-SECURITY-SA-02` | P1 | View or regenerate backup codes (`twoFactor.generateBackupCodes`, password required). | existing (Better Auth) | Known issues |
