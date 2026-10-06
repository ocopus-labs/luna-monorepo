# Notification preferences

- **Route:** `/dashboard/notifications` · **File:** `frontend/src/routes/(protected)/dashboard/notifications/+page.svelte`
- **Area:** `(protected)/dashboard` › account

## Purpose
Lets the user choose which emails they receive and whether push notifications are on. These are per-user preferences.

## Access
- **Who:** any signed-in user.
- **Redirects and guards:** inherited (login redirect).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| `onMount` (client) | `GET /users/me/preferences` (`lib/api/user.ts#getPreferences`) | Initial toggle values | Goes through the 30s client GET cache. Errors are only logged, and the defaults stay. |

## Client state
Six boolean toggles, initialised to these defaults:

| Toggle | Default |
|---|---|
| `emailNotifications` | true |
| `orderAlerts` | true |
| `securityAlerts` | true |
| `weeklyDigest` | true |
| `marketingEmails` | false |
| `pushNotifications` | false |

`isLoading` and `isSaving` track the load and save. The sub-toggles (order alerts, security, digest, marketing) are disabled while `emailNotifications` is off, but they keep their values.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Save preferences | — | `PATCH /users/me/preferences` with all six booleans (`#updatePreferences`) | Toast "Preferences saved" | Toast with the message |

## UI states
- **Loading:** a spinner replaces the form.
- **Load error:** silent. The defaults are shown as if they were the saved values.
- **Saving:** the save action is disabled and shows a busy state.

## Realtime
None.

## Validation rules
- None client-side.
- The server DTO (`UpdatePreferencesDto`) accepts these optional booleans: `emailNotifications`, `orderAlerts`, `paymentAlerts`, `securityAlerts`, `weeklyDigest`, `marketingEmails`, `pushNotifications`. Unknown keys are stripped silently.

## Navigation
- **Reached from:** the account section of the dashboard sidebar.
- **Links / goes to:** none.

## Known issues and rebuild notes
- **`paymentAlerts`** exists in the type and the DTO but has no toggle, so it can't be changed.
- **A failed load looks like saved values.** The user can then save defaults over their real preferences. Show an error and block saving.
- **The cache can show stale values** (see [api-client.md](../../../../global/api-client.md)). After a save, the cached `GET /users/me/preferences` (30s) can return old values on a quick revisit. Use the PATCH response, or clear the cache.
- **The push toggle only stores a flag.** It never asks for browser notification permission or registers a device token (`POST /business/:businessId/notifications/device-token` is per business).
- **Marketing emails vs consent.** `marketingEmails` overlaps with the consent records (`/users/consent*`). There's no consent UI anywhere (09-frontend-contract §2). The rebuild should decide which one is authoritative for marketing and record consent with `POST /users/consent` / `POST /users/consent/:type/revoke`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-NOTIFICATIONS-MF-01` | P1 | A failed load shows defaults as if saved; saving then overwrites the real preferences. | Error state; block saving until loaded. | Known issues |
| `DASHBOARD-NOTIFICATIONS-MF-02` | P1 | The push toggle only stores a flag; no permission prompt, no device token. | Either wire push (per-business `POST /business/:businessId/notifications/device-token`) or drop the toggle. | Known issues |
| `DASHBOARD-NOTIFICATIONS-MF-03` | P2 | A save is followed by a cached (30 s) GET on revisit. | Use the PATCH response; no shared GET cache. | api-client.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-NOTIFICATIONS-SA-01` | P1 | Marketing consent through the consent API (`POST /users/consent`, `POST /users/consent/:type/revoke`, type `marketing`), with one authoritative source vs `marketingEmails`. | existing | 09-frontend-contract §2 |
| `DASHBOARD-NOTIFICATIONS-SA-02` | P2 | `paymentAlerts` toggle (in the DTO, no UI). | existing | `UpdatePreferencesDto` |
