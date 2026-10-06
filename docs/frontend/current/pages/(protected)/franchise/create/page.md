# Create franchise (single form)

- **Route:** `/franchise/create` · **File:** `frontend/src/routes/(protected)/franchise/create/+page.svelte`
- **Area:** Franchise management

## Purpose
Creates a franchise from a single form (name, description, logo URL), then opens it.

## Access
- **Who:** any signed-in staff user. The plan gate is enforced by the backend only: `checkMultiLocationAccess`, which returns 403 with an upgrade message on single-location plans.
- **Redirects and guards:** the session redirect from `franchise/+layout.server.ts` (see [README](../README.md)).

## Inputs
- **Route params / query params:** none.
- **Parent layout data used:** none, apart from the sidebar.

## Data loaded
None.

## Client state
- Fields: `name`, `description` and `logo` (strings).
- Flags: `submitting`, and the errors `error` (form-level), `nameError` and `logoError`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Submit | `name.trim()` is non-empty and not already submitting; client validation passes | `POST /franchise` (`createFranchise`) with `{name, description?, logo?}` (trimmed; empty fields omitted) | Toast `"<name>" created`, then go to `/franchise/:slug` | The message is shown in a form-level error and a toast. The plan-gate 403 message is shown verbatim. |
| Cancel / back | — | — | Go to `/franchise` | — |

## UI states
Idle · submitting (submit and cancel disabled) · error (form-level alert plus toast). Submit is disabled while the name is empty.

## Realtime
None.

## Validation rules
| Field | Client | Server (`CreateFranchiseDto`) |
|---|---|---|
| name | required; at least 2 characters after trimming | string, 2–100 characters |
| description | optional | max 500 characters (no client limit) |
| logo | optional; must parse as an `http:`/`https:` URL | string; the backend uploads `data:` URIs to the CDN (`processLogo`) |

## Navigation
- **Reached from:** nothing in the app links here. The list page and the empty state both go to `/franchise/setup`.
- **Links / goes to:** `/franchise`, `/franchise/:slug`.

## Known issues and rebuild notes
- **Dead route.** It duplicates step 1 of [setup](../setup/page.md) and creates a franchise with no locations. Drop it in the rebuild, or redirect it to `/franchise/setup`.
- This page takes a logo URL, while the wizard uses an image cropper (a data URI). Pick one approach.
- There is no client-side max length for name (100) or description (500). Add them to match the DTO.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-CREATE-MF-01` | P1 | The plan-gate 403 is shown as a raw message. | Upgrade path into plan change. | `checkMultiLocationAccess` |
| `FRANCHISE-CREATE-MF-02` | P2 | Dead duplicate of the setup wizard, and it creates a franchise with no locations. | Redirect to `/franchise/setup`. | Known issues |
| `FRANCHISE-CREATE-MF-03` | P2 | No client max lengths (name 100, description 500). | Share DTO limits. | Validation rules |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing at launch beyond the fixes above. | — | — |
