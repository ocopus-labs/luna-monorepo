# Landing

- **Route:** `/` · **File:** `frontend/src/routes/(public)/+page.svelte` (group `+layout.server.ts`, `+layout.svelte`)
- **Area:** (public) / marketing

## Purpose
Marketing home page: product pitch, supported business types, testimonials and calls to action.

## Access
- **Who:** anonymous. `hooks.server.ts` redirects a signed-in super admin to `/admin` and other signed-in users to `/dashboard` (unless maintenance is on).
- **Redirects and guards:** as above.

## Inputs
None. The layout passes `data.user`, which is always null here because the hook never sets `locals.user` on this branch.

## Data loaded
None. All content is static arrays in the component: 6 features, 7 business types, 3 testimonials and 4 highlights. `APP_NAME` comes from `lib/constants/config`.

## Client state
None.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Primary CTA | — | — | `/register` | — |
| See pricing | — | — | `/pricing` | — |
| Bottom CTA | — | — | `/register` and `/contact` | — |

The header links to `/#features`, `/pricing`, `/about` and `/contact`. The footer adds `/integrations`, `/blog`, `/privacy` and `/terms`.

## UI states
Static.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** direct, logo links.
- **Links / goes to:** see actions.

## Known issues and rebuild notes
- The testimonials and stats ("99.9% uptime", "80% fewer errors") are placeholder copy. Confirm them or remove them before launch.
- The business-type list should come from the canonical `BUSINESS_TYPES`. It shows "Hotel" (`(public)/+page.svelte:77`), which is not in `BUSINESS_TYPES`. See the CLAUDE.md business-types note.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `PUBLIC-LANDING-MF-01` | P1 | Business-type list hardcoded and includes "Hotel", which is not a supported type | Render from the shared `BUSINESS_TYPES` | `(public)/+page.svelte:77` |
| `PUBLIC-LANDING-MF-02` | P1 | Placeholder testimonials and stats ("99.9% uptime") | Real copy or remove before launch | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
