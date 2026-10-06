# Franchise settings

- **Route:** `/franchise/[franchiseSlug]/settings` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/settings/+page.svelte`
- **Area:** Franchise management

## Purpose
Edit the franchise's identity (name, description, logo), push franchise settings to locations, and view read-only details.

## Access
- **Who:**
  - Viewing: any active franchise member.
  - Editing and sync: `franchise_owner` only (UI `isOwner`; backend `validateFranchiseAccess(['franchise_owner'])`). **Managers and viewers get a read-only form** with the notice "You can view but not change these settings".
- **Redirects and guards:** the same as the `[franchiseSlug]` layout (see [overview](../page.md#access)). `PATCH /franchise/:id` is the one call allowed on a `suspended` franchise, but this page can't load for a suspended franchise (the layout's slug lookup 403s), so the exemption is unreachable from here. Sync returns 403 `FRANCHISE_INACTIVE` unless the franchise is active.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none.
- **Parent layout data used:** `franchise` (name, description, logo, slug, status, createdAt, `_count.businesses`) and `userRole`.

## Data loaded
No extra calls. Everything comes from the layout's `GET /franchise/slug/:slug`.

## Client state
- Editable copies `name`, `description` and `logo` (a URL or data URI from the image cropper), re-seeded by an `$effect` whenever the layout's `franchise` changes.
- `saving`, `syncing`.
- Derived `detailRows`: slug, status, created date (locale date) and location count.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Save details | owner; `name.trim()` non-empty | `PATCH /franchise/:id` (`updateFranchise`) with `{name, description, logo}`. Logo is always sent: `''` clears it, and a `data:` URI is uploaded to the CDN by the backend. | Toast "Franchise updated" | Toast with the message |
| Remove logo | owner; logo set | — (sets `logo = ''`; takes effect on save) | — | — |
| Upload or crop logo | owner | — (local data URI) | — | Toast for unsupported files |
| Push settings to locations | owner | `POST /franchise/:id/sync-settings` (`syncFranchiseSettings`) | Toast "Settings pushed to N location(s)" | Toast |

## UI states
- **Owner:** an editable form, a save button (disabled while saving or when the name is empty), and a "Settings sync" card.
- **Non-owner:** an alert, disabled fields, no save, no sync card.
- The "Details" card is always visible.

## Realtime
None.

## Validation rules
| Field | Client | Server (`UpdateFranchiseDto`) |
|---|---|---|
| name | non-empty after trimming (save disabled otherwise) | 2–100 characters |
| description | none | max 500 characters |
| logo | image file via the cropper | string; `''` means remove |
| status | not editable in the UI | `active` or `suspended`; **founding owner only** (403 `FOUNDING_OWNER_REQUIRED`) |

## Navigation
- **Reached from:** the franchise section nav ("Settings").
- **Links / goes to:** nothing.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../design-refs/README.md)): [R13](../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Section nav (R13):** Details (name, description, logo), Location settings (franchise `settings` and push, once `FRANCHISE-FRANCHISESLUG-SETTINGS-SA-03` exists) and Danger zone (suspend or delete, founding owner only).
- **Details card:** the sticky Save sends `PATCH /franchise/:id`, then invalidates the franchise layout.
- **Push:** shows how many locations (`configSource = 'franchise'`) would be overwritten before the confirm.

## Known issues and rebuild notes
- After a save, the layout data isn't invalidated, so the header name and logo stay stale until a reload. Call `invalidate` after a successful PATCH.
- **Missing flows the backend supports:**
  - Suspend or reactivate the franchise (`PATCH {status}`, founding owner only). Reactivation is the only way out of `FRANCHISE_INACTIVE` for a suspended franchise.
  - Delete the franchise (`DELETE /franchise/:id`, founding owner only, soft-deletes to `status: 'deleted'`). It's unused.
  - Edit franchise `settings` (`PATCH /franchise/:id/settings`, which shallow-merges). Unused, so "Push settings" pushes settings that nobody can edit from the UI.
- "Push settings" copies `franchise.settings` over the settings of locations with `configSource = 'franchise'` only. Locations created or transferred through the UI are `hybrid`, so it usually reports 0. The rebuild needs a `configSource` control (see [locations](../locations/page.md)) and a preview of what will be overwritten.
- There are no client max lengths (100 and 500). Server 400s are shown as raw messages.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-SETTINGS-MF-01` | P1 | Push settings usually hits 0 locations (all `hybrid`) and pushes settings nobody can edit. | Hide it until settings are editable (SA-03) and show a preview of affected locations. | Known issues |
| `FRANCHISE-FRANCHISESLUG-SETTINGS-MF-02` | P1 | The layout isn't invalidated after a save; header name and logo stay stale. | Invalidate the layout. | Known issues |
| `FRANCHISE-FRANCHISESLUG-SETTINGS-MF-03` | P2 | No client max lengths; server 400s shown raw. | Share DTO limits. | Validation rules |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-SETTINGS-SA-01` | P1 | Suspend the franchise (founding owner): `PATCH /franchise/:id {status: suspended}`; handle `FOUNDING_OWNER_REQUIRED`. Reactivation lives on `/franchise` (FRANCHISE-SA-01). | existing | `franchise.service.ts#update` |
| `FRANCHISE-FRANCHISESLUG-SETTINGS-SA-02` | P1 | Delete the franchise (founding owner, soft delete): `DELETE /franchise/:id` (`franchise.ts#deleteFranchise`, uncalled). | existing | `franchise.service.ts#delete` |
| `FRANCHISE-FRANCHISESLUG-SETTINGS-SA-03` | P2 | Edit franchise settings: `PATCH /franchise/:id/settings` (shallow merge; `franchise.ts#updateFranchiseSettings`, uncalled). | existing | Known issues |
