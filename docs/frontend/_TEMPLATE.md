# <Page title>

- **Route:** `/<url pattern>` · **File:** `frontend/src/routes/<path>/+page.svelte` (+ `+page.ts` / `+page.server.ts` if present)
- **Area:** <group / feature>

## Purpose
One or two sentences: what the user comes here to do.

## Access
- **Who:** required session (staff / customer / anonymous), roles (`@BusinessRoles` on the backend vs. what the UI checks), feature gate slug, plan tier.
- **Redirects and guards:** what happens when access is missing (redirect target, 403 state, upgrade prompt).

## Inputs
- **Route params:**
- **Query params:** name, meaning, default.
- **Parent layout data used:** e.g. business context, session.

## Data loaded
| When | Call | Purpose | Notes (pagination, filters, cache, SSR vs. client) |
|---|---|---|---|
| load | `GET /…` (`lib/api/<module>.ts#fn`) | | |

## Client state
- Local runes/state: name, type/shape, and what drives it.
- Derived values: totals, filtered lists, permission flags.
- Persistence: localStorage/sessionStorage/IndexedDB keys and lifetimes.
- Shared stores used.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|

## UI states
Loading · empty · error · forbidden · feature-disabled / grace read-only · offline · partial data — and how each appears in behavioural terms (not visually).

## Realtime
Socket events subscribed to, polling intervals, and refresh-after-mutation behaviour.

## Validation rules
Field-level rules and cross-field rules enforced client-side, plus server rules the UI must surface.

## Navigation
- **Reached from:**
- **Links / goes to:**

## Design references
Optional. Links to `design-refs/Rnn-*.png`, plus bullets on how each pattern maps to this page's data and actions. Behaviour only, no colours or spacing.

## Known issues and rebuild notes
- Backend contract problems (link `docs/api-audit/09-frontend-contract.md` FE-xx or audit IDs).
- Bugs or dead code observed.
- Behaviour that should change in the rebuild (and why).

## Must fix in the rebuild
Defects in today's behaviour that the rebuild must not repeat. Use one row per item.

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `<PAGE>-MF-01` | P0/P1/P2 | | | file:line, FE-xx, audit ID, GAPS-xx |

Priority levels:
- **P0:** money, data loss, security or tenant leak, or a flow that cannot be completed.
- **P1:** wrong data shown, gating mismatch, or a hidden error.
- **P2:** polish.

## Should add
Capabilities the page lacks today but needs at launch: backend support that has no UI, flows the audit found missing, or new backend contracts (error codes, quote endpoint, self-report confirm, …). Planned features that don't exist anywhere are **out of scope**.

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `<PAGE>-SA-01` | P0/P1/P2 | | existing endpoint / needs backend work | |
