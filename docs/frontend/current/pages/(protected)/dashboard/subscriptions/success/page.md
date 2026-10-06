# Subscription success (legacy redirect)

- **Route:** `/dashboard/subscriptions/success` · **File:** `frontend/src/routes/(protected)/dashboard/subscriptions/success/+page.svelte` (+ `+page.server.ts`)
- **Area:** `(protected)/dashboard` › billing

## Purpose
A deprecated route kept so old bookmarks and external links keep working. It forwards to [subscriptions/result](../result/page.md).

## Access
- **Who:** any signed-in user.
- **Redirects and guards:** inherited login redirect. The server load always redirects.

## Inputs
- **Route params:** none.
- **Query params:** any (e.g. `subscription_id`, `session_id`). All of them are forwarded unchanged.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server load | — | `307` to `/dashboard/subscriptions/result?<same query>` | — |
| client `onMount` (fallback) | — | `goto(result?<query>, {replaceState: true})` | Only runs if the server redirect didn't |

## Client state
None.

## User actions
None.

## UI states
A "Redirecting…" placeholder.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** legacy links.
- **Links / goes to:** `/dashboard/subscriptions/result`.

## Known issues and rebuild notes
- The sibling `/dashboard/subscriptions/cancelled` (server-only, no page component) does the same `307` with the query preserved. `/dashboard/subscriptions` returns a `308` to `/dashboard/billing`.
- The rebuild can implement all three as redirects (hooks or `+page.server.ts`) with no page component. Remove them once no external links depend on them. The Dodo return URL is `/result`, not these.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-SUBSCRIPTIONS-SUCCESS-MF-01` | P2 | A client `onMount` fallback duplicates the server redirect. | Server-only redirect; no page component. | `success/+page.svelte` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing at launch beyond the fixes above. | — | — |
