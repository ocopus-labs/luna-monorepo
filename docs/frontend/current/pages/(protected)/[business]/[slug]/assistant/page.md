# Assistant (JAY): new conversation

- **Route:** `/[business]/[slug]/assistant` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/assistant/+page.svelte` (+ section `+layout.ts`, `+layout.svelte`)
- **Area:** AI assistant

This doc also covers the section **layout**: the session sidebar, keyboard shortcuts and store binding. That layout is shared with [`[sessionId]`](%5BsessionId%5D/page.md).

## Purpose
This is the landing screen of the AI assistant ("JAY", `ASSISTANT_NAME` in `lib/stores/agent.svelte.ts`). The operator can start a new conversation by typing, or by picking a suggested prompt. The sidebar lists, searches and manages saved conversations.

## Access
- **Who:** staff session.
  - Backend `@BusinessRoles(...AGENT_ROLES)` covers SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER and STAFF. **VIEWER is excluded** on every agent route.
  - Every agent route also has `@RequireBusinessFeature('ai-assistant')`.
- **UI checks:**
  - `[slug]/+layout.server.ts` maps `/assistant` to the `ai-assistant` slug. If the feature is disabled, it redirects 307 to `…/dashboard?feature_disabled=ai-assistant`. The check is skipped when `enabledFeatures` is empty.
  - The UI has **no role check**. The sidebar nav entry "Assistant" (`lib/constants/sidebar-data.ts`) is shown to every role. A VIEWER reaches the page, and `/status` 403s from `RolesGuard` with no `code`. The error map then shows the generic "Something went wrong" with Retry.
- **Blocked states** come from `GET …/agent/status` → `readiness`. See [UI states](#ui-states).
- Cross-cutting rules: [global/](../../../../../global/) (permissions and feature gating, errors).

## Inputs
- **Route params:** `business` (the business *type*, used for vocabulary only) and `slug`.
- **Query params:** none.
- **Parent layout data used:**
  - `businessId` comes from the `[slug]` layout. The API is keyed on it, not on the slug.
  - `businessType` sets the prompt vocabulary.
  - `user.name` provides the first name for the greeting.
- **Section load:** `ssr = false`, client only. The markdown pipeline crashes SSR.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout load | `GET /business/:businessId/agent/sessions` (`lib/api/agent.ts#listSessions`) | Sidebar list | Once for the whole section, so switching threads doesn't refetch. Uses the load's `fetch`, so it bypasses the client cache. A failure returns `sessions: []` without blocking. Server order: pinned first, then `lastMessageAt` desc. Paged by `nextCursor`. |
| layout mount, if `readiness.state === 'unknown'` | `GET /business/:businessId/agent/status` (`getAgentStatus`) | Readiness, tool count, providers, default provider, `locale {currency, timezone}`, optional `quota {messagesUsed, messagesLimit}` | Goes through the browser client, so it is cached for 30 s. |
| sidebar search / archived toggle | `GET …/agent/sessions?q=&archived=true` (`listSessions`) | Filtered list | Search is debounced 250 ms. `archived=true` is sent only when the toggle is on. |
| "Load more" | `GET …/agent/sessions?cursor=…` | Next page | Results are de-duplicated by id. |

All agent paths are verified in `routes.json` (module `agent`, `agent.controller.ts`).

**Mock mode:** with `PUBLIC_AGENT_MOCK=1`, every `lib/api/agent.ts` call is served from `agent.mock.ts` fixtures. The rebuild should drop this mode, or keep it dev-only.

## Client state
- **Shared store** `agent` (`lib/stores/agent.svelte.ts`, a module-scoped singleton class). It is shared with the floating `JayPanel` that `[slug]/+layout.svelte` mounts on every business page.
  - `bind(businessId)`: on a business change it resets *everything*: sessions, chats, cursors, query, provider, feedback and the pending prompt.
  - `primeSessions(sessions, cursor)` seeds the store from the layout load.
  - Fields:
    - `readiness`: `unknown | checking | ready{toolCount, providers, defaultProviderSlug, quota?} | blocked{code, message}`
    - `currency` and `timezone`: default INR/UTC until `/status` answers
    - `sessions`, `sessionsCursor`, `sessionsLoading`, `sessionsLoadingMore`, `sessionsError`, `query`, `showArchived`
    - `pendingPrompt`
    - `providerSlug`: model-picker override; `null` means the server default
    - `exporting`
- **Page-local state:**
  - `starting`: guards against double submit.
  - Empty state: `expanded` is the one open capability card, or null.
  - Sidebar: `pendingDeleteId` and `creating`.
  - List item: `renaming` and `draft`.
- **Derived values:**
  - `userName` is the first whitespace token of `user.name`.
  - `labelsFor(businessType)`:

    | Business type | Operation | Customer |
    |---|---|---|
    | salon / spa | appointment | client |
    | clinic | appointment | patient |
    | gym | membership | member |
    | default | order | customer |

  - `recent` is the first 4 non-archived sessions.
  - The sidebar groups sessions as Pinned / Today / Yesterday / Previous 7 days / Older (`groupSessions`, by local midnight).
- **Persistence:** none in storage. History lives on the server.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Send the first message (composer, Enter) | text non-blank; `!starting` | `POST /business/:businessId/agent/sessions` (`createSession`) | The new session is prepended to the sidebar and marked hydrated, so no GET is made for it. The text is parked in `agent.pendingPrompt`. Navigates to `…/assistant/:id`, where the session page sends it. | `starting` is reset and the text is lost. There is no message (unhandled rejection). |
| Click a suggested prompt (expand a card first) | as above | same | same | same |
| Open a recent conversation (up to 4 links) | none | none (navigation) | `…/assistant/:id` | none |
| New conversation (sidebar button, or key `n`) | `!creating` | `POST …/agent/sessions` | navigates to the new id | silent |
| Search conversations (key `/` focuses `[data-agent-session-search]`) | none | `GET …/sessions?q=` (debounced 250 ms) | replaces the list | `sessionsError` shown in the sidebar (`role=alert`) |
| Toggle "Archived" view | none | `GET …/sessions?archived=true` | list replaced | `sessionsError` |
| Load more | `sessionsCursor` set | `GET …/sessions?cursor=` | appended, de-duplicated | `sessionsError` |
| Rename (menu → inline input; Enter commits, Escape cancels, blur commits) | trimmed, non-empty and changed | `PATCH …/agent/sessions/:id` `{title}` (`updateSession`) | optimistic; list re-sorted and replaced with the server row | the previous row is restored and `sessionsError` shown |
| Pin / unpin | none | `PATCH …/sessions/:id` `{pinned}` | optimistic; re-sorted with pinned first | rolled back, `sessionsError` |
| Archive / restore | none | `PATCH …/sessions/:id` `{archived}` | removed from the current view if it no longer matches `showArchived` | rolled back, `sessionsError` |
| Export (menu, or key `e` on an open thread) | none | `GET …/sessions/:id`, then `GET …/sessions/:id?before=<cursor>` repeated (at most 200 pages) | Downloads Markdown (`toMarkdown`, `exportFilename` in `components/assistant/export-session.ts`) with times in the business timezone. The menu item shows "Exporting…". | `sessionsError` |
| Delete (menu → ConfirmDialog) | confirm | `DELETE …/agent/sessions/:id` (`deleteSession`) | Optimistic removal, then the cached `Chat` is dropped. If it was the open thread, navigates to `…/assistant`. | The list snapshot is restored and `sessionsError` shown. The error is re-thrown unhandled, so no navigation. |
| Retry readiness (on a blocked error card) | blocked | `GET …/agent/status` | readiness re-evaluated | stays blocked |

Shortcuts (layout `createShortcutHandler`) are single unmodified keys: `n`, `e` and `/`. They are ignored while focus is in an input, textarea, select or contenteditable. None of them is destructive.

## UI states
- **Readiness checking:** the composer and the "N tools connected" chip are shimmered, not hidden.
- **Ready:**
  - The chip shows `toolCount`.
  - With `quota.messagesLimit` non-null, it also shows `limit − used` "messages left today".
  - The model picker appears only when there are 2 or more providers. The default label is the provider for `defaultProviderSlug`, or "Automatic".
- **Blocked:**
  - The composer is replaced by an error card from `agentErrorCopy(code, message)` (`components/assistant/agent-errors.ts`), with a Retry action.
  - Codes and their copy and actions:

    | Code | Meaning | Action |
    |---|---|---|
    | `NO_PROVIDER` | no AI provider enabled | admin must act |
    | `NO_APPROVAL_SECRET` | assistant not fully configured | admin must act |
    | `FEATURE_DISABLED` | assistant off for this business | link to `settings/features` |
    | `FEATURE_GRACE_READONLY` | read-only during billing grace | link to `settings/billing` |
    | `NO_TOOLS` | this role has no usable tools | none |
    | `INVALID_CURSOR` | page marker out of date | reload |
    | `NOTHING_TO_RESUME` | the approval is no longer pending | reload |
    | `QUOTA_EXCEEDED` | today's allowance used up; resets at business-local midnight | none |
    | `RATE_LIMITED` | too many requests | retry |
    | `SESSION_NOT_FOUND` | conversation deleted or owned by another account | none |
    | `NETWORK` | connection failure | retry |

  - Unknown codes fall back to "Something went wrong", with the server message if it has one, and Retry.
  - A thrown `ApiError` keeps its body `code`. Before the fix it was collapsed to `NETWORK`.
- **Sidebar:**
  - Loading shows shimmer placeholder rows.
  - The empty state has its own copy.
  - Errors appear as an inline alert line.
  - "Load more" shows a spinner while loading.
- **Mobile:** the sidebar becomes a left drawer that closes automatically when the active session changes.

## Realtime
None. There are no sockets or polling. The list refreshes only on the explicit actions above, and per session through `refreshSession` after each turn (see `[sessionId]`).

## Validation rules
- A message must be non-blank after trim.
- A rename must be non-empty after trim and differ from the current title.
- Server: the stable `code` on every non-2xx response (contract `docs/contracts/agent-api.md` v1.5) must be switched on, not displayed raw.

## Navigation
- **Reached from:** the sidebar nav "Assistant"; `n` from anywhere in the section; deleting the open thread.
- **Goes to:** `…/assistant/:sessionId`; the error-card links `…/settings/features` and `…/settings/billing`. Usage and quota detail are in `…/settings/assistant-usage`, not linked from here.

## Design references
Refs: [R11](../../../../../../design-refs/R11-bento-dashboard-ask-ai.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../design-refs/README.md).
- R11's "just ask me anything" prompt is this page's empty-state composer. The same input also appears on the business dashboard (`BIZ-DASHBOARD-SA-07`) and in the reports header (`DASHBOARD-REPORTS-SA-05`); a question typed there arrives here as the first message of a new session (`ASSISTANT-SA-03`).
- R11's quick actions are the existing suggested prompts, in the orders vocabulary at launch.
- **Gating:** the same as the page, `AGENT_ROLES` with `ai-assistant` on, with readiness from `GET …/agent/status`. A blocked code replaces the prompt with the AI-FR-03 card; the prompt is never hidden without explanation.
- **Don't copy:** voice input (mic), the mood rating, the "system lock" tile and the date tile.

## Known issues and rebuild notes
- **Role gating:** hide the nav entry and route for VIEWER. The backend excludes VIEWER, and the UI currently shows a generic error. Map a role 403 to a proper "not available for your role" state.
- **30 s client GET cache (FE §4):**
  - `loadSessions` (search, archived toggle) is cached by URL. Repeating a query or toggling back within 30 s returns a stale list, even after rename, archive or delete.
  - `/status` is cached, so the quota counter goes stale.
  - The rebuild must bypass the cache for these, or invalidate on mutation.
- `newSession` failures on the empty state and sidebar are unhandled: the message is silently lost. Surface the error and keep the typed text.
- Clearing a thumbs rating is local only. The contract has no DELETE, so the server keeps the last rating. This is intentional and should be documented in the UI.
- The store is a module singleton shared with the floating panel. Keep one `Chat` per session and never rebuild it mid-stream (see `[sessionId]`).
- Exports build Markdown client-side from paged GETs, not from a server export URL, so FE-02 does not apply.
- Verified routes (`agent.controller.ts:101-328`): `GET status`, `POST/GET sessions`, `GET/PATCH/DELETE sessions/:id`, `POST sessions/:id/branch`, `POST messages/:id/feedback`, `GET usage` (used by `settings/assistant-usage`), `POST sessions/:id/chat`. `AGENT_ROLES` = super admin, franchise owner, restaurant owner, manager, staff (no VIEWER, no ACCOUNTANT).
- **Backend (open, queued):** AI-11, customer PII is sent to free-tier third-party models with no disclosure or opt-out; AI-13, quota is off by default and per user only.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ASSISTANT-MF-01` | P1 | No role check: VIEWER and ACCOUNTANT see the nav entry and land on a generic "Something went wrong" (the role 403 has no `code`). | Hide nav and route for roles outside `AGENT_ROLES`; show a "not available for your role" state on a bare 403. | `agent.controller.ts:58`; `sidebar-data.ts` |
| `ASSISTANT-MF-02` | P1 | `createSession` failure on the empty state or sidebar is unhandled; the typed text is lost. | Show the error (by code) and keep the draft. | `assistant/+page.svelte`; layout `newSession` |
| `ASSISTANT-MF-03` | P1 | Session list (search/archived toggle) and `/status` go through the 30 s client GET cache: stale lists after rename/archive/delete; stale quota. | Bypass the cache for agent reads, or invalidate on every mutation and after each chat turn. | FE §4 |
| `ASSISTANT-MF-04` | P2 | Delete failure re-throws unhandled after restoring the list. | Handle in place; no unhandled rejection. | `agent.svelte.ts` `deleteSession` |
| `ASSISTANT-MF-05` | P2 | Clearing a thumbs rating is local-only and silently reappears on reload. | Either don't offer "clear", or say it isn't saved. | contract `docs/contracts/agent-api.md` (no DELETE) |
| `ASSISTANT-MF-06` | P2 | `PUBLIC_AGENT_MOCK=1` serves every call from fixtures in any build. | Dev-only or removed. | `lib/api/agent.mock.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ASSISTANT-SA-01` | P1 | Disclosure (and an owner opt-out / model restriction) that business and customer data is sent to third-party AI providers. | needs backend work (AI-11: no opt-out; free models auto-enabled) | `07-ai-agent-mcp.md` AI-11; DATA-COMPLIANCE |
| `ASSISTANT-SA-02` | P2 | Link the quota chip to `settings/assistant-usage`. | existing endpoint `GET /agent/usage` | `agent.controller.ts:294` |
| `ASSISTANT-SA-03` | P2 | Accept a question handed off from another entry point (dashboard prompt, reports header) and send it as the first message of a new session. The hand-off goes through the client-core assistant store, not a URL param. On create failure the text stays in the composer (AI-FR-09). | existing `POST …/agent/sessions` + `POST …/agent/sessions/:sessionId/chat` | design-refs R11 |
