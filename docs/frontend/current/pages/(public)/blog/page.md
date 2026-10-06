# Blog

- **Route:** `/blog` · **File:** `frontend/src/routes/(public)/blog/+page.svelte`
- **Area:** (public) / marketing

## Purpose
List of blog posts: one featured post plus a grid.

## Access
- **Who:** intended to be anonymous, but **not on the hook's public allowlist**, so anonymous visitors are redirected to `/login?returnTo=/blog`.
- **Redirects and guards:** as above.

## Inputs
None.

## Data loaded
None. A static `posts` array holds 3 posts (title, excerpt, date, category, `slug: '#'`).

## Client state
None.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open post | — | — | `#` (no post pages exist) | — |
| Contact CTA | — | — | `/contact` | — |

## UI states
Static.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** footer.
- **Links / goes to:** `/contact`.

## Known issues and rebuild notes
- The page needs an anonymous route, as described in the [(public) README](../README.md).
- Posts are placeholders with dead links. Either build real post routes or a content source, or drop the page.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `BLOG-MF-01` | P1 | Anonymous visitors bounce to `/login?returnTo=/blog` | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `BLOG-MF-02` | P1 | Placeholder posts with `#` links | Real post routes from a content source, or drop the page | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
