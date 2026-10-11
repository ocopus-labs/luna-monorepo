# PRD 15 — AI assistant and API keys

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update). AI order creation (AI-20) is out of scope.
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced sections: §4 capability map, §6 data fetching, §7 errors, §8 money paths & idempotency. The assistant wire contract is `docs/contracts/agent-api.md` (v1.5); this PRD doesn't restate it.

## 1. Problem and goals

The assistant can run an approved destructive tool twice (AI-06), lets the client overwrite the server's tool part (AI-07), scrapes error codes out of transport text, shows a permanent spinner when a thread fails to load, serves stale lists and quota from a 30 s cache, and is offered to roles the backend rejects. The API-keys page offers `destructive` to managers, has no role or plan gate, and hides who minted each key.

| # | Goal (measurable) |
|---|---|
| G1 | An approval is answered **exactly once**: one approval POST per tool call, across double clicks, devices and dropped streams (AI-06, GAPS-23). |
| G2 | Every assistant failure maps to a code-specific state with the right action; no generic "Something went wrong" for a known code (`ASSISTANT-SESSIONID-MF-03`). |
| G3 | VIEWER and ACCOUNTANT never see an assistant entry point; STAFF and ACCOUNTANT never see the API-keys page at all (GAPS-35, GAPS-39, Q36). |
| G4 | The key-creation form offers exactly `grantable.scopes` and `grantable.permissions`; a manager can never submit `destructive` (`SETTINGS-API-KEYS-MF-01`). |
| G5 | The client never posts transcript history and never persists transcript content to client storage. |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

`AGENT_ROLES` = SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF. `API_KEY_ROLES` = SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER.

| Capability | Endpoint(s) | SA | FO | OWN | MGR | STAFF | ACCT | VIEWER | Gate |
|---|---|---|---|---|---|---|---|---|---|
| Assistant: status, sessions CRUD, branch, chat, feedback | `…/agent/{status,sessions,…,messages/:id/feedback}` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | feature `ai-assistant` |
| Assistant usage, scope `me` | `GET …/agent/usage` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | `ai-assistant` |
| Assistant usage, scope `business` | `GET …/agent/usage?scope=business` | ✓ | ✓ | ✓ | — | — | — | — | `ai-assistant` |
| Destructive tool runs (after approval) | server tool gate | per tool permission of the user | | | | | — | — | `ai-assistant` |
| API keys: list | `GET …/api-keys` | all keys | all keys | all keys | own keys | — (Q36: page hidden; BE-new-AI-02 adds the role) | — | — | — |
| API keys: grantable, create, rotate | `GET …/api-keys/grantable`, `POST …/api-keys`, `POST …/:id/rotate` | ✓ | ✓ | ✓ | ✓ | — | — | — | plan `api` (Enterprise) for create/rotate |
| API keys: revoke | `DELETE …/api-keys/:id` | any | any | any | own | — | — | — | works while suspended |
| Scope `destructive` | create/rotate | ✓ | ✓ | ✓ | — | — | — | — | |

Sources: [assistant](../current/pages/(protected)/[business]/[slug]/assistant/page.md#access), [assistant/[sessionId]](../current/pages/(protected)/[business]/[slug]/assistant/[sessionId]/page.md#access), [assistant-usage](../current/pages/(protected)/[business]/[slug]/settings/assistant-usage/page.md#access), [api-keys](../current/pages/(protected)/[business]/[slug]/settings/api-keys/page.md#access).

## 3. Scope

- **In:**
  - `/[business]/[slug]/assistant` and `/assistant/[sessionId]` ([doc](../current/pages/(protected)/[business]/[slug]/assistant/page.md), [doc](../current/pages/(protected)/[business]/[slug]/assistant/[sessionId]/page.md)).
  - The floating assistant panel mounted on every business page (shares the store with the page).
  - `/settings/assistant-usage` ([doc](../current/pages/(protected)/[business]/[slug]/settings/assistant-usage/page.md)).
  - `/settings/api-keys` ([doc](../current/pages/(protected)/[business]/[slug]/settings/api-keys/page.md)), including MCP connection snippets.
  - Third-party AI provider disclosure (GAPS-59).
- **Out / non-goals:**
  - AI order creation / add-items tools (AI-20; GAPS §5). If the server still exposes them, their failure state is explained (AI-FR-17), nothing more.
  - Owner opt-out / model restriction UI until AI-11 lands (AI-FR-30 is conditional).
  - Platform AI provider configuration (18-platform-admin).
  - Money display of assistant cost (`costMinor` is always 0, AI-13).
  - Server-side clearing of a rating (no DELETE; `ASSISTANT-SESSIONID-SA-02`).
  - Mock mode (`PUBLIC_AGENT_MOCK`) in non-dev builds.
  - Any API-keys view (even read-only) for STAFF, VIEWER or ACCOUNTANT (Q36).
  - A per-device disclosure acknowledgement: it is a server consent record (Q37).

## 4. User stories

| ID | Story |
|---|---|
| AI-US-01 | As a manager, I want to ask the assistant about today's sales and see which tools it used, so that I can trust the answer. |
| AI-US-02 | As a manager, I want any destructive action the assistant proposes to show exactly what will happen, with "Don't do it" as the safe default, so that I never cancel an order by accident. |
| AI-US-03 | As staff, I want the assistant to tell me plainly when I'm over my daily quota or rate-limited, and when it resets. |
| AI-US-04 | As a user, I want my conversations in the side panel and on the full page to stay in sync. |
| AI-US-05 | As an owner, I want to see assistant usage for me or the whole business. |
| AI-US-06 | As an owner on Enterprise, I want to mint an API key with only the scopes I choose, see who minted every key, and revoke any of them. |
| AI-US-07 | As a manager, I want to mint and rotate my own keys within my permissions, without being offered things I can't grant. |
| AI-US-08 | As an owner, I want to know that business and customer data goes to third-party AI providers before I use the assistant. |

## 5. Functional requirements

### 5.1 Access, readiness and the floating panel

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-01 | Assistant nav entry, floating panel launcher and routes exist only for `AGENT_ROLES` with `ai-assistant` enabled (capability map). A codeless 403 from any agent route renders "The assistant isn't available for your role". | VIEWER and ACCOUNTANT sessions: no nav entry, no launcher, direct URL shows the role state, no `/agent/status` call. | `ASSISTANT-MF-01`, GAPS-35, GAPS-20 |
| AI-FR-02 | Readiness from `GET …/agent/status` (uncached): `checking` (composer skeleton), `ready {toolCount, providers, defaultProviderSlug, quota?, locale}`, or `blocked {code}`. Re-read on business switch, after each completed turn, and on Retry. | After a turn, quota "messages left" decrements without reload. | `ASSISTANT-MF-03`, GAPS-15 |
| AI-FR-03 | Blocked codes render the code-specific card: `NO_PROVIDER`, `NO_APPROVAL_SECRET` ("An administrator must finish setup"), `FEATURE_DISABLED` (link Features), `FEATURE_GRACE_READONLY` (link Billing), `NO_TOOLS` ("Your role has no assistant tools"), `PLAN_FEATURE_REQUIRED` (upgrade). | One component test per code. | `assistant` UI states table |
| AI-FR-04 | Grace read-only: when status reports grace (or any call returns `FEATURE_GRACE_READONLY`), the composer is disabled up front with a billing link; history stays readable. | Grace business: composer disabled before typing; sessions list readable. | `ASSISTANT-SESSIONID-MF-04`, GAPS-37 |
| AI-FR-05 | **One `Chat` per session** held in a client-core store that outlives routes; the full page and the floating panel use the same instance. A `Chat` is never rebuilt mid-stream. Business switch disposes every `Chat` and resets the store. | Start streaming in the panel, navigate to the full page of the same session: the stream continues in place; no second chat POST. | `assistant/[sessionId]` rebuild notes |
| AI-FR-06 | Floating panel: opens on every business page for allowed roles, shows the current or a new session, can expand to the full page, keeps the draft across navigation, and closes with Escape (focus returns to the launcher). | Keyboard-only: open, type, Escape, reopen — draft kept, focus correct. | `assistant` Client state (panel) |
| AI-FR-07 | Store state uses `locale {currency, timezone}` from status; no hard-coded INR/UTC defaults in the store, even though launch businesses are INR and Asia/Kolkata (FIX-LOG 2026-10-06 India-only launch; the code stays generic). Times in messages and exports render in the business timezone. | Business in Asia/Kolkata: message times in IST. Unit test with a status `locale` of Europe/London: London times. No `INR` literal default in the store. | `client-storage.md` agent store, FIX-LOG 2026-10-06 |

### 5.2 Sessions

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-08 | Session list: search (`q`, debounced 250 ms), archived toggle, cursor pagination, pin, rename, archive/restore, delete (confirm), export (Markdown, business timezone). Reads uncached; every mutation updates the list from the server row. | Rename then reload: new title. Delete failure restores the row and shows an inline error, with no unhandled rejection. | `ASSISTANT-MF-03`, `-MF-04` |
| AI-FR-09 | New session from the empty state or panel: on `createSession` failure the typed text stays in the composer and the error shows by code. | Force 500 on create: draft kept, error card shown. | `ASSISTANT-MF-02` |
| AI-FR-10 | Shortcuts `n` (new), `e` (export), `/` (search) only outside editable elements; none destructive. | Typing "n" in the composer doesn't create a session. | `assistant` shortcuts |
| AI-FR-42 | **Question hand-off from other entry points** (business dashboard prompt, PRD 14 ANL-FR-43; reports header, ANL-FR-50). The entry point writes the trimmed question to the client-core assistant store (never a URL param or storage that outlives the tab) and opens the assistant. The assistant consumes it once: creates a new session (`POST …/agent/sessions`) and sends it as the first message (`POST …/agent/sessions/:sessionId/chat`). Readiness, blocked codes (AI-FR-03), grace (AI-FR-04), quota (AI-FR-15) and the first-use disclosure (AI-FR-28) apply first; while any of them blocks sending, the question waits in the composer unsent. On create or send failure the text stays in the composer (AI-FR-09). Business switch clears a pending hand-off. | Given a MANAGER types "Top items this week?" on the dashboard, then the assistant opens, the network log shows one session create and one chat POST whose `message` is that text, and the URL never contains it. Reloading the assistant afterwards doesn't send it again. Given the disclosure not yet acknowledged, the question sits in the composer until acknowledgement and nothing is sent. Force create 500: text kept in the composer, error shown. | `ASSISTANT-SA-03`, `BIZ-DASHBOARD-SA-07`, `DASHBOARD-REPORTS-SA-05`, design-refs R11 |

### 5.3 Thread: history, sending, hydrate

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-11 | **Server-owned history.** Each chat POST sends only `{message}` (last user message), `{regenerateFromMessageId}`, or both, plus `providerSlug?`. Never the transcript, never assistant or tool parts. | Request-body contract test: no `messages[]` array; no assistant role parts. | `assistant/[sessionId]` request table |
| AI-FR-12 | Hydrate from `GET …/sessions/:id` (newest 50) uncached; "Load earlier" with `before=<prevCursor>` refused while a turn is in flight; de-duplicated by id. | Load earlier twice quickly: one request; no duplicate messages. | `ASSISTANT-SESSIONID-MF-05` |
| AI-FR-13 | **Hydrate failure state:** load or hydrate errors show an error with Retry; `SESSION_NOT_FOUND` shows "This conversation was deleted or belongs to another account" with a link to the list; `INVALID_CURSOR` reloads the thread. Never a permanent spinner. | Force hydrate 500: error + Retry within the timeout (00 §6). Foreign session id: SESSION_NOT_FOUND state. | `ASSISTANT-SESSIONID-MF-02` |
| AI-FR-14 | Own transport reads HTTP status and the JSON body `code` before and during the stream (stream error frames); no regex over error text. | Unit: a 429 body `{code:'RATE_LIMITED'}` and a mid-stream error frame both map to their states. | `ASSISTANT-SESSIONID-MF-03` |
| AI-FR-15 | **Quota and rate errors:** `QUOTA_EXCEEDED` → "Today's assistant allowance is used up. It resets at midnight <business timezone>" with the reset time from `quota.resetsAt`; composer disabled until then. `RATE_LIMITED` → retry-after countdown, then re-enable. Quota chip links to Assistant usage. | Simulated quota: composer disabled, reset time shown in business time. | `assistant` codes, `ASSISTANT-SA-02`, AI-13 |
| AI-FR-16 | Message actions (regenerate, edit-and-resend, branch, copy, rate, sources) hidden while streaming. Edit slices locally before the edited turn and restores the snapshot on failure. Rating "clear" is not offered (not persisted server-side). | Click a rated thumb again: nothing changes. | `ASSISTANT-MF-05` |
| AI-FR-17 | Tool cards show live progress and results; a tool that fails shows the server error. Known-broken tools (AI-20 `create-order`, `add-order-items`) show "Creating orders from the assistant isn't available yet". | Seeded `output-error` for `create-order`: explanatory text. | `ASSISTANT-SESSIONID-SA-01`, AI-20 |
| AI-FR-18 | Usage per message shows tokens and latency only; no money. | No currency symbol rendered from `costMinor`. | `ASSISTANT-SESSIONID-MF-07`, AI-13 |

### 5.4 Approvals for destructive tools

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-19 | **The server decides** which calls need approval (signed approval request, `approval-requested` state). The client never decides and never shows a card for `isAutomatic` approvals. | A non-destructive tool shows no card; a destructive one does. | `assistant/[sessionId]` approvals |
| AI-FR-20 | **Consequence text:** the card's approve button is labelled with the server-written consequence (`data-consequence {toolCallId, text, severity}`), fallback "Run <tool label>". "Don't do it" is the primary, first-focused button. `severity: 'high'` uses the destructive variant and a one-line warning. | Cancel-order approval: approve label "Cancel order ORD-1043"; Tab order starts at "Don't do it". | `assistant/[sessionId]` approvals |
| AI-FR-21 | **Resume once.** Answering an approval locks the card immediately (both buttons disabled, state "Sending…"), sends one continuation containing only `{toolCallId, approved}` per answered approval, and never auto-retries it. The answered state is keyed by `toolCallId` in the shared store so the panel and page agree. | Double click and a second tab: exactly one continuation POST per toolCallId. | `ASSISTANT-SESSIONID-MF-01`, AI-06, GAPS-23, BE-22 |
| AI-FR-22 | **Dropped stream after an approval:** re-read the session (uncached) instead of resending; render whatever the server recorded (`output-available`, `output-denied`, `output-error`, or still pending). `NOTHING_TO_RESUME` → "This approval is no longer pending" and re-read. | Kill the connection after approving: thread re-reads; no second continuation; the tool result appears once. | `ASSISTANT-SESSIONID-MF-01`, `-MF-03` |
| AI-FR-23 | The approval payload never contains the tool part, input or output (AI-07 contract change). Until the backend rejects whole parts, the client still sends only the answer. | Contract test on the continuation body. | `ASSISTANT-SESSIONID-MF-06`, AI-07 |
| AI-FR-24 | After a turn that ran a money or catalogue tool, invalidate the affected client-core keys (orders, menu, inventory, coupons) so other screens refresh. | Assistant cancels an order: the orders list open in another view reflects it without manual reload. | 00 §6, GAPS-16 |

### 5.5 Assistant usage settings

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-25 | Route guarded on `ai-assistant` and `AGENT_ROLES`; feature-disabled (link Features) and role-forbidden are separate states. | Feature off: feature state; viewer: role state. | `SETTINGS-ASSISTANT-USAGE-MF-01` |
| AI-FR-26 | Shows totals (messages, tokens), daily series (missing days rendered as 0), today's count from `quota`, and quota limit/reset. No money. "Whole business" toggle only for SA/FO/OWN; a 403 on it keeps the previous data with an inline error. | Manager: no toggle. Owner toggle failure: previous chart stays, inline error. | `SETTINGS-ASSISTANT-USAGE-MF-02`, `-MF-03` |
| AI-FR-27 | Date range (`from`/`to`, business-local dates, default last 30 days, ≤ 366). Uncached fetch per change. | Change range: new request; URL keeps the range. | `SETTINGS-ASSISTANT-USAGE-SA-01` |

### 5.6 Disclosure

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-28 | First use per user per business shows a disclosure: business data and customer data may be sent to third-party AI providers (named from `status.providers`); the user acknowledges before the first send. Same text on Assistant usage and Features settings. The acknowledgement is a **server-side consent record per user per business** (Q37; BE-new-AI-03), read with status and written on acknowledge; nothing is kept per device. | New user: send disabled until acknowledged and no chat POST is possible. After acknowledging on device A, device B shows no prompt (consent read from the server). A failed consent write keeps send disabled with a retry. | `ASSISTANT-SA-01`, GAPS-59, AI-11, Q37 |
| AI-FR-29 | Transcript content is never written to localStorage, IndexedDB or SW caches; agent API responses are NetworkOnly. Sign-out disposes chats. | After a session, Cache Storage and IndexedDB contain no message text (test). | GAPS-55, GAPS-57, GAPS-06 |
| AI-FR-30 | Owner opt-out / model restriction control ships only when AI-11 provides the setting; until then the capability map hides it. | Flag off → no control. | AI-11, BE-22 |

### 5.7 API keys

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| AI-FR-31 | Page and nav entry for SA/FO/OWN/MGR only; STAFF and ACCOUNTANT get no read-only list (Q36). Others get the role-required state; both a codeless 403 and `API_KEY_ROLE_REQUIRED` map to it. The backend adds `API_KEY_ROLES` to `GET /api-keys` (BE-new-AI-02). | Given STAFF, VIEWER or ACCOUNTANT, by URL: role state; no `GET …/api-keys` or `grantable` call; no settings nav entry. With BE-new-AI-02 deployed, a STAFF `GET …/api-keys` returns 403. | `SETTINGS-API-KEYS-MF-02`, BE-31, GAPS-20, Q36 |
| AI-FR-32 | **Plan gate:** create and rotate require the Enterprise `api` feature (business owner's plan). Without it: an upgrade panel naming Enterprise; existing keys remain listable and revocable. `PLAN_FEATURE_REQUIRED` (`feature:'api'`) from any mint renders the same panel. | Pro business: no Create; existing key revocable. | `SETTINGS-API-KEYS-MF-03`, GAPS-38, AI-04 |
| AI-FR-33 | **Scopes from `grantable.scopes`, permissions from `grantable.permissions`** (effective permissions, revocations excluded), permissions filtered to selected scopes. `destructive` appears only if `grantable.scopes` includes it (owners) and is never part of "Select all". If `grantable` fails to load, Create is disabled (no hardcoded fallback catalogue). | Manager form: no `destructive`. Owner "Select all": `destructive` unchecked. Grantable 500: Create disabled with retry. | `SETTINGS-API-KEYS-MF-01`, `-SA-01`, GAPS-39, AI-01, AI-03 |
| AI-FR-34 | Create: name, ≥ 1 scope, ≥ 1 permission, optional expiry (future date, business timezone). The raw key is shown **once**, masked with reveal and copy, plus MCP config and CLI snippets built from the public API base; leaving the dialog warns that the key can't be shown again. | After closing, the key is not retrievable anywhere in the UI or client storage. | api-keys User actions |
| AI-FR-35 | Errors on create/rotate by message/code: scope or permission ceiling 400 → list the refused items; "Maximum of 5 active API keys per business" → limit state (count is business-wide; label managers' visible count "your keys"). | Sixth key: limit message; manager count label reads "Your keys: 2". | `SETTINGS-API-KEYS-MF-06` |
| AI-FR-36 | **Owners see every key** with the minter (`user {name, email}`), and can revoke any. Managers see and revoke only their own. **Rotate** only on the caller's own active keys. | Owner view: minter column; Rotate absent on another user's key. | `SETTINGS-API-KEYS-MF-04`, AI-02 |
| AI-FR-37 | Rotate: confirm explaining the old key stops working immediately on success; the new key is revealed once. A refused rotation (plan/ceiling) states the old key still works. | Refused rotation: copy "Your existing key is unchanged". | api-keys rotate behaviour |
| AI-FR-38 | Revoke: confirm naming the key and stating live MCP sessions close. Works while the business is suspended (revoke and list are allowed). | Suspended business: list and revoke work; create hidden. | api-keys Access (`@AllowInactiveBusiness`) |
| AI-FR-39 | **Key lifecycle copy:** the page states that a key stops working when its minter leaves the business, is downgraded below the key's permissions, the business is suspended, or the plan loses `api`; that scopes for disabled features are dropped at call time; and that during the billing grace period gated scopes are **read-only** for MCP. Inactive keys show the reason from `inactiveReason` (Q37; BE-new-AI-04): `revoked` → "Revoked", `minter_removed` → "Inactive: the person who created it left the business", `plan` → "Inactive: your plan no longer includes API access", `business_status` → "Inactive: the business is suspended"; an absent or unknown reason → "Inactive". | Copy present. A key whose minter was removed shows the `minter_removed` text after reload; one component test per reason, plus the unknown fallback. | `SETTINGS-API-KEYS-SA-02`, AI-02, FIX-LOG access batch (MCP grace read-only), Q37 |
| AI-FR-40 | Permission and scope labels, and the grouping of permissions under scopes, come from the server labels endpoint (Q74; BE-new-AI-05), one source with no client copy. The create form filters permissions by the selected scopes using that mapping. Until the endpoint deploys, labels fall back to `packages/domain` (generated from `roles.constants.ts`) grouped by resource. | With BE-new-AI-05: selecting scope `read` lists only the permissions the endpoint maps to it, with server labels; a label changed on the server shows without a client release. Before it: CI diff of permission keys passes. | `SETTINGS-API-KEYS-SA-03`, GAPS-48, Q74 |
| AI-FR-41 | Load errors show error + retry (never an empty list). | Force list 500: error state. | `SETTINGS-API-KEYS-MF-05` |

### 5.8 Allowance (amendment, assistant brief §7, phase B)

Replaces AI-FR-15's daily-only model. Built in phase B (BE-AI-05/06/07/10/16); contract v1.8.

- **Business allowance per period**, from the plan (`aiMessagesPerPeriod`, trial `aiTrialMessages`; planning defaults Pro 1,000, Enterprise 5,000, Pro trial 150 — not final pricing, editable in the platform plan editor). The period is the business-local calendar month (IST fallback); a trial is one period.
- **What counts (D7):** one user turn (send, regenerate, edit-and-resend) = 1 message, reserved atomically before the model runs; approval continuations are free; a stopped turn counts; a turn over 60,000 tokens ends with `TURN_TOO_LARGE` and counts once.
- **Per-person daily limit (D8):** owner setting, default 100, blank = none; the platform env cap is a ceiling above it. **Who can use it (D2):** owners always; the owner can switch managers or staff off (`ROLE_REQUIRED`); accountants never.
- **Meter (D6, D12):** messages, never money. Hidden under 80 %; from 80 % a warning line above the composer; at 100 % the composer is replaced by a line with the reset date. Owners see counts, managers a percentage, staff only the limit state. `QUOTA_EXCEEDED.details.scope` is `business` or `person`. Owners are emailed once at 80 % and once at 100 % per period.
- **Providers (D19):** new models arrive disabled; owners can switch providers off per business (AI-FR-30 in scope). **Retention (D11):** deleted conversations purged after 30 days, inactive ones after 180; tool-call audit rows kept without payload. The disclosure states this (version bumped, D18).
- **Launcher (D17):** nav, top bar and More sheet; never on POS, KDS, the hall board or public displays; no floating bubble. Narrows AI-FR-06.

## 6. Data and contracts

| Flow | Endpoint (under `/api/v1/business/:businessId`) | Contract types |
|---|---|---|
| Readiness | `GET /agent/status` | `AgentStatus {readiness, toolCount, providers[], defaultProviderSlug, locale{currency,timezone}, quota?{messagesUsed,messagesLimit,resetsAt}}` |
| Sessions | `POST/GET /agent/sessions?q&archived&cursor`; `GET/PATCH/DELETE /agent/sessions/:id?before&limit`; `POST /agent/sessions/:id/branch {messageId,title?}` | `AgentSession`, `SessionPage {session, messages, prevCursor?}` |
| Chat | `POST /agent/sessions/:id/chat {message?, regenerateFromMessageId?, providerSlug?}` (stream) | `UIMessage` parts incl. `data-consequence`, tool states `approval-requested|output-available|output-denied|output-error`; approval answer `{toolCallId, approved}` |
| Feedback | `POST /agent/messages/:id/feedback {rating, note?}` | `Feedback` |
| Usage | `GET /agent/usage?scope=me|business&from&to` | `UsageResponse {scope, from, to, totals, daily[], quota?}` |
| API keys | `GET /api-keys`; `GET /api-keys/grantable`; `POST /api-keys {name, scopes, permissions, expiresAt?}`; `POST /api-keys/:id/rotate`; `DELETE /api-keys/:id` | `ApiKey {id,name,keyPrefix,scopes,permissions,rateLimit,lastUsedAt,expiresAt,isActive,createdAt,userId?,user?}`, `Grantable {role, permissions[], scopes[]}`, `CreatedApiKey {apiKey, key}` |

- **Agent error codes** (contract enum): `NO_PROVIDER`, `NO_APPROVAL_SECRET`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED`, `NO_TOOLS`, `INVALID_CURSOR`, `NOTHING_TO_RESUME`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `SESSION_NOT_FOUND`, plus client `NETWORK`, `UNKNOWN`.
- **Domain constants:** `AGENT_ROLES`, `API_KEY_ROLES`, API-key scopes and permission keys/labels, max active keys (5), tool labels.
- **Validation:** key name 1–100, ≥ 1 scope, ≥ 1 permission, expiry in the future; session title 1–200; feedback note ≤ 500.
- **Client state:** `agent` store (client-core, runes) per business: readiness, sessions, `Map<sessionId, Chat>`, answered approvals by `toolCallId`, panel open/session, draft, disclosure acknowledgement key (scope user+business). No transcript persistence. Keys: `agent:status`, `agent:sessions`, `agent:session:<id>`, `agent:usage:<scope>:<range>`, `apikeys:list`, `apikeys:grantable`.
- **Realtime:** none; streaming over the chat response.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Feature disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Assistant home / panel | readiness skeleton | suggested prompts | blocked card by code | role state | card + Features link | composer disabled, history readable | composer disabled, "You're offline" |
| Thread | message skeleton | "Ask anything" | hydrate error + retry; SESSION_NOT_FOUND | role state | card | composer disabled | composer disabled; stream drop → re-read on reconnect |
| Assistant usage | skeleton | "No usage in this range" | inline, previous data kept | role state | state + link | n/a | banner |
| API keys | skeleton | "No keys yet" | error + retry | role state | n/a | create/rotate disabled; revoke allowed | create disabled |

| Code | Behaviour |
|---|---|
| `QUOTA_EXCEEDED` | AI-FR-15. |
| `RATE_LIMITED` / 429 | Countdown; re-enable after. |
| `NOTHING_TO_RESUME` | AI-FR-22. |
| `SESSION_NOT_FOUND` | AI-FR-13. |
| `FEATURE_GRACE_READONLY` | AI-FR-04; API keys: create/rotate disabled. |
| `PLAN_FEATURE_REQUIRED` | Assistant: upgrade card. API keys: AI-FR-32. |
| `API_KEY_ROLE_REQUIRED` / codeless 403 | AI-FR-31 / AI-FR-01. |
| `NO_PROVIDER`, `NO_APPROVAL_SECRET`, `NO_TOOLS` | AI-FR-03. |

## 8. Non-functional requirements

- **Streaming:** first token visible ≤ 300 ms after the server sends it; the thread never re-renders all messages per token (virtualised list beyond 200 messages).
- **Accessibility:** streaming output in an `aria-live="polite"` region announcing completion, not every token; approval card is a labelled group with "Don't do it" first-focused; all actions keyboard-reachable; the panel is a dialog with focus trap on mobile and a non-modal region on desktop.
- **Security:** keys shown once and never stored client-side; snippets contain the key only while revealed; MCP snippets use the public API base. Approvals cannot be forged from the client (server-signed).
- **PII:** transcripts may contain customer PII (server encrypts tool input/output at rest); the client never persists or caches them (AI-FR-29).
- **Audit:** approvals and destructive tool runs are audited server-side; the card shows "Approved by you at <time>" from the recorded part.
- **Timezone/currency:** quota reset and message times in business timezone; tool money output formatted with the business currency.

## 9. Edge cases

1. Two approvals in one turn: the continuation is sent once, after both are answered; answering one only locks that card.
2. User approves on the panel while the full page of the same session is open in another tab → second tab re-reads on focus and shows the answered state; it can't answer again.
3. Stream drops before the approval card arrives → re-read shows the pending approval; it's answerable once.
4. Business switch mid-stream → stream aborted, chats disposed, store reset; no leakage of the old business's thread.
5. Session branched from a message with a pending approval → branch copies history; the approval in the copy is not answerable (server decides; UI renders the server state).
6. Quota resets while the composer is disabled → status re-read at `resetsAt` re-enables it.
7. Role downgraded to VIEWER during a session → next call 403 → role state; panel launcher hidden after context refresh.
8. Key minted by a manager who is then removed → owner sees it inactive; manager no longer has access.
9. Plan downgraded from Enterprise → keys stop working at call time; page shows the upgrade panel and lists existing keys as revocable.
10. Grantable returns zero scopes for a manager with all permissions revoked → Create disabled with "You have no grantable permissions".

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Approval resume can run twice (`ASSISTANT-SESSIONID-MF-01`, AI-06) | Lock, send once, re-read on drop | No double money actions |
| Approval sends the whole tool part (`-MF-06`, AI-07) | `{toolCallId, approved}` only | Integrity |
| Codes scraped from text (`-MF-03`) | Own transport, code enum | Correct states |
| Permanent spinner on hydrate failure (`-MF-02`) | Error/SESSION_NOT_FOUND states | Recoverable |
| 30 s cache on sessions/status (`ASSISTANT-MF-03`, `-SESSIONID-MF-05`) | Uncached | Fresh quota, lists |
| Visible to ACCOUNTANT (`ASSISTANT-MF-01`) | Capability map | No dead ends |
| Draft lost on create failure (`ASSISTANT-MF-02`) | Kept | UX |
| Store defaults INR/UTC | Locale from status | Correct and still generic |
| Disclosure not recorded | Server consent record per user per business | Q37 |
| No AI-provider disclosure (`ASSISTANT-SA-01`) | Disclosure + acknowledgement | GAPS-59 |
| The assistant is reachable only from its own page and panel (`ASSISTANT-SA-03`) | Design-reference addition: a question typed on the dashboard or the reports header starts a new session as its first message, via the client-core store (AI-FR-42) | design-refs R11 |
| `destructive` offered to everyone; hardcoded catalogue (`SETTINGS-API-KEYS-MF-01`) | `grantable` only | Ceiling |
| No role/plan gate (`-MF-02`, `-MF-03`) | Owner/manager + Enterprise `api` | AI-01, AI-04 |
| Minter hidden; rotate offered on others' keys (`-MF-04`) | Minter column; rotate own only | AI-02 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Need | Status |
|---|---|---|
| BE-22 | Approval resume idempotent (AI-06); `create-order` tool (AI-20 — out of scope, explained only); provider opt-out (AI-11) | queued (AI batch) |
| AI-07 | Server accepts only `{toolCallId, approved}` for approvals | queued (AI batch) |
| BE-31 | `API_KEY_ROLE_REQUIRED` reachable | queued |
| BE-15 | Plan resolved from the business owner (`PLAN_FEATURE_REQUIRED`) | queued |
| BE-32 | Codes on role 403s (agent `RolesGuard`) | not queued; UI maps codeless 403 meanwhile |
| AI-13 | Quota on by default / business-level; `costMinor` | queued; UI shows tokens only |
| BE-new-AI-01 | Status exposes grace read-only explicitly (so the composer can disable before the first send) | not queued; fallback: first `FEATURE_GRACE_READONLY` disables |
| BE-new-AI-02 | `@BusinessRoles(API_KEY_ROLES)` on `GET /api-keys` | decided (Q36); not queued — AI-FR-31 |
| BE-new-AI-03 | AI disclosure consent record per user per business (read on status, write on acknowledge) | decided (Q37); not queued — AI-FR-28 (**release blocker**: send stays disabled without it) |
| BE-new-AI-04 | `inactiveReason` (`revoked` / `minter_removed` / `plan` / `business_status`) on `GET /api-keys` rows | decided (Q37); not queued — AI-FR-39 (generic "Inactive" until then) |
| BE-new-AI-05 | Permission/scope labels and mapping endpoint | decided (Q74); not queued — AI-FR-40 (domain fallback until then) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q36 → no read-only API-keys list; the page is hidden for STAFF and ACCOUNTANT (AI-FR-31).
- Resolved: Q37 → the disclosure acknowledgement is a server-side consent record per user per business (AI-FR-28).
- Resolved: Q37 → `GET /api-keys` returns `inactiveReason` (`revoked` / `minter_removed` / `plan` / `business_status`), mapped to copy (AI-FR-39).
- Also applied: Q74 (server labels endpoint for permissions and scopes, AI-FR-40).

## 12. Release criteria

- [ ] E2E: destructive approval with double click + second tab → one continuation POST; tool runs once (with BE-22).
- [ ] E2E: drop the connection after approving → thread re-reads; no resend.
- [ ] E2E: each agent error code renders its state (mocked server).
- [ ] E2E: floating panel and full page share one stream for the same session.
- [ ] E2E: ACCOUNTANT see no assistant; STAFF and ACCOUNTANT see no API-keys page and make no `api-keys` request.
- [ ] E2E: disclosure acknowledged on one device is not asked again on another (server consent record).
- [ ] E2E: manager key form lacks `destructive`; owner "select all" excludes it; Pro plan shows upgrade panel; owner revokes a manager's key.
- [ ] Contract test: chat and approval request bodies contain no transcript or tool parts.
- [ ] Storage test: no transcript text or raw key in any client storage after a session.
- [ ] a11y: axe clean; approval card and panel keyboard-only flows; live-region announcements verified with a screen reader.
