# Settings: Assistant usage

- **Route:** `/[business]/[slug]/settings/assistant-usage` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/assistant-usage/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / platform (AI assistant)

## Purpose
Show how much the AI assistant has been used (messages and tokens per day), for the caller or, for owners, the whole business. Shows today's message allowance when one is capped.

## Access
- **Who:** staff session. Backend `GET /business/:businessId/agent/usage`:
  - `@RequireBusinessFeature('ai-assistant')`
  - `@BusinessRoles(...AGENT_ROLES)`: `super_admin`, `franchise_owner`, `restaurant_owner`, `manager`, `staff`
  - `scope=business` is limited to owner roles; others get 403 `FORBIDDEN` ("Only an owner can see the whole business usage").
- **UI gating:** the "whole business" toggle is shown only when `userRole` is `super_admin`, `franchise_owner` or `restaurant_owner`.
- **Redirects and guards:** this route is **not** in `ROUTE_FEATURE_MAP` (only `/assistant` is). A disabled feature therefore gives a 403 on load, which the page renders as "Usage is unavailable" with the message. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.
- **Env:** `PUBLIC_AGENT_MOCK=1` serves fixtures instead of the API (`lib/api/agent.ts`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:agent-usage')`) | `GET /business/:businessId/agent/usage` (`lib/api/agent.ts#getUsage`, scope defaults to `me`) | `UsageResponse` | Errors are caught: `usage: null` and `error: message`. The navigation never fails. |
| scope toggle (client) | `GET …/agent/usage?scope=business` or `…/usage` | Re-fetch for the new scope | Goes through the 30 s client GET cache ([api-client.md](../../../../../../global/api-client.md)). |

`UsageResponse`:
- `scope`, plus `from` and `to` as business-local `YYYY-MM-DD`. The server defaults to the last 30 business-local days.
- `totals{messages, tokens, costMinor, currency}`
- `daily[{date, messages, tokens, costMinor}]`: empty days are omitted.
- `quota?{messagesLimit|null, resetsAt}`: always about the caller, whatever the scope.

## Client state
- `usage`, `error`, `scope` (`'me' | 'business'`), `loading`.
- Derived:
  - `totals`.
  - `peak`: the max daily tokens, used to scale the per-day bar.
  - `quotaUsedToday = {used, limit}`: only when `quota.messagesLimit` is set **and** the last `daily` entry is `usage.to`.
- Day labels are formatted as UTC so the browser's zone can't shift a business-local date.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Switch "Just me" / "Whole business" | owner role; not loading; a different scope | `GET …/agent/usage[?scope=business]` | Replaces `usage` and sets `scope` | `error` set; the page switches to the unavailable state |

## UI states
- **Error** (feature off, forbidden, network): single "Usage is unavailable" state with the server message. This replaces the whole page, including the scope toggle.
- **Loading** (scope switch): totals area uses a structural shimmer.
- **Empty:** "Nothing yet" when `daily` is empty.
- **Normal:**
  - Totals: messages and tokens over the range.
  - Today's allowance as a progress value.
  - Per-day table: day, messages, tokens, and a bar that the table row accessibly duplicates.
- **No cost figure.** `costMinor` is structurally 0 (no per-model prices are stored), so only volume is shown, with an explanatory note.

## Realtime
None.

## Validation rules
None client-side. There's no date-range picker even though the API accepts `from` and `to`.

## Navigation
- **Reached from:** settings section nav ("Assistant usage").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Visibility:** listed in the settings nav only when `ai-assistant` is enabled. The page is read-only, with no save footer.
- **Scope:** "Just me" vs "Whole business" as a two-option radio group, for owners only.
- **Allowance:** today's usage as a limit with a count (used / cap) from the quota payload, plus a date-range control (`SETTINGS-ASSISTANT-USAGE-SA-01`).
- **Money:** no cost figures until `costMinor` is real.

## Known issues and rebuild notes
- **Gate in the route guard:** add `/settings/assistant-usage` → `ai-assistant` (or a nav-level feature check) so a disabled feature doesn't show a raw 403 message.
- **Date-range control:** offer one (`from`, `to`).
- **Keep errors local:** an error after a scope switch hides the whole page. Keep the previous data and show the error inline.
- **Bypass the cache on scope switch:** use an uncached GET, or clear the cache first, so a quick toggle can't show stale numbers.
- **Money:** keep it hidden until `costMinor` is real.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-ASSISTANT-USAGE-MF-01` | P1 | With `ai-assistant` off, the page shows a raw 403 message. Viewers and accountants (not in `AGENT_ROLES`) get the same. | Route-guard on the `ai-assistant` feature. Handle `FEATURE_DISABLED` (link to Features) and role-forbidden as separate states. | `agent.controller.ts:294` |
| `SETTINGS-ASSISTANT-USAGE-MF-02` | P1 | The scope switch goes through the 30 s GET cache, and an error hides the whole page. | Use an uncached fetch. Keep the previous data and show the error inline. | [api-client.md](../../../../../../global/api-client.md) |
| `SETTINGS-ASSISTANT-USAGE-MF-03` | P2 | "Today" is shown only when the last `daily` entry equals `to`. | Derive today's count from the quota payload, or show 0 used. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-ASSISTANT-USAGE-SA-01` | P2 | Date-range control. | Existing: `from` / `to` query params. | `agent.controller.ts:294` |
