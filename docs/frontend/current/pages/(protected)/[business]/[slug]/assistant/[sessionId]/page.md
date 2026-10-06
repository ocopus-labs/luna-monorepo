# Assistant (JAY): conversation thread

- **Route:** `/[business]/[slug]/assistant/[sessionId]` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/assistant/[sessionId]/+page.svelte` (+ `+page.ts`)
- **Area:** AI assistant

The section layout covers the sidebar, shortcuts, store binding and readiness. It is documented in [`assistant/`](../page.md); this page doesn't repeat it.

## Purpose
This page holds one saved conversation with the assistant. The operator asks questions that are answered from live business data through tool calls. They approve or reject actions that change data, and they manage individual messages: edit, regenerate, branch, rate, copy.

## Access
- Same as [`assistant/`](../page.md#access):
  - Backend `AGENT_ROLES` excludes VIEWER.
  - Every route has `@RequireBusinessFeature('ai-assistant')`.
  - The UI redirects on the `ai-assistant` feature only. There is no UI role check.
- Sessions are per user. A session id that belongs to another account, or was deleted, returns `SESSION_NOT_FOUND`.
- During a billing grace period, every non-GET (that is, every send) returns `FEATURE_GRACE_READONLY`.
- Cross-cutting rules: [global/](../../../../../../global/).

## Inputs
- **Route params:** `sessionId`.
- **Query params:** none.
- **Parent layout data used:** `businessId` (via `agent.businessId`, bound by the section layout) and `sessions`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`+page.ts`, client only) | `GET /business/:businessId/agent/sessions/:sessionId` (`lib/api/agent.ts#getSession`) | `{session, messages, prevCursor?}`: the newest page of the transcript (50 by default) | Uses the load's `fetch`, so there is no client cache. **Errors are swallowed**: it returns `messages: null` and the page hydrates from the store or renders an empty thread. There is never an error page. |
| mount, when the load gave no messages and the session isn't hydrated | `GET …/sessions/:sessionId` (`agent.hydrate`) | Retry the fetch | Browser client, so it is cached for 30 s. Freshly created sessions are pre-marked hydrated and skip this. Branched sessions are not, so they fetch the copied transcript. |
| "Load earlier messages" | `GET …/sessions/:sessionId?before=<prevCursor>` | Prepend older history | Refused while a turn is in flight. De-duplicated by id. Also absorbs feedback and usage for the older messages. |
| after every finished turn (`onFinish`) | `GET …/sessions/:sessionId?limit=1` (`agent.refreshSession`) | Update the sidebar title (generated server-side after the first exchange), counters and order | Failures are ignored. **Cached for 30 s by URL**, see the known issues. |
| send / regenerate / approval resume | `POST /business/:businessId/agent/sessions/:sessionId/chat` (`chatStreamUrl`) | Streams an AI SDK UI message stream | The absolute URL is built from `PUBLIC_API_BASE`, with `credentials: 'include'` because auth is by cookie and possibly cross-origin. The request is owned by `@ai-sdk/svelte` `DefaultChatTransport`. |

Every path is checked against `routes.json` (module `agent`). Each route carries `@RequireBusinessFeature('ai-assistant')` and `@BusinessRoles(...AGENT_ROLES)`.

### Chat request body (`prepareSendMessagesRequest` in `agent.svelte.ts`)
| Trigger | Body |
|---|---|
| New message | `{ message: <last UIMessage only>, providerSlug?, ...body }`. The **server owns history**, so the client never posts the transcript. That prevents forged assistant or tool turns, and keeps the payload bounded. |
| Regenerate | `{ regenerateFromMessageId: messageId ?? <last message id>, providerSlug? }`. No message. |
| Edit and resend | `{ message: <replacement>, regenerateFromMessageId: <edited id> }`. The server supersedes that turn and everything after it, then appends the replacement. |
| Approval resume | Sent automatically by the SDK (`sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses`) once every pending approval in the last assistant message has an answer. |

## Client state
- **Page:** `chat: Chat | null`, which comes from `agent.hydrate(sessionId, {messages, prevCursor})`.
  - The effect re-binds on every `sessionId` change and cancels any stale resolution.
  - After binding it consumes `agent.pendingPrompt` (text typed on the empty state) exactly once and sends it.
- **Store** (`lib/stores/agent.svelte.ts`):
  - One `Chat` per session id, kept in a private map. Chats are only ever created, never replaced, so navigating away and back mid-stream keeps the answer that is still arriving.
  - `#hydrated` holds the sessions already fetched.
  - `messageCursors[sessionId]`: `undefined` means not loaded yet, `null` means the whole thread is loaded, and a string means older pages exist.
  - `messageFeedback[messageId]` (`'up' | 'down'`) and `messageUsage[messageId]` (`{promptTokens, completionTokens, latencyMs, modelId}`) sit beside the SDK messages, because a `UIMessage` has nowhere to hold them. They are seeded on hydrate and on loading older pages.
  - Other fields: `editingMessageId`, `loadingOlder`, `providerSlug`, `currency` and `timezone` (from `/status`; every rendered amount and date uses them).
- **Derived:**
  - `busy` = `chat.status` is `submitted` or `streaming`.
  - `canRetry` = there are messages and `!busy`.
  - `liveParts` = the parts of the trailing assistant turn, which drive the status line.
  - Per message: a consequence index (`data-consequence` parts keyed by `toolCallId`) and the source calls (tool parts with `output-available`).
- **Persistence:** none client-side. The transcript is on the server, so a hard refresh restores it.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Send a message (Enter sends, Shift+Enter adds a newline) | non-blank; ready | `POST …/chat` `{message}` | The answer streams in. The status line shows live tool and reasoning progress. `onFinish` triggers `refreshSession`. | `chat.error` is rendered by `agentErrorFrom(error)` (see Errors below). Retry is offered when `canRetry`. |
| Stop | `status === 'streaming'` | aborts the stream (`chat.stop()`) | the partial answer is kept | none |
| Pick a provider/model (composer) | 2 or more providers in `/status` | none; sets `agent.providerSlug` | sent as `providerSlug` on later turns | none |
| Approve a tool call ("Don't do it" is the primary, first-focused button; the approve button is labelled with the consequence, e.g. "Cancel order ORD-1043") | part `state === 'approval-requested'` and `approval.isAutomatic` is not true; buttons are disabled while `busy` | `chat.addToolApprovalResponse({id, approved})`, then an automatic `POST …/chat` once every approval in the turn is answered | The card becomes "Approved — …" or "Rejected. Nothing was changed." The tool then runs, or reports `output-denied`. | `NOTHING_TO_RESUME` if the approval is no longer pending |
| Retry after an error | `canRetry` | `agent.regenerate(chat.id, lastId)`, then `POST …/chat {regenerateFromMessageId}` | A trailing user turn is asked again. A trailing assistant turn is replaced. | `sessionsError` |
| Regenerate an answer (message action) | `!busy` | `POST …/chat {regenerateFromMessageId}` | the SDK truncates its copy and the server supersedes its copy | `sessionsError` |
| Edit a question (user message, inline editor; Enter sends, Escape or Cancel exits) | `!busy`; trimmed text is non-empty | `POST …/chat {message, regenerateFromMessageId}` | The local thread is sliced to just before the edited turn, then the new turn streams. | The pre-edit snapshot is restored and `sessionsError` set. |
| Branch from a message | none | `POST /business/:businessId/agent/sessions/:sessionId/branch` `{messageId, title?}` (`branchSession`) | The new session is prepended to the sidebar and the page navigates to `…/assistant/:newId`. The copy includes the named message. | `sessionsError`; stays on the current thread |
| Rate an answer up or down | none | `POST /business/:businessId/agent/messages/:messageId/feedback` `{rating, note?}` (`sendMessageFeedback`) | Applied optimistically. Clicking the same thumb again clears it **locally only**; there is no DELETE. | The previous rating is restored and `sessionsError` set. |
| Copy a message | none | `navigator.clipboard.writeText` (the text parts joined) | brief confirmation | none |
| Load earlier messages | `hasOlderMessages`; `!busy` | `GET …/sessions/:id?before=` | prepended | `sessionsError` |
| Open a source (the sources strip under a settled answer) | the answer has `output-available` tool calls | none | scrolls to and focuses that tool-call card (`#tool-call-<toolCallId>`) | none |
| Export (key `e`) | none | see the [assistant page](../page.md#user-actions) | Markdown download | none |

Message actions are hidden while a turn is streaming, because they would mutate the array that is being written to.

## UI states
- **Hydrating:** a spinner with "Loading conversation…" until `chat` is bound. If hydration fails, the binding stays null; there is no error state today.
- **Empty thread:** the prompt "Ask JAY anything about your business."
- **Readiness blocked:** the whole thread is replaced by the error card for the readiness code, with Retry. See [assistant UI states](../page.md#ui-states). While readiness is resolving, the composer is shimmered.
- **Streaming:**
  - The status line shows the live parts.
  - A reasoning block shows as "streaming" only on the last message while `status === 'streaming'`.
  - Tool-call cards and their states:

    | State | Label |
    |---|---|
    | `input-streaming` | Preparing |
    | `input-available` | Running |
    | `approval-requested` | Needs approval |
    | `approval-responded` | Approved |
    | `output-available` | summary, or "Done" |
    | `output-denied` | Rejected |
    | `output-error` | Failed, with `errorText` |

    Each card shows a duration. Details are hidden while the input is still streaming.
- **Tool results:**
  - Outputs in the envelope shape (`components/assistant/tool-call/envelope.ts`) render by `kind`:
    - `table`, `record` and `series` use the typed column formats (money uses the business currency).
    - `text` and `raw` fall back to a JSON block.
  - The envelope check is structural, because business data can contain a field named `kind`. Outputs that are not envelopes, from older transcripts, render raw.
- **Approval card:**
  - The text is the server-written consequence (`data-consequence` part: `{toolCallId, text, severity}`), with `Run <tool label>` as the fallback. `severity: 'high'` is the more severe variant.
  - It always states that the action changes live data and cannot be undone from here.
  - **The server decides which calls need approval** (its destructive-tool gate). Approvals are HMAC-signed server-side, and `NO_APPROVAL_SECRET` blocks readiness when signing isn't configured. Automatic approvals (`isAutomatic`) show no card.
- **Errors** (`components/assistant/agent-errors.ts#agentErrorFrom`):
  - The code is recovered from the transport's error message: first the JSON body `code`, then a regex over the known codes.
  - A `TypeError` or "failed to fetch" maps to `NETWORK`.
  - Errors after the stream has opened have no body, so they map to the generic entry.
  - The server message is used only as the fallback text. `message` may be an array, which is joined with "; ".
  - The code table is in [assistant UI states](../page.md#ui-states).
  - Codes that matter mid-thread:
    - `QUOTA_EXCEEDED`: the daily allowance, which resets at business-local midnight.
    - `RATE_LIMITED`: offers retry.
    - `FEATURE_GRACE_READONLY`: links to billing.
    - `SESSION_NOT_FOUND`.
    - `NOTHING_TO_RESUME`.
- **Long thread:** "Load earlier messages" appears only once the first load has settled and a `prevCursor` exists.

## Realtime
- The answer streams over the chat POST response. That stream is the only realtime channel; there are no sockets or polling.
- After each turn, `refreshSession` re-reads the session metadata so the sidebar title and order update.
- The floating `JayPanel` uses the same store and `Chat` instances, so a thread open in both stays in sync.

## Validation rules
- A send or edit needs trimmed, non-empty text.
- Regenerate, edit, load-older and the message actions are refused while `busy`.
- Approve and Reject are disabled while `busy`.
- Server rules the UI must surface: quota, rate limit, grace read-only, the role 403 (it has no code today), and session ownership.

## Navigation
- **Reached from:** the empty state (first message or suggested prompt), the sidebar, the recent links, a new conversation (`n`), a branch from another thread, or a deep link.
- **Goes to:** a branched thread (`…/assistant/:newId`); after deleting the open thread, `…/assistant`; the error-card links (`settings/features`, `settings/billing`).

## Known issues and rebuild notes
- **Client GET cache (FE §4):**
  - `refreshSession` calls `GET …/sessions/:id?limit=1` after every turn. Within 30 s of the previous turn it gets the cached response, so the sidebar title and counters lag.
  - `hydrate` and `exportSession` (the first page) can also be stale.
  - In the rebuild, agent reads should bypass the cache, or each POST to `…/chat` should invalidate them.
- **Don't rebuild a `Chat` mid-stream.** Memoise one per session in a store that outlives the route, because the floating panel and the page share it.
- **Don't send the transcript.** Send `{message}`, `{regenerateFromMessageId}`, or both. The server owns history.
- **Handle errors by code.** The current transport surfaces pre-stream errors as text containing the JSON body, so the code has to be parsed out. A rebuild with its own transport should read the status and body directly. Add a mapping for role 403s (VIEWER) and for `PLAN_FEATURE_REQUIRED` / `FEATURE_DISABLED` arriving mid-thread.
- A hydration failure leaves a permanent spinner (`chat` stays null). Add an error state with retry.
- Usage and cost: per-message `usage` is shown in the message actions. `costMinor` is always 0 server-side, so render tokens, not money (see `settings/assistant-usage`).
- Open backend AI items queued in FIX-LOG: AI-05, 06, 07, 10, 11 and 20. Re-check them before relying on the approval and quota semantics. What they mean for this page:

| ID | Effect on the thread |
|---|---|
| AI-05 | `invoke_tool` skips the inner tool's schema, so limits/enums the UI assumes may not hold in tool output. |
| AI-06 | A concurrent or replayed approval continuation can run an approved money tool twice. |
| AI-07 | The approval answer replaces the server's tool part wholesale; a client can forge `output-available`. |
| AI-11 | Customer PII reaches third-party models with no disclosure. |
| AI-20 | `create-order` / `add-order-items` tools always fail (`output-error`). |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ASSISTANT-SESSIONID-MF-01` | P0 | An approval resume can be sent twice (double click across devices, retry after a dropped stream), and the server may run an approved money tool twice (AI-06). | Send each approval response exactly once; lock the card after the first answer; never auto-retry a resume. On a dropped stream, re-read the session instead of resending. | AI-06; `agent.svelte.ts` `sendAutomaticallyWhen` |
| `ASSISTANT-SESSIONID-MF-02` | P1 | Load errors are swallowed (`messages: null`) and a failed hydrate leaves a permanent spinner. | Error state with retry; `SESSION_NOT_FOUND` gets its own copy and a link back to the list. | `[sessionId]/+page.ts`; `agent.hydrate` |
| `ASSISTANT-SESSIONID-MF-03` | P1 | Codes are scraped from the transport's error text; errors after the stream opens map to the generic entry; role 403 has no mapping. | Own transport reading status + body `code`; map `FEATURE_GRACE_READONLY`, `FEATURE_DISABLED`, `PLAN_FEATURE_REQUIRED`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `NOTHING_TO_RESUME`, role 403. | `agent-errors.ts#agentErrorFrom` |
| `ASSISTANT-SESSIONID-MF-04` | P1 | During billing grace every send fails mid-composer. | When `/status` reports grace read-only, disable the composer up front and link to billing. | FIX-LOG access batch "grace read-only for MCP/agent" |
| `ASSISTANT-SESSIONID-MF-05` | P1 | `refreshSession` (`GET …?limit=1`) and the hydrate GET hit the 30 s client cache, so title/counters lag. | Bypass the cache, or invalidate after each `…/chat` POST. | FE §4 |
| `ASSISTANT-SESSIONID-MF-06` | P1 | The approval response carries the whole tool part, which the server stores as-is (AI-07). | Send only the approval answer (`{toolCallId, approved}`), never the tool part or its output; needs a backend contract change so the server stops accepting the whole part. | AI-07 |
| `ASSISTANT-SESSIONID-MF-07` | P2 | `costMinor` is always 0, so any money display of usage is wrong. | Show tokens only. | AI-13 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ASSISTANT-SESSIONID-SA-01` | P1 | Explain known-broken tools (order creation, AI-20) instead of a bare "Failed". | needs backend work (fix AI-20) | AI-20 |
| `ASSISTANT-SESSIONID-SA-02` | P2 | Server-side clearing of a rating. | needs backend work (no DELETE in the contract) | `docs/contracts/agent-api.md` |
