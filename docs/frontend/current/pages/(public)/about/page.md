# About

- **Route:** `/about` · **File:** `frontend/src/routes/(public)/about/+page.svelte`
- **Area:** (public) / marketing

## Purpose
Company story, milestones timeline and values.

## Access
- **Who:** anonymous. `/about` is on the hook's public allowlist.
- **Redirects and guards:** none.

## Inputs
None.

## Data loaded
None. The `milestones` and `values` arrays are static. The `<title>` is "About — {APP_NAME}".

## Client state
None.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Get started CTA | — | — | `/register` | — |
| Contact CTA | — | — | `/contact` | — |

## UI states
Static.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** header and footer.
- **Links / goes to:** `/register`, `/contact`.

## Known issues and rebuild notes
- The content is placeholder marketing copy. Move it to a CMS or content files in the rebuild.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ABOUT-MF-01` | P2 | Placeholder marketing copy in component arrays | Content files or CMS | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
