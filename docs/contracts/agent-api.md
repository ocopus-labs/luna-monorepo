# Agent API Contract

**Frozen for:** B1 – B4 of [`../AGENT-BUILD-BATCHES.md`](../AGENT-BUILD-BATCHES.md)
**Version:** 1.8 · **Date:** 2026-10-11

This is the single interface between the backend and frontend tracks. Both build against
this file, not against each other.

**Change rule.** Within a batch, additive only — a new optional field is fine. Renaming a
field, removing one, changing a type, or changing a status code is a batch-boundary change:
bump the version, note it under *Changelog*, and land it at the start of the next batch. If
you find yourself needing a breaking change mid-batch, that is the signal to stop and
re-freeze rather than to patch around it.

**Base path:** `/api/v1/business/:businessId/agent`

All endpoints require an authenticated session and pass the existing global guard stack
(`AuthGuard` → `RolesGuard` → `BusinessAccessGuard`). `ACCOUNTANT` is excluded from every
endpoint (there is no `VIEWER` role since 2026-10-07). From B2 they additionally require the `ai-assistant` business feature.

---

## 1. Shared types

```ts
/** ISO-8601 UTC, e.g. "2026-07-28T09:15:00.000Z". Render in the business timezone. */
type Timestamp = string;

/**
 * Opaque; pass back verbatim. Absent when there is no further page.
 *
 * Version-prefixed and base64url-encoded, carrying the ordering values rather
 * than a row id — so the query that uses it is a plain predicate inside the
 * tenant filter. Do not construct one; a value this server did not mint is a
 * `400 INVALID_CURSOR`, not a silent restart from page one.
 */
type Cursor = string;

type MessageRole = 'user' | 'assistant';

/**
 * A message part, mirroring the AI SDK v7 UIMessage part shapes so the stream
 * and the persisted history deserialise identically. Unknown `type` values must
 * be ignored rather than treated as an error — the backend may add part kinds.
 */
type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | ToolPart;

interface ToolPart {
  type: `tool-${string}` | 'dynamic-tool';
  toolName?: string;
  toolCallId: string;
  state:
    | 'input-streaming'
    | 'input-available'
    | 'approval-requested'
    | 'approval-responded'
    | 'output-available'
    | 'output-denied'
    | 'output-error';
  input?: unknown;
  output?: ToolResultEnvelope;   // B3+; before that, arbitrary JSON
  errorText?: string;
  approval?: ToolApproval;
}

interface ToolApproval {
  id: string;
  approved?: boolean;
  reason?: string;
  isAutomatic?: boolean;
  /**
   * Plain-language statement of what running this will do, e.g.
   * "Refund ₹450 to order #1043". Added in B3. The UI shows this above the
   * Approve/Reject buttons instead of the raw input JSON.
   */
  consequence?: string;
}
```

### Error shape

Every non-2xx response uses the same body, so one client-side handler covers all of them:

```ts
interface ApiError {
  code: string;              // stable, machine-readable — switch on this, never on `message`
  message: string | string[];// operator-facing, safe to display verbatim
  statusCode: number;
  error: string;             // the HTTP status name
}
```

> `message` is an **array** in practice: the global `AllExceptionsFilter` wraps
> every message, single or not, so validation output and one-line errors have the
> same shape. Clients must accept both. A coded error may also carry a small
> `details` object (v1.8: `QUOTA_EXCEEDED` sends `{ scope, resetsAt }`); uncoded
> errors never do.

| Code | Status | Meaning |
|------|--------|---------|
| `NO_PROVIDER` | 503 | No AI provider enabled platform-wide |
| `NO_APPROVAL_SECRET` | 503 | `AI_TOOL_APPROVAL_SECRET` unset — deployment fault |
| `FEATURE_DISABLED` | 403 | Business has not enabled `ai-assistant` (B2+) |
| `NO_TOOLS` | 403 | The caller's role grants no usable tools (B2+) |
| `FEATURE_GRACE_READONLY` | 403 | The plan no longer includes the assistant and the grace period is running: history readable, nothing can be sent. From v1.7 also a `ready:false` status code. (Grace for *other* features does not block the assistant's own writes; it only narrows the tools, reported as `status.writes`.) |
| `NOTHING_TO_RESUME` | 409 | Approval continuation for a turn with nothing pending: already answered (on this or another device), lost the claim to a concurrent continuation, superseded, or a branched copy (v1.7) |
| `APPROVAL_INCOMPLETE` | 400 | A continuation must answer every pending action in the turn, once each (v1.7) |
| `INVALID_MESSAGE_PARTS` | 400 | A user message may carry only `text` parts, at most 8,000 characters in total; `role: 'assistant'` is refused (v1.7) |
| `CONSENT_REQUIRED` | 403 | The caller has not acknowledged the current disclosure for this business (v1.7) |
| `CONSENT_VERSION_MISMATCH` | 409 | `POST /consent` named a version or provider list that is no longer current (v1.7) |
| `FEATURE_NOT_IN_PLAN` | 403 | The business's plan is below the `ai-assistant` tier (from the feature guard). `PLAN_FEATURE_REQUIRED` means the same where a feature is being switched on; treat both alike |
| `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` | 403 | From the business access guard, on any route |
| `ROLE_REQUIRED` | 403 | The caller's role is not in `AGENT_ROLES` (from the roles guard) |
| `INVALID_CURSOR` | 400 | A `cursor` / `before` value this server did not mint |
| `QUOTA_EXCEEDED` | 429 | Allowance spent (v1.8). `details.scope` is `'business'` (this period's business allowance) or `'person'` (the caller's daily limit); `details.resetsAt` is when sending works again |
| `TURN_TOO_LARGE` | 422 | A turn reached the 60,000-token ceiling and was ended (v1.8). Arrives **mid-stream** as an `error` part with this code, plus a persisted `data-turn-error` part; the partial answer stays and the turn counts once |
| `SETTINGS_CONFLICT` | 409 | `PUT /settings` sent a stale `expectedVersion` (v1.8) |
| `RATE_LIMITED` | 429 | Too many requests; honour `Retry-After` |
| `SESSION_NOT_FOUND` | 404 | Unknown session, or one belonging to another user |
| `MESSAGE_NOT_FOUND` | 404 | Unknown message, or one in a session belonging to another user (B4) |
| `NOTHING_TO_REGENERATE` | 409 | `regenerateFromMessageId` names a message with no user turn before it (B4) |

---

## 2. Readiness — `GET /status`

Cheap and cacheable. The UI calls this before rendering the composer.

```ts
type AgentStatus =
  | { ready: true;
      toolCount: number;
      providers: { slug: string; label: string }[];
      defaultProviderSlug: string;
      locale: { currency: string; timezone: string };                  // B3+
      quota: AgentQuota;                                               // v1.8
      writes: 'allowed' | 'grace_readonly';                            // v1.7
      planTier: 'FREE' | 'PRO' | 'ENTERPRISE';                         // v1.7
      canManage: boolean;                                              // v1.7
      consent: AgentConsent;                                           // v1.7
    }
  | { ready: false; code: string; message: string; canManage: boolean };

/** v1.7 (BE-AI-03, D18). One acknowledgement per user per business. */
interface AgentConsent {
  /** True until this user acknowledges `version` for exactly `providers`. */
  required: boolean;
  /** `ASSISTANT_DISCLOSURE_VERSION` from `@ocopus/domain`. */
  version: string;
  /** Slugs the disclosure names right now (= `providers[].slug`), sorted. */
  providers: string[];
  /** When the current version was acknowledged; null while `required`. */
  acknowledgedAt: Timestamp | null;
}
```

**v1.7 fields.**

- `writes` is `grace_readonly` while the business is in feature grace (billing overdue
  or just downgraded): the tool surface keeps reads only, so the composer stays usable for
  questions and the UI says changes are paused *before* the first refused write.
- `planTier` is the business's entitled tier, and `canManage` is true for the roles that
  carry the bill (`AGENT_MANAGE_ROLES`: super admin, franchise owner, owner): the ones
  shown "Turn on in Features", "See plans" and "Update billing".
- `consent.required` is `true` for a first-time user, and again whenever
  `ASSISTANT_DISCLOSURE_VERSION` changes or the provider list differs from the one the
  user acknowledged. While it is true, `/chat` refuses with `403 CONSENT_REQUIRED`.

### `POST /consent` (v1.7)

Request: `{ version: string; providers: string[] }`, exactly what `status.consent`
said. Response `200`: `AgentConsent` with `required: false`.

`409 CONSENT_VERSION_MISMATCH` when either no longer matches the server's current
disclosure (the provider list changed between reading status and acknowledging): re-read
`/status` and show the new text. Idempotent: acknowledging the same version twice keeps
one row and updates `acknowledgedAt`. `503 NO_PROVIDER` when no provider is enabled
(there is nothing to disclose yet).

### Allowance — `quota` (v1.8, BE-AI-05/06)

```ts
interface AgentQuota {
  /** The business allowance for the current period. */
  business: {
    state: 'ok' | 'warning' | 'exhausted';   // warning from `warnAt` of the total
    trial: boolean;                          // the period is a trial (ends with it)
    periodStart: Timestamp;
    periodEnd: Timestamp;                    // = when it resets
    warnAt: number;                          // 0.8
    percent?: number | null;                 // owners and managers; null = unlimited
    used?: number;                           // owners only
    limit?: number | null;                   // owners only; null = unlimited
    bonus?: number;                          // owners only: pack/comp messages this period
  };
  /** The caller's own daily limit, when one applies (owner setting or platform ceiling). */
  person?: { used: number; limit: number; resetsAt: Timestamp };
}
```

- One **message** is one user turn: a send, a regeneration or an edit-and-resend. An approval
  continuation is free; a stopped turn still counts. The message is reserved atomically before
  the model runs, so concurrent sends cannot overshoot; a turn refused before the first provider
  call (a regeneration target that vanished) is given back.
- The period is the **business-local calendar month** (IST when the business has no zone of its
  own); a trial is one period for the whole trial. The allowance comes from the plan
  (`aiMessagesPerPeriod`, `aiTrialMessages`; Pro 1,000, Enterprise 5,000, Pro trial 150 as
  planning defaults).
- What each role sees is trimmed **by the server** (D6): owners (`canManage`) get `used`,
  `limit`, `bonus` and `percent`; managers `percent` only; staff only `state` and the dates.
  Never money (D12).
- `person` resets at the next business-local midnight. The owner sets it (default 100, `null`
  for none); the platform's `AGENT_DAILY_MESSAGE_LIMIT` is a ceiling above it.
- Owners are emailed once per period at 80 % and at 100 %.

`locale` is how the business writes numbers and dates, and it is here rather than on the
page's business context because the floating panel mounts outside any route that loads one.
Every amount a tool returns is formatted with it.

> **Changed from the current `/ai/status`:** `apiKeyName` and `toolsTrimmed` are gone. From
> B2 the assistant no longer runs through an operator API key, so there is no key to name.

`ready: false` carries the same `code` values as the error table, so one client-side mapping
covers both. B2 added `NO_TOOLS` for a role with no usable tools; `NO_API_KEY`, which B1
could return, no longer exists.

---

### `GET /settings`, `PUT /settings` (v1.8, owners)

`AGENT_MANAGE_ROLES` only (super admin, franchise owner, owner). Features › Assistant.

```ts
interface AgentSettings {
  dailyLimitPerPerson: number | null;        // 1..10,000; null = no extra limit
  roles: ('manager' | 'staff')[];            // who besides owners may use it
  disabledProviders: string[];               // D19 opt-outs (slugs)
  version: number;                           // send back as expectedVersion
  providers: { slug: string; label: string; enabled: boolean }[];  // platform-usable ones
  allowance: { limit: number | null; trial: boolean; planName: string;
               periodStart: Timestamp; periodEnd: Timestamp };
  consent: { acknowledged: number; people: number };  // counts only, never who
}
```

`PUT` body: any of `dailyLimitPerPerson`, `roles`, `disabledProviders`, plus `expectedVersion`
(stale → `409 SETTINGS_CONFLICT`). A slug the provider registry does not know is a `400`. An
opt-out for a provider the platform has paused (not in `providers` right now) is kept when a
save omits it. Audited. Responds with `AgentSettings`.

A manager or staff member whose role the owner switched off gets `403 ROLE_REQUIRED` on every
agent route, including `/status`. Opting out of a provider removes it from `/status`
`providers`, from the model fallback and from the disclosure, so consent is asked again for the
new list (D18).

---

## 3. Sessions

### `POST /sessions`

Request: `{ title?: string }` — omit to let the server auto-title from the first exchange.

Response `201`: `AgentSession`.

```ts
interface AgentSession {
  id: string;
  title: string | null;          // null until auto-titled
  pinned: boolean;
  archived: boolean;
  messageCount: number;
  lastMessageAt: Timestamp;
  createdAt: Timestamp;
  providerSlug: string | null;
  modelId: string | null;
}
```

### `GET /sessions`

Query: `cursor?`, `limit?` (default 30, max 100), `q?` (matches title and message text),
`archived?` (`true` | `false`, default `false`).

Response `200`:

```ts
interface SessionListResponse {
  sessions: AgentSession[];       // newest lastMessageAt first; pinned first within that
  nextCursor?: Cursor;
}
```

### `GET /sessions/:id`

Query: `before?` (cursor), `limit?` (default 50).

Response `200`:

```ts
interface SessionDetailResponse {
  session: AgentSession;
  messages: AgentMessage[];       // oldest first
  prevCursor?: Cursor;            // for loading older messages
}

interface AgentMessage {
  id: string;
  role: MessageRole;
  parts: MessagePart[];
  createdAt: Timestamp;
  feedback?: 'up' | 'down';       // B4+
  usage?: {                       // B4+; assistant messages only
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    modelId: string;
  };
}
```

### `PATCH /sessions/:id`

Request: `{ title?: string; pinned?: boolean; archived?: boolean }` — all optional, at least
one required.

Response `200`: `AgentSession`.

### `DELETE /sessions/:id`

Response `204`. Soft delete; the session stops appearing in every listing.

### `POST /sessions/:id/branch` (B4)

Fork a thread at a message, so an operator can explore a different line of questioning
without losing the one they have.

Request: `{ messageId: string; title?: string }` — `messageId` must be in this session and
is **included** in the fork. Omit `title` to inherit the source thread's.

Response `201`: `AgentSession` — the new thread, carrying a copy of every message up to and
including `messageId`.

The copy is of the transcript only. `AgentToolCall` audit rows stay with the original: they
record what the assistant actually did to the business, and a fork is a conversation that
has not done anything yet. Copying them would double-count every write in the audit trail.

`404 MESSAGE_NOT_FOUND` when the message is not in this session.

> **`messageCount` counts turns ever recorded, not turns currently visible.** It doubles as
> the server's `seq` allocator, so it only ever increases — a regenerated turn leaves its
> superseded predecessor behind in the count. Treat it as an activity signal for ordering
> and emptiness, not as `messages.length`.

---

## 4. Chat — `POST /sessions/:id/chat`

**The important change.** The request carries only the new user message. The server loads
history from its own store.

```ts
interface ChatRequest {
  message?: {
    id?: string;                  // ignored; the server mints its own
    role: 'user';                 // v1.7: 'assistant' is refused (400 INVALID_MESSAGE_PARTS)
    parts: { type: 'text'; text: string }[];  // v1.7: text only, at most 8,000 chars in total
  };
  /** B4. Re-run the thread from this message. */
  regenerateFromMessageId?: string;
  /** v1.7 (BE-AI-02). Answers to the trailing turn's pending approvals. */
  approvals?: { toolCallId: string; approved: boolean }[];
  providerSlug?: string;          // overrides the session's model for this turn
}
```

Allowed combinations: `message` (a new question), `regenerateFromMessageId` (do that
again), both together (edit-and-resend, below), or `approvals` alone (an approval
continuation). Anything else (neither, or `approvals` with either of the others) is a
`400`.

### Regeneration (B4)

`regenerateFromMessageId` names the message to re-run **from**, and the server decides what
that means by its role:

| Named message | Effect |
|---------------|--------|
| assistant | That turn and everything after it is superseded; the run restarts from the user turn before it |
| user | Everything strictly after it is superseded; that question is asked again |

An **edit-and-resend** is a regeneration plus a replacement question, so it is the same call
with both fields — the client sends `regenerateFromMessageId` pointing at the user turn
being edited *and* a `message` carrying the new text. The named turn is superseded along with
everything after it, and the new message is appended in its place.

Superseded messages are **not deleted**. They are flagged and stop appearing in
`GET /sessions/:id`, in the model's context, and in search — but the row stays, so the
`AgentToolCall` audit trail hanging off it survives. An operator retrying an answer must not
be able to erase the record of what the assistant already did to the business; that is the
same reasoning that makes `DELETE /sessions/:id` a soft delete.

`404 MESSAGE_NOT_FOUND` when the message is not in this session.
`409 NOTHING_TO_REGENERATE` when nothing would be left to send — regenerating the first
message of a thread, when that message is an assistant turn with no question before it.

### Approval continuations (v1.7, BE-AI-01/02)

An approval continuation carries **only the answers**: `{ approvals: [{ toolCallId,
approved }] }`. Until v1.6 the client re-sent the paused assistant message with the
answer folded into its tool part, and the server copied that part back, so a client
could replace `approval-requested` with a fabricated `output-available` and forge both
the result the model narrated and the audit row (AI-07). From v1.7 the server builds the
`approval-responded` part itself, from its own stored copy (including the signed
approval request), and reads nothing else from the client about the turn.

The server then guarantees **each approved call runs at most once** (AI-06):

1. The trailing stored turn must be an assistant turn with pending approvals
   (otherwise `409 NOTHING_TO_RESUME`), and `approvals` must answer every one of them,
   once each (otherwise `400 APPROVAL_INCOMPLETE`; an unknown `toolCallId` is a stale
   client and is also `409 NOTHING_TO_RESUME`).
2. Inside one transaction each `agent_tool_calls` row is claimed with a conditional
   update `approval-requested` to `approval-responded`, and the answered turn is written
   back **before** the model runs. A second continuation (a double click, a retry, a
   second tab, another device) loses the claim and gets `409 NOTHING_TO_RESUME`; it never
   reaches the model, so the tool cannot run twice.
3. A turn copied by `branch` has no claimable rows, so its approvals are not answerable
   (`409 NOTHING_TO_RESUME`); render them as "Not answered in this copy".

The answered turn also gains one `data-approval` part per answer, written to the stream
and persisted, so a reopened thread can say when it was answered:

```ts
{ type: 'data-approval'; id: string;   // the toolCallId
  data: { toolCallId: string; approved: boolean; answeredAt: Timestamp } }
```

After a dropped stream, **re-read the session** (`GET /sessions/:id`) rather than
re-sending: the claim already happened, and a resend is a `409`.

The SDK's HMAC signs the approval request, not the transcript; the server-built part
keeps the input it recorded, so a client can no longer swap a ₹450 refund for ₹45,000.

**Mid-stream errors.** Once the stream has started, a failure arrives as an `error` part
whose `errorText` is JSON: `{"code":"PROVIDER_ERROR","message":"…"}` (v1.7). A tool that fails keeps its own sentence in the tool part's `errorText` (not JSON). Parse the stream error part,
and fall back to `UNKNOWN` when it is not JSON. The partial turn is saved.

> Previously the client sent the entire `messages` array and the server replayed it into the
> model. That let a client forge prior assistant turns and fabricated tool results to steer
> the model toward a tool call it never legitimately reached. Do not reintroduce a
> client-supplied transcript.

**Response:** `200` with `Content-Type: text/event-stream`, an AI SDK v7 UI message stream
(`data: <chunk JSON>` frames ending in `data: [DONE]`). v1.7: the web reads it with its own
transport in `packages/client-core/src/agent` (so it can send `{ approvals }` and switch on
codes before and during the stream); any reader of the SDK's UI message chunk format works.

Errors before the stream opens use the standard `ApiError` body. Once the stream has
started, failures arrive as an `error` part inside the stream — the status code is already
sent and cannot change.

**Approvals.** When a tool needs approval the stream emits a tool part in
`approval-requested`. The client records the answer locally (for example with
`Chat.addToolApprovalResponse`), but its transport sends only `{ approvals }` (above), and
the run resumes. From B0 the gate is default-deny: **every tool that changes data pauses**,
not just deletes and refunds. Expect approvals on routine writes.

---

## 5. Feedback and usage (B4)

### `POST /messages/:id/feedback`

Request: `{ rating: 'up' | 'down'; note?: string }`. Response `204`. Idempotent — re-sending
replaces the previous rating. Ratings are per operator: `AgentMessage.feedback` in
`GET /sessions/:id` reflects the caller's own rating and nobody else's.

Only assistant messages can be rated — a `400` otherwise. `404 MESSAGE_NOT_FOUND` when the
message is not in a session this operator owns.

### `GET /usage`

Query: `from?`, `to?` (ISO dates, default last 30 days), `scope?` (`'me'` | `'business'`,
default `'me'`).

`scope=business` aggregates every operator in the business and is restricted to
`SUPER_ADMIN`, `FRANCHISE_OWNER` and `BUSINESS_OWNER` — the roles that carry the bill. Any
other role asking for it gets `403`. It reports totals only; it never names who spent what,
because the panel exists to answer "what is the assistant costing us", not to let an owner
read a manager's activity log.

```ts
interface UsageResponse {
  scope: 'me' | 'business';       // echoed, so a client cannot mislabel the chart
  from: string;                   // the range actually applied, after defaults
  to: string;
  totals: {
    messages: number; tokens: number; costMinor: number; currency: string;
    activePeople?: number;        // v1.8, scope=business only: a count, never who
  };
  daily: { date: string; messages: number; tokens: number; costMinor: number }[];
  quota: AgentQuota;              // v1.8: same shape and trimming as /status
}
```

`date` is a business-local calendar day (`YYYY-MM-DD`), matching how the quota resets. Days
with no activity are **omitted**, not zero-filled — a client drawing a chart should fill its
own axis rather than have the server guess the granularity it wants.

`quota` is the same block as on `/status` (v1.8), trimmed to the caller's role whatever the
`scope`. With `scope=business`, `totals.activePeople` counts the people who sent a message in
the range (a count, never who). Days are business-local, IST when the business has none.

`costMinor` is in the currency's minor unit (paise for INR) as an integer — never a float.

> **`costMinor` is `0` today, everywhere.** Per-model prices are not persisted: `AiModel`
> records `isFree` and nothing else, and the catalog sync reads OpenRouter's `pricing` field
> without storing it. Converting a USD list price into the business's own currency would
> also need an FX rate this platform deliberately does not carry — money is bucketed per
> currency here, never converted. So the field is wired end to end and reports the stored
> value rather than an invented one. **A UI must not present it as a cost until prices are
> persisted**; show tokens, which are real. Populating it is: persist prices on `AiModel`,
> price each turn in `AgentUsageService.record`, and decide the currency question.

---

## 6. Tool result envelope (B3)

Tools return a discriminated shape so the UI can render without inspecting tool names.
Anything not migrated arrives without a `kind` and falls through to the generic JSON
renderer; a tool whose payload genuinely has no better shape says so with `kind: 'raw'`.

```ts
type ToolResultEnvelope =
  | { kind: 'table';
      title?: string;
      columns: { key: string; label: string; format?: ValueFormat }[];
      rows: Record<string, unknown>[];
      meta?: Record<string, unknown>;   // totals, pagination, the filters used
    }
  | { kind: 'record'; title?: string; fields: { label: string; value: unknown; format?: ValueFormat }[]; data?: unknown }
  | { kind: 'series';
      title?: string;
      unit: 'money' | 'count';
      points: { t: string; v: number }[];   // `t` is an ISO date OR a bucket label ('14:00')
      meta?: Record<string, unknown>;
    }
  | { kind: 'text'; title?: string; text: string }
  | { kind: 'raw'; title?: string; data: unknown };

type ValueFormat =
  'money' | 'date' | 'datetime' | 'number' | 'percent' | 'status' | 'boolean' | 'text';
```

**`rows` and `data` carry the whole payload; `columns` and `fields` are a display hint
over it.** A `column.key` may be a dotted path (`pricing.total`) because some of the money
lives in JSON columns. Trimming rows to the displayed columns would have hidden the rest
of each record from the *model* as well, so any follow-up question would cost a second
tool call.

Detection is structural, not just `kind`: a payload is only an envelope if it also has the
companion field (`table` needs `columns` **and** `rows`). Business records legitimately
contain a field called `kind`, and rendering one of those as an empty table would be worse
than showing the JSON.

### Money

**Amounts are in major units, not minor.** A `money` value of `450` means ₹450, and a
Prisma `Decimal` arrives as the *string* `"450.00"` — so a renderer must parse before
formatting, and must not divide by 100. This corrects the v1 sketch, which specified
integer minor units; no service in the codebase returns money that way, so a client
following v1 would have shown every amount at 1% of its real value.

Currency and timezone come from `/status` → `locale`, not from the page's business
context: the floating panel mounts outside any route that loads one.

### Charts

Every `series` ships its table alternative — that is what makes the accessible alternative
free rather than extra work.

A ranked or partial result is a `table`, not a `series`, even when its x axis looks like
time. `get-peak-hours` returns the top six hours by volume: the points are neither
contiguous nor in time order, and drawing them as a line would assert a trend across hours
that were never measured next to each other.

### Consequence (approval gate)

A pending destructive call is accompanied by a **separate part**, not a field on
`ToolApproval`:

```ts
{ type: 'data-consequence';
  id: string;                      // the toolCallId
  data: { toolCallId: string; toolName: string; text: string; severity: 'high' | 'medium' } }
```

It is a part rather than a field because the AI SDK's approval-request chunk has no
free-text slot (`reason?: never` on the `user-approval` branch). The client indexes these
by `toolCallId` and shows `text` above Approve/Reject. It is persisted with the message,
so reopening a thread still explains what was approved.

`text` never quotes personal data back — a phone number in a transcript would be plaintext
PII in a table that, unlike `Customer`, is not encrypted at rest.

### Turn too large (v1.8)

A turn that spends 60,000 tokens across its steps stops before the next step. The stream then
carries a `data-turn-error` part `{ code: 'TURN_TOO_LARGE', message }` (persisted with the
assistant message, so a reopened thread shows it) followed by an `error` part whose
`errorText` is the same JSON. The partial answer stays; the turn counted once.

### Retention (v1.8, BE-AI-16)

A deleted conversation is purged 30 days after deletion; one with no new message for 180 days
is purged too (`ASSISTANT_RETENTION` in `@ocopus/domain`). Its tool-call audit rows stay with
their payload cleared, and `AuditLog` is untouched. The disclosure says so, and its version was
bumped, so everyone is asked once more.

### Encryption at rest (v1.7)

Tool-part `input`, `output` **and `errorText`** (BE-AI-11, AI-24) are encrypted in
`agent_messages.parts`, and `agent_tool_calls.error_text` is encrypted too. Text parts stay
readable because message search matches on them. A field that cannot be decrypted reads
`{ error: 'This result could not be decrypted.' }` (input/output) or that same sentence
(`errorText`); show "This result can't be shown".

---

## 7. Mocking

v1.7: the API has a scripted **fake AI provider** (`AI_PROVIDER_FAKE=1`, development and
tests only). Boot fails when it is requested under `NODE_ENV=production`, and when a real
provider is configured under `NODE_ENV=test`. It streams deterministic answers, tool
calls, approvals and errors, so the web runs against the real API with no provider
traffic. The script is in `apps/api/src/modules/ai/testing/fake-provider.ts`.

Integration checkpoint at the end of each batch: set `PUBLIC_AGENT_MOCK=0`, run the flow
against the real backend, then run the `api-contract-checker` agent.

---

## Changelog

| Version | Date | Change |
|---------|------|--------|
| 1 | 2026-07-28 | Initial freeze for B1–B4. |
| 1.1 | 2026-07-28 | **§4** — `ChatRequest.message` gains `role` (and optional `id`). v1 described only the user turn and left approval continuations unspecified, which would have been discovered at integration; documented the server-side merge rules at the same time. Additive: no existing field changed. |
| 1.2 | 2026-07-28 | **Error table / §2** — new code `NO_TOOLS` (403) for a role whose permissions reach no tool; `NO_API_KEY` removed, since B2 deleted the operator-key path it reported on. Removing a code is not a breaking change to any field, and nothing can emit it any more. |
| 1.4 | 2026-07-28 | **§1 / error table** — `Cursor` is now a keyset token, not a row id, and an unrecognised one is `400 INVALID_CURSOR`. Opaque either way, so a client that passes it back verbatim is unaffected; a client that had been synthesising cursors from `AgentSession.id` breaks, which is the intent. `nextCursor` / `prevCursor` are unchanged in shape and are now actually consumed by the UI. |
| 1.5 | 2026-07-28 | **§2 / §6 — B3 freeze.** `/status` gains `locale: { currency, timezone }` (additive). The envelope is corrected against what the backend actually emits: `total` → `meta`, `label` → `title`, `align` dropped, `title`/`data` added, `ValueFormat` gains `boolean` and `text`, and `column.key` may be a dotted path. **Breaking correction:** money is in **major** units, not integer minor units as v1 specified — no service returns minor units, so a v1 client would have shown every amount at 1% of its value. Consequences arrive as a `data-consequence` part rather than `ToolApproval.consequence`, which was removed: the SDK's approval chunk has no free-text field. |
| 1.6 | 2026-07-28 | **§3 / §4 / §5 — B4 freeze.** `POST /sessions/:id/branch` forks a thread at a message. `ChatRequest.regenerateFromMessageId` returns, now implemented: `message` becomes optional and exactly one of the two is required, with both together meaning edit-and-resend. Regeneration **supersedes** rather than deletes, so the `AgentToolCall` audit trail survives a retry; `messageCount` is documented as monotonic for the same reason. `GET /usage` gains `scope` (owner-only `business`), echoes the range it applied, and omits empty days. New codes `MESSAGE_NOT_FOUND` (404) and `NOTHING_TO_REGENERATE` (409). `costMinor` is documented as structurally `0` until per-model prices are persisted — the field was specified in v1 and no code path has ever written a non-zero value into it. |
| 1.7 | 2026-10-11 | **Assistant phase A (safe thread).** **Breaking:** an approval continuation is `{ approvals: [{ toolCallId, approved }] }`; `message.role: 'assistant'` is refused, and a user message carries `text` parts only (at most 8,000 chars): `400 INVALID_MESSAGE_PARTS`. Each approved call is claimed once in a transaction before the model runs; a second continuation is `409 NOTHING_TO_RESUME`, an incomplete one `400 APPROVAL_INCOMPLETE`. New `data-approval` part. `/status` gains `writes`, `planTier`, `canManage` and `consent`; new `POST /consent`; `/chat` refuses with `403 CONSENT_REQUIRED` until acknowledged. Mid-stream `errorText` is JSON with a `code`. Tool `errorText` is encrypted at rest. `create-order` / `add-order-items` are no longer in the tool set (AI-20). §4: both `message` and `regenerateFromMessageId` together is edit-and-resend. The fake provider replaces `PUBLIC_AGENT_MOCK`. |
| 1.8 | 2026-10-11 | **Assistant phase B (allowance).** **Breaking:** `quota` on `/status` and `/usage` is always present and is the `AgentQuota` shape (business allowance trimmed by role, optional person limit); `messagesUsed`/`messagesLimit`/`resetsAt` are gone. `QUOTA_EXCEEDED` carries `details.scope` and `details.resetsAt`. New code `TURN_TOO_LARGE` (mid-stream, plus a `data-turn-error` part). New `GET`/`PUT /settings` (owners). A switched-off role gets `ROLE_REQUIRED` everywhere. `/usage?scope=business` adds `totals.activePeople`. Providers are per business after opt-outs. Retention (30/180 days) and a new disclosure version. |
| 1.3 | 2026-07-28 | **Error shape / table / §4** — documents what was already true rather than changing behaviour. `message` is `string \| string[]`; `details` never existed and is removed. Two codes the backend already emitted are now listed: `FEATURE_GRACE_READONLY` (403) and `NOTHING_TO_RESUME`, which moved from 503 to **409** — the server is healthy, the client is replaying a stale turn, and a 503 invites a retry that cannot succeed. `ChatRequest.regenerateFromMessageId` is **removed** until B4 implements it; it was accepted by the DTO and silently discarded. |

### Implementation notes (B1)

- Errors carry `code` alongside the existing `{ statusCode, message, error }` body. The
  global `AllExceptionsFilter` passes it through when a thrower supplies one; responses that
  don't set one are unchanged.
- `GET /status` currently opens and closes an MCP session to count tools, so it is neither
  cheap nor cacheable yet. B2/BE-2.4 fixes that; the response shape is already final.
- `quota` is absent from `/status` until B2.

### Implementation notes (B2)

- `/status` no longer opens an MCP session. It is one indexed `BusinessUser` read plus a
  per-role in-process cache of tool names.
- `quota` appears only when `AGENT_DAILY_MESSAGE_LIMIT` is set. Unset means no cap and the
  field is omitted, which is distinct from `messagesLimit: null` ("unlimited on this plan").
- Every endpoint is now behind `@RequireBusinessFeature('ai-assistant')`, so a business with
  the feature off gets `403 FEATURE_DISABLED` on `/status` as well as on `/chat`. The
  frontend additionally redirects `/assistant` to the dashboard from the `[slug]` layout, so
  the 403 is a backstop rather than the normal path.
- A client disconnect (stop button, tab closed) aborts the run. The partial turn is still
  persisted and still counts against quota.
- MCP rate limiting answers `429` with `Retry-After`, not `400`.
