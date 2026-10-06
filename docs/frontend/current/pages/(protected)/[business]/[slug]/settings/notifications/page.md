# Settings: Notifications

- **Route:** `/[business]/[slug]/settings/notifications` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/notifications/+page.svelte` (no load file)
- **Area:** Tenant app / settings / business identity

## Purpose
Per-browser notification channel preferences (email, SMS, push). Turning push on requests browser notification permission.

## Access
- **Who:** any staff session that can open the business. There's no backend call, so there are no role or feature rules.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
None besides the route params.

## Data loaded
None. Everything comes from `localStorage` ([client-storage.md](../../../../../../global/client-storage.md)).

| Key | Values | Default when absent |
|---|---|---|
| `pref:emailNotifications` | `'true'`/`'false'` | on (anything but `'false'`) |
| `pref:smsNotifications` | `'true'`/`'false'` | off |
| `pref:pushNotifications` | `'true'`/`'false'` | off |

No lifetime: the keys persist until cleared. They aren't scoped per business or per user.

## Client state
- `emailNotifications`, `smsNotifications`, `pushNotifications`: booleans.
- `pushPermission`: `Notification.permission`, or `'unsupported'`.
- Derived:
  - `pushDisabled`: unsupported or denied.
  - `pushHint`: explanation text.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle email or SMS | — | none (writes localStorage) | Toast "<label> enabled/disabled" | — |
| Enable push | supported, not denied | `Notification.requestPermission()` | When granted: on, persisted, toast | Denied: stays off, toast to enable in browser settings. Dismissed: stays off silently. |
| Disable push | — | none | Off, persisted, toast | — |

## UI states
- Info notice: "Saved on this device only". Preferences don't follow the user or apply to the team.
- Push control is disabled with a hint when unsupported or denied.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** settings section nav ("Notifications").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Only ship a card here once it's backed:** one "Push notifications on this device" card that registers and removes the device token (`SETTINGS-NOTIFICATIONS-SA-01`). For managers and above, a history list from `GET …/notifications/history` (`-SA-02`).
- **No email or SMS switches:** there's no backend for them, and SMS is deferred.
- **No save footer:** the push switch takes effect immediately.

## Known issues and rebuild notes
- **These preferences do nothing.** Nothing else in the frontend reads the `pref:*` keys, and no backend notification-preferences API exists. Enabling "push" only grants browser permission; it doesn't register a device token.
- **Unused backend:** `POST`/`DELETE /business/:businessId/notifications/device-token` (STAFF+) and `GET …/notifications/history` (MANAGER+) exist but have no UI here. Register body: `{token, platform}`, both required non-empty strings. Remove body: `{token}`. FE-08: the client's `removeDeviceToken` sends the token in the path, but the backend expects it in the body (`notification.controller.ts:46`, `dto/index.ts`).
- **Rebuild:** either drop this page, or back it with a real per-user preferences API plus device-token registration. Don't ship toggles that have no effect.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-NOTIFICATIONS-MF-01` | P1 | The email, SMS and push toggles are stored in `localStorage` and nothing reads them. | Don't ship no-op toggles. Remove them, or back them with a real preference API. | this page |
| `SETTINGS-NOTIFICATIONS-MF-02` | P1 | Enabling push only asks for browser permission. No device token is registered. Removal would 404 or 400 (FE-08). | Register on grant. Remove on disable or sign-out, with the token in the body. | FE-08; `notification.controller.ts:24`, `:46` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-NOTIFICATIONS-SA-01` | P1 | Push registration: on permission grant, `POST …/notifications/device-token {token, platform}`. On disable, `DELETE …/notifications/device-token {token}`. Allowed for STAFF and above; viewers and accountants are excluded. | Existing. | `notification.controller.ts:24` |
| `SETTINGS-NOTIFICATIONS-SA-02` | P2 | Notification history for managers and above. | Existing: `GET …/notifications/history`. | `notification.controller.ts:62` |
