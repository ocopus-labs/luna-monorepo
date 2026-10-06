# Account settings

- **Route:** `/dashboard/settings` · **File:** `frontend/src/routes/(protected)/dashboard/settings/+page.svelte`
- **Area:** `(protected)/dashboard` › account

## Purpose
Lets the user edit their profile name and photo and set display preferences (language, timezone, date format). It also offers account deletion.

## Access
- **Who:** any signed-in staff user.
- **Redirects and guards:** inherited (login redirect).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** none. The user comes from `useSession()`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| reactive | `useSession()` (Better Auth `GET /api/auth/get-session`) | `name`, `email`, `image` | The form re-syncs whenever the session user changes |

Preferences are **never loaded**. `language`, `timezone` and `dateFormat` always start at `en`, the browser's timezone and `DD/MM/YYYY`.

## Client state
- Profile: `name` and `email` (email is read-only).
- Photo dialog: `photoDialogOpen` and `photoUrl`.
- Preferences: `language` (only `en` is offered), `timezone` and `dateFormat`.
  - Timezone options are 15 common zones plus the current one, sorted.
  - Date format options are `DD/MM/YYYY`, `MM/DD/YYYY` and `YYYY-MM-DD`.
- Delete: `deleteDialogOpen` and `isDeleting`.
- Derived: initials for the avatar fallback.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Save profile | — | `authClient.updateUser({name})` → `POST /api/auth/update-user` | Toast | Toast (`userFriendlyError`) |
| Change photo | Valid absolute URL (`new URL()`) | `authClient.updateUser({image})` | Toast, dialog closed | Toast. An invalid URL shows "Please enter a valid URL". |
| Save preferences | — | `PATCH /users/me/preferences` `{language, timezone, dateFormat}` | Toast "Preferences saved" | Toast |
| Change email | — | none | The user is told to contact `PUBLIC_SUPPORT_EMAIL` | — |
| Delete account | Confirm dialog requires typing `DELETE` | `authClient.deleteUser()` → `POST /api/auth/delete-user` | Toast "Account deleted", goes to `/` | Toast |

## UI states
- The profile form shows the session values. There's no loading state.
- Each action has its own saving state.
- The delete dialog is a typed-confirmation (`DELETE`) destructive dialog.

## Realtime
None.

## Validation rules
- Photo: must parse as a URL. There's no upload; the user pastes a URL.
- Name: no client-side rules.
- Delete: the confirmation input must equal `DELETE`.

## Navigation
- **Reached from:** the account section of the dashboard sidebar.
- **Links / goes to:** `mailto:` support, and `/` after deletion.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../design-refs/README.md)): [R13](../../../../../design-refs/R13-settings-section-form-completion.png)

- **Section nav (R13) with one card per section:** Profile (name, photo), Privacy (consents, download my data; `DASHBOARD-SETTINGS-SA-02`, `-SA-03`) and Danger zone (delete account). Preferences isn't shown until the backend stores it (`DASHBOARD-SETTINGS-MF-02`).
- **Saving:** each card saves on its own. The sticky Save applies to Profile only (`POST /api/auth/update-user`). Destructive actions are never in a shared footer.
- **Privacy card:** one switch per consent type from `GET /users/me/consents/effective`; `essential` is shown fixed.
- **Danger zone:** shows the deletion pre-check list (owned businesses, founded franchises) and, once deletion is pending, its date with Cancel (`POST /users/me/cancel-deletion`).
- **No completion meter:** account settings have no readiness concept.

## Known issues and rebuild notes
- **FE-11: deletion uses the wrong endpoint.**
  - The page calls `authClient.deleteUser()`. Better Auth `deleteUser` isn't enabled, so this probably errors. If it were enabled, it would hard-delete and skip anonymisation.
  - The real flow is `DELETE /users/me`, which returns `202`, starts a **30-day grace period** and then anonymises.
  - The rebuild must call `DELETE /users/me`. It should show the pending-deletion state and its date, and offer **cancel** through `POST /users/me/cancel-deletion`.
  - The copy "permanent, cannot be undone" must change.
  - Also consider the owned businesses (the last-owner rules, `LAST_OWNER`).
  - Backend gaps: the `202` body is `{message}` only, and it says 'Contact support to cancel' although `POST /users/me/cancel-deletion` exists. No endpoint returns `deletionRequestedAt` (`GET /users/profile` selects only id, email, name, image, emailVerified), so the pending state can't be shown after a reload. `requestDeletion` doesn't block on owned businesses; it only writes a `user.deletion_requested` audit row per owned business. Better Auth `deleteUser` is not configured, so today's call fails.
- **There's no data export UI.** `POST /users/me/export` (GDPR Art. 20) has no caller. It returns `{message, data}` with the export inline as JSON, so the client builds the download. Add a "Download my data" action. (09-frontend-contract §2.)
- **There's no consent UI.** Nothing calls `GET /users/me/consents`, `GET /users/me/consents/effective` or `POST /users/consent/:type/revoke`. The rebuild needs a privacy section that lets users view and withdraw consent. Consent types are `essential`, `analytics`, `marketing` and `data_processing`; `POST /users/consent` takes `{consents: [{type, granted}], version?}`. The cookie-consent POST is also broken in prod (FE-04, see [api-client.md](../../../../global/api-client.md) and [errors.md](../../../../global/errors.md)).
- **Preferences are silently dropped.**
  - `UpdatePreferencesDto` only has the notification booleans, and the global `whitelist: true` strips `language`, `timezone` and `dateFormat`.
  - The save is therefore a no-op, yet it shows "Preferences saved". The values are also never read back.
  - Either add the fields to the backend or remove the section.
- **The photo is URL-only.** There's no upload or crop, unlike the business logo in [business/setup](../../business/setup/page.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-SETTINGS-MF-01` | P0 | Delete account calls Better Auth `deleteUser` (not configured, so it errors; enabled, it would hard-delete without anonymisation). | `DELETE /users/me` only. | `settings/+page.svelte:107`, FE-11 |
| `DASHBOARD-SETTINGS-MF-02` | P1 | Language, timezone and date format are stripped by the DTO whitelist, yet the UI says *Preferences saved*. | Remove the section until the backend stores them (FIX-LOG, queued). | `UpdatePreferencesDto`, FIX-LOG |
| `DASHBOARD-SETTINGS-MF-03` | P1 | The delete copy says *permanent, cannot be undone*. | Explain the 30-day grace period and cancel. | FE-11 |
| `DASHBOARD-SETTINGS-MF-04` | P2 | The photo is URL-only. | Upload like the business logo. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-SETTINGS-SA-01` | P0 | Account deletion with grace: confirm, `DELETE /users/me` (202), show the pending state with its date, cancel via `POST /users/me/cancel-deletion`. Warn about businesses the user owns. | Endpoints exist. Needs backend work: an endpoint exposing `deletionRequestedAt`, accurate response copy, and an owned-business/`LAST_OWNER` rule. | FE-11, `anonymization.service.ts#requestDeletion` |
| `DASHBOARD-SETTINGS-SA-02` | P1 | Download my data: `POST /users/me/export`, save `data` as a JSON file. | existing | 09-frontend-contract §2 |
| `DASHBOARD-SETTINGS-SA-03` | P1 | Privacy section: consent history (`GET /users/me/consents`), current state (`GET /users/me/consents/effective`), withdraw (`POST /users/consent/:type/revoke`), grant (`POST /users/consent`). | existing | 09-frontend-contract §2, FE-04 |
