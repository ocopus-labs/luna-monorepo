# Settings: Business hours

- **Route:** `/[business]/[slug]/settings/hours` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/hours/+page.svelte` (no load file)
- **Area:** Tenant app / settings / business identity

## Purpose
Set weekly opening hours: one open/close window per weekday, or "closed".

## Access
- **Who:** staff session. Backend `PATCH /business/:id/settings` allows `restaurant_owner`, `franchise_owner` and `manager`; others get 403. The UI does no role check.
- **Redirects and guards:** `[slug]` layout only.

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `business.settings.businessHours`, `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout | `GET /business/slug/:slug/context` | `settings.businessHours` seeds the form | No page fetch. |

Stored shape: `settings.businessHours = { Monday: {open:'HH:mm', close:'HH:mm', isClosed}, … Sunday }`. Day keys are capitalised English names. The backend DTO only checks `@IsObject()`, but backend parsers accept either casing.

## Client state
- `hours[7]`: `{day, open, close, closed}`, seeded from saved values. Defaults when nothing is saved:

| Days | Open | Close |
|---|---|---|
| Mon–Thu | 09:00 | 22:00 |
| Fri | 09:00 | 23:00 |
| Sat | 10:00 | 23:00 |
| Sun | 10:00 | 21:00 |

- Derived `invalidDays`: days not closed where `open >= close` (string compare).
- `saving`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle closed, edit times | — | none | — | — |
| Copy Monday to all | — | none | Copies Monday's open and close (not `closed`) to every day; toast | — |
| Save hours | `invalidDays` empty | `PATCH /business/:id/settings` `{businessHours}` (`lib/api/business.ts#updateBusinessSettings`) | Invalidates `app:settings` and `app:business-data`; toast | Toast `Failed to save business hours: <message>` |

The backend shallow-merges the DTO into `settings`, so only `businessHours` changes.

## UI states
- **Invalid days:** inline list of days whose closing time isn't after opening time. Save is disabled.
- **Saving:** save is disabled with a progress label.
- No loading or empty state.

## Realtime
None.

## Validation rules
- Client: closing time must be after opening time on open days.
- Server: none beyond "is an object".

## Navigation
- **Reached from:** settings section nav ("Hours").
- **Links / goes to:** none.

## Where `businessHours` is used (backend)
| Consumer | Behaviour |
|---|---|
| Account dashboard "open now" (`account.util.ts#isOpenNow`) | **Fail-open:** no hours configured means open. Uses the outlet timezone. |
| Appointment availability (`appointment/availability.ts`, `business-hours.util.ts`) | **Fail-closed:** no parsable hours means no bookable windows. Supports overnight windows (e.g. 22:00–02:00 spans midnight). |
| Online storefront config (`online-order.service.ts`) | Passed through to the storefront as `businessHours`. |

Times are wall-clock values in `settings.timezone` (set on the General page).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Form card:** seven weekday rows, each with an Open/Closed switch, open time, close time and "closes next day" (`SETTINGS-HOURS-MF-01`). "Copy Monday to all" is a secondary action in the card header.
- **Timezone:** the card header shows the business timezone (`settings.timezone`, `SETTINGS-HOURS-SA-01`). A business with no `businessHours` shows "Not configured" rather than defaults that look saved.
- **Saving:** the sticky Save sends `PATCH /business/:id/settings {businessHours}`. It is disabled while any row is invalid, and absent for read-only roles.
- **Readiness:** "hours set" feeds the settings readiness count (`SETTINGS-SA-04`).

## Known issues and rebuild notes
- **Overnight shifts:** the UI rejects `close <= open`, so they can't be entered, although the backend handles them (`22:00`–`02:00`). Allow "closes next day" in the rebuild.
- **One window per day only:** no split shifts or holiday exceptions.
- **Unconfigured outlets:** a business that never saves this page has no `businessHours`. Appointments then show no availability (fail-closed), while the dashboard shows "open". The rebuild should prompt service businesses to set hours.
- **Copy Monday** doesn't copy the closed flag. Decide whether it should.
- **Form doesn't re-seed** after invalidation.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-HOURS-MF-01` | P1 | Overnight windows (`22:00–02:00`) can't be entered, though the backend supports them. | Allow "closes next day". | `business-hours.util.ts` |
| `SETTINGS-HOURS-MF-02` | P1 | A business that never saves hours has no bookable appointment windows (fail-closed), yet the dashboard shows "open". | Prompt service businesses (salon, clinic, …) to set hours. Show "not configured" rather than defaults that look saved. | `appointment/availability.ts`; `account.util.ts#isOpenNow` |
| `SETTINGS-HOURS-MF-03` | P2 | Viewers, staff and accountants see an editable form that 403s. The form doesn't re-seed. | Read-only for anyone but owners and managers. Seed reactively. | `business.controller.ts:181` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-HOURS-SA-01` | P2 | Show the business timezone next to the times (they're wall-clock in `settings.timezone`). | Existing. | this page |
