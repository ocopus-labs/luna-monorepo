# AI Assistant → Agent: Audit & Redesign Plan

**Status:** proposed · **Date:** 2026-07-27 · **Owner:** Rohit
**Execution doc:** [`AGENT-BUILD-BATCHES.md`](./AGENT-BUILD-BATCHES.md) — six batches with
parallel backend/frontend tracks, contract freezes and exit criteria. **Start there to build.**

**Companion docs:**
- [`AGENT-UI-UX-AUDIT.md`](./AGENT-UI-UX-AUDIT.md) — accessibility, touch, responsive and contrast findings.
- [`AGENT-BACKEND-AUDIT.md`](./AGENT-BACKEND-AUDIT.md) — security, correctness and scale findings.
  **Read §0 first: the destructive-approval gate covers 17 of 68 mutating tools.**

The assistant ("JAY") works end-to-end today but feels like a demo, not a product. This
document audits what exists, names the specific reasons it falls short of ChatGPT /
Claude / Gemini / Perplexity, and lays out a phased plan for a dedicated `agent` backend
module and a purpose-built frontend surface.

---

## 1. What exists today

### Backend — `apps/api/src/modules/ai/` (~1,100 LOC)

| File | Role |
|------|------|
| `chat.controller.ts` | `POST /business/:id/ai/chat` (streams), `GET /business/:id/ai/status` |
| `chat.service.ts` | `streamText` + MCP tools + destructive approval gate, pipes UI message stream |
| `mcp-tools.service.ts` | Opens an MCP client over HTTP loopback to our own `/api/v1/mcp` |
| `ai-provider.service.ts` | Cloudflare AI Gateway BYOK, provider health, fallback order |
| `model-catalog.service.ts` | Resolves the enabled/default model per provider |
| `tool-router.{ts,core.ts}` | Two-tier tool exposure: 48 direct + `search_tools` / `invoke_tool` |
| `tool-selection.ts` | Ranks which tools go direct |
| `system-prompt.ts` | Context-aware prompt + `isDestructiveTool` |
| `ai-admin.controller.ts` | Platform-admin provider/model management |

### Backend — `apps/api/src/modules/mcp/` (~8,500 LOC)

~40 tool files covering orders, menu, inventory, customers, loyalty, franchise,
reservations, staff schedule, analytics, accounting, tax, cash drawer, delivery, and
more. Plus `api-key.service.ts`, `destructive-tools.ts`, and three MCP resources.

### Frontend (~600 LOC)

- `src/routes/(protected)/[business]/[slug]/assistant/+page.svelte` — 52-line shell
- `src/lib/components/assistant/jay-chat.svelte` — the whole chat UI
- `src/lib/components/assistant/jay-panel.svelte` — floating panel, mounted in the business layout
- `src/lib/components/assistant/jay-tool-part.svelte` — tool call rendering
- `src/lib/stores/assistant.svelte.ts` — module-scoped `Chat` + readiness
- `src/lib/components/ai-elements/` — 14 installed primitives (conversation, prompt-input, response, reasoning, confirmation, model-selector, sources, task, chain-of-thought, inline-citation, context, image, shimmer, suggestion)

**Verdict: the hard part is done.** Tool surface, provider abstraction, destructive
approval with HMAC-signed requests, and two-tier tool routing are genuinely good work.
What's missing is everything that makes it feel like a product.

---

## 2. Audit findings

### 🔴 Blocking — these are why it "isn't what you expected"

**A1. Zero persistence. There are no sessions and no history.**
Prisma has `AiProvider` and `AiModel` and nothing else. Conversation state lives only in
the browser, inside a module-scoped `Chat` object (`assistant.svelte.ts:27`). Refresh the
page and the thread is gone. No history list, no resume, no cross-device, no deep link to
a conversation. "New chat" (`assistant.svelte.ts:110`) is `this.chat.messages = []` —
irreversible destruction with no undo and nothing saved.

*This alone accounts for most of the gap against every product you named.*

**A2. The client owns the conversation, and the server replays it verbatim.**
`ChatDto.messages` is fully client-supplied and passed straight into
`convertToModelMessages` (`chat.service.ts:98`). A client can forge prior assistant turns
and fabricated tool results to steer the model — including into destructive tool calls
that then only need one approval click. Server-side history is both the UX fix and the
security fix.

**A3. The API-key wall blocks every new user.**
`McpToolsService.connect` requires an API key the operator created by hand in
Settings → API Keys (`mcp-tools.service.ts:44`). No key → `NO_API_KEY` → the chat renders
an alert instead of a composer. Every first-time user hits a dead end before sending a
single message. The key adds no security here: the same server already knows the user's
session, business, and role.

**A4. Tool results are a raw JSON dump.**
`jay-tool-part.svelte:138-158` renders `<pre>{JSON.stringify(value, null, 2)}</pre>` for
both input and output. Ask "show me open orders" and you get a wall of JSON. Every
comparable product renders structured results as tables, cards, and charts.

**A5. MCP loopback on every single message.**
Each message opens a fresh HTTP MCP client to `127.0.0.1:3000/api/v1/mcp`, discovers all
tools, and closes (`mcp-tools.service.ts:50-60`). That's a round trip plus full tool
discovery per message — and `GET /ai/status` does the same thing *just to count tools*,
on every page and panel open. It also breaks on multi-instance deploys unless
`MCP_INTERNAL_URL` is set correctly, and the MCP endpoint has to trust a self-issued
bearer token to talk to itself.

### 🟠 Product gaps

**B1. Empty state is four hardcoded strings.** One icon, one line, four suggestions
(`jay-chat.svelte:36-41`) that are the same for a franchise owner and a cashier. No
greeting, no capability categories, no time-of-day or role awareness.

**B2. No message actions.** No copy, regenerate, edit-and-resend, branch, or feedback on
any message. Only a global retry that appears after an error.

**B3. No model picker.** The backend accepts `providerSlug` (`chat.dto.ts`), and
`ai-elements/model-selector` is installed — neither is wired to anything.

**B4. Page shell is a title bar and one bordered box.** No history sidebar, no keyboard
shortcuts, no share/export, no session title.

**B5. The `/assistant` route is not in the sidebar nav.** It's reachable only by typing
the URL; discovery depends entirely on the floating panel.

**B6. No streaming affordances beyond text.** No "thinking" / "searching orders…" status
line, no tool progress narration, no elapsed time or token count, no smooth word-level
text reveal.

**B7. No attachments, images, or voice.** `PromptInput` supports attachments; nothing is
wired. No path for "read this supplier invoice" or "what's in this photo of the menu".

**B8. No citations.** The assistant states figures with no visible link back to the tool
result that produced them, which is exactly the trust affordance Perplexity built its
product on.

### 🟡 Platform / commercial gaps

**C1. No feature gating.** `ChatController` has `@BusinessRoles` but no
`@RequireBusinessFeature('ai-assistant')`. The assistant can't be sold as a module, which
is the whole point of the à-la-carte pricing wedge.

**C2. No usage tracking, no quota, no cost attribution.** Nothing records tokens or cost
per business. Token spend is unbounded and unbillable.

**C3. No audit trail for agent-initiated writes.** A refund issued through the assistant
leaves no agent-side record of who approved it and what the model saw.

**C4. Possible MCP session leak on client disconnect.** `onEnd` closes the session
(`chat.service.ts:115`), but there's no `req.on('close')` abort wiring, so a client that
navigates away mid-stream may leave the transport open.

---

## 3. Target architecture

```
apps/api/src/modules/agent/          ← new: conversation, persistence, execution
  agent.module.ts
  agent.controller.ts              sessions CRUD + streaming chat
  agent-session.service.ts         sessions, titles, pin/archive/search
  agent-chat.service.ts            streamText orchestration + persistence
  agent-tools.service.ts           in-process ToolSet (no HTTP loopback)
  agent-usage.service.ts           token/cost accounting + quota
  system-prompt.ts                 moved from ai/
  tool-router*.ts, tool-selection.ts   moved from ai/
  dto/, interfaces/, index.ts

apps/api/src/modules/ai/            ← keeps provider/model/gateway admin only
apps/api/src/modules/mcp/           ← unchanged; stays the external MCP surface
```

Split rationale: `ai/` is about *which model runs*; `agent/` is about *what the assistant
is and remembers*. They change for different reasons and are owned by different roles
(platform admin vs. business operator).

### Prisma models (hand-authored migration — dev DB is drifted)

```prisma
model AgentSession {
  id             String   @id @default(cuid())
  restaurantId   String
  userId         String
  title          String?              // null until auto-titled from first exchange
  providerSlug   String?
  modelId        String?
  pinned         Boolean  @default(false)
  archivedAt     DateTime?
  lastMessageAt  DateTime @default(now())
  messageCount   Int      @default(0)
  totalTokens    Int      @default(0)
  totalCostMicros BigInt  @default(0)
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  messages       AgentMessage[]
  @@index([restaurantId, userId, archivedAt, lastMessageAt])
}

model AgentMessage {
  id            String   @id @default(cuid())
  sessionId     String
  restaurantId  String                // denormalised for tenant-scoped queries
  seq           Int
  role          String                // user | assistant | system
  parts         Json                  // UIMessage parts, verbatim
  modelId       String?
  promptTokens  Int?
  completionTokens Int?
  costMicros    BigInt?
  finishReason  String?
  latencyMs     Int?
  createdAt     DateTime @default(now())
  session       AgentSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  toolCalls     AgentToolCall[]
  @@unique([sessionId, seq])
  @@index([restaurantId, createdAt])
}

model AgentToolCall {
  id             String   @id @default(cuid())
  messageId      String
  sessionId      String
  restaurantId   String
  toolName       String
  input          Json
  output         Json?
  state          String                // completed | denied | error
  isDestructive  Boolean  @default(false)
  approvedById   String?
  approvedAt     DateTime?
  durationMs     Int?
  error          String?
  createdAt      DateTime @default(now())
  message        AgentMessage @relation(fields: [messageId], references: [id], onDelete: Cascade)
  @@index([restaurantId, toolName, createdAt])
}

model AgentFeedback {
  id           String   @id @default(cuid())
  messageId    String   @unique
  restaurantId String
  userId       String
  rating       String                  // up | down
  note         String?
  createdAt    DateTime @default(now())
}

model AgentUsageDaily {
  id           String   @id @default(cuid())
  restaurantId String
  date         DateTime @db.Date
  messages     Int      @default(0)
  tokens       Int      @default(0)
  costMicros   BigInt   @default(0)
  @@unique([restaurantId, date])
}
```

`AgentToolCall` doubles as the C3 audit trail: every destructive call the assistant made,
who approved it, and what came back.

### API surface — `@Controller('business/:businessId/agent')`

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/status` | readiness (cached tool count, providers, quota remaining) |
| `POST` | `/sessions` | create; returns id for the deep link |
| `GET` | `/sessions` | cursor-paginated list, `?q=` search, `?archived=` |
| `GET` | `/sessions/:id` | session + messages (paginated backwards) |
| `PATCH` | `/sessions/:id` | rename / pin / archive |
| `DELETE` | `/sessions/:id` | soft delete |
| `POST` | `/sessions/:id/chat` | **stream** — body carries only the new user message |
| `POST` | `/messages/:id/feedback` | 👍/👎 + note |
| `GET` | `/usage` | tokens/cost/quota for the billing surface |

The key change is on `/chat`: the client sends **one** message; the server loads history
from `AgentMessage`. That closes A2 and makes A1 fall out for free.

### Execution changes

- **In-process tools.** `agent-tools.service.ts` builds the AI SDK `ToolSet` directly from
  `mcp/tools/*` with an `McpContext` derived from the authenticated session's user, business,
  and role — no HTTP hop, no self-issued bearer token, no per-message tool discovery. The
  MCP HTTP server stays exactly as it is for external clients.
- **Scopes from role, not from an API key.** Reuse the same scope derivation the API key
  path uses, sourced from `BusinessUser.role` via `business-adapter`. Kills A3 without
  loosening permissions.
- **Cache the tool schema** per (business type, role) — it only changes on deploy.
- **Persist inside `onFinish`**, with `consumeSseStream: true` so the write completes even
  if the client disconnects; wire `req.on('close')` to the abort signal (C4).
- **Auto-title** after the first exchange using the cheapest enabled model.
- **Gate + meter**: `@RequireBusinessFeature('ai-assistant')` (new registry slug) and a
  quota check in `agent-usage.service.ts` before the stream starts (C1, C2).

---

## 4. Frontend design

### Routes — deep-linkable sessions

```
(protected)/[business]/[slug]/assistant/
  +layout.svelte          shell: history sidebar + outlet
  +layout.ts              loads session list
  +page.svelte            empty state / new chat
  [sessionId]/+page.svelte thread
  [sessionId]/+page.ts     loads session + messages
```

### Components — `src/lib/components/assistant/`

```
agent-shell.svelte           3-pane: history | thread | (optional) inspector
session-sidebar.svelte       search, New chat, grouped list, collapse
session-list-item.svelte     inline rename, pin, archive, delete-with-confirm
thread.svelte                message list, sticky autoscroll, scroll-to-bottom
message-user.svelte          bubble + edit-and-resend
message-assistant.svelte     Response + actions bar (copy, regenerate, branch, 👍/👎)
message-actions.svelte       shared action bar
composer.svelte              PromptInput + model selector + attachments + slash commands
empty-state.svelte           greeting, centred composer, categorised suggestion cards
status-line.svelte           "Reading orders…" live activity during streaming
tool-call/
  tool-call.svelte           shell: icon, humanised title, duration, status, Details tab
  approval-card.svelte       destructive confirm with a "what will change" summary
  renderers/
    index.ts                 registry: toolName → component
    orders-table.svelte
    sales-summary.svelte
    stock-list.svelte
    customer-card.svelte
    metric-chart.svelte
    generic-table.svelte     array-of-objects → DataTable (fallback, replaces <pre>)
```

Store: `src/lib/stores/agent.svelte.ts` — sessions CRUD with optimistic updates, one
bound `Chat` per session, replacing `assistant.svelte.ts`.

### Empty state (fixes B1)

Modelled on what the four reference products actually do:

- Centred composer, not a bottom-docked one — the page is about starting, not scrolling.
- Time- and name-aware greeting: *"Good evening, Rohit."*
- Four capability cards — **Sales**, **Inventory**, **Staff**, **Customers** — each
  expanding to 3–4 concrete prompts generated from the user's role and the business type
  (a cashier doesn't see "show franchise revenue share").
- A live chip: *"42 tools connected"*, linking to a tool browser.
- Below the fold: recent sessions, so returning users resume in one click.

### Tool call UI (fixes A4)

Three layers, in priority order:

1. **Humanised header** — "Looked up today's sales · 340 ms", not `get_sales_summary`.
2. **Rendered result** — a registry maps tool name to a component. Start with the six
   highest-traffic tools; everything else falls through to `generic-table` (an
   array-of-objects DataTable) rather than raw `<pre>`.
3. **Details** — the raw JSON stays, one click away, for debugging.

Approval cards get a plain-language summary of the change ("Refund ₹450 to order #1043")
above the Approve/Reject buttons, rather than a JSON blob the operator has to parse under
time pressure.

### Conventions

Everything follows the repo's enforced UI rules: shadcn primitives only (`Button`, `Input`,
`Field.*`, `Select`), semantic design tokens only (no `bg-gray-*`, no raw hex), `Shimmer`
skeletons that mirror real layout while sessions and messages load.

---

## 5. Phases

| Phase | Scope | Outcome |
|-------|-------|---------|
| **0 — Foundations** | `agent` module skeleton; Prisma models + hand-authored migration; in-process tool registry; role-derived scopes (drop API-key wall); server-side history; feature gate + quota | Nothing visibly changes, but A1/A2/A3/A5/C1/C2/C4 are closed |
| **1 — Sessions** | Sessions API; route split with `[sessionId]`; history sidebar with search, rename, pin, archive; auto-titling | Conversations persist, resume, and deep-link |
| **2 — Thread UX** | New empty state; message actions (copy/regenerate/edit/branch/feedback); model selector; status line; keyboard shortcuts; sidebar nav entry | Feels like the reference products |
| **3 — Tool UI** | Tool-call shell, renderer registry, six rich renderers, generic-table fallback, improved approval cards, citations linking claims to tool results | Results are readable; trust affordance lands |
| **4 — Beyond** | Attachments + image input, voice, export/share a session, usage dashboard, suggested follow-ups, saved prompts, scheduled/proactive briefings | Differentiation |

Phases 0–1 are the ones that change the product. 2–3 are what make it feel finished.

## 6. Open decisions

1. **Keep the floating panel?** Recommend yes, but bound to a real session so a thread
   started in the panel is still there tomorrow.
2. **Session retention** — indefinite, or trim to 90 days on lower plans? Affects the
   pricing wedge.
3. **Assistant naming** — "JAY" is hardcoded in the prompt and the UI. Per-business
   rename is a cheap, memorable feature.
4. **Proactive briefings** (Phase 4) need a scheduler and a notification channel; worth
   confirming that's the direction before Phase 3 designs the citation format.
