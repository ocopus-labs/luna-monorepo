# Assistant Backend Audit

**Date:** 2026-07-28 · **Scope:** `apps/api/src/modules/ai/` (~1,100 LOC), `apps/api/src/modules/mcp/` (~8,500 LOC)
**Companion docs:** [`AGENT-REDESIGN-PLAN.md`](./AGENT-REDESIGN-PLAN.md) · [`AGENT-UI-UX-AUDIT.md`](./AGENT-UI-UX-AUDIT.md)

Every finding below was verified against the code. Counts come from enumerating all
`server.tool(...)` registrations across `mcp/tools/*.ts` and diffing against
`destructive-tools.ts`.

---

## 0. Headline

**The destructive-approval gate covers 17 of 68 mutating tools.**

| | Count |
|---|---|
| Tools registered across `mcp/tools/*.ts` | **204** |
| Of those, mutating (`create-`/`update-`/`delete-`/`cancel-`/`send-`/`adjust-`/…) | **68** |
| Listed in `DESTRUCTIVE_TOOL_CASES` → require `destructive` scope + human approval | **17** |
| Additionally caught by the `DESTRUCTIVE_TOOL_PATTERNS` heuristic net | **8** |
| **Mutating tools that execute with no approval pause** | **43** |

*(Corrected during B0: an earlier draft of this table said 51, having attributed
`adjust-stock`, `cancel-waitlist-entry`, `record-cash-drawer-transaction`, the three
`delete-*` and the two `remove-*` tools to the explicit list alone. The
`DESTRUCTIVE_TOOL_PATTERNS` substring net in `system-prompt.ts` already caught those 8.
The conclusion is unchanged — every tool named below was genuinely ungated.)*

The 43 include `create-payment`, `create-order`, `update-order-status`,
`update-item-price`, `adjust-stock`, `update-tax-settings`, `update-customer`,
`delete-campaign`, `delete-customer-segment`, `delete-kitchen-station`,
`remove-business-from-franchise`, `remove-franchise-staff`, and `send-push`.

Meanwhile `system-prompt.ts:52` tells the operator, in the system prompt that shapes every
answer:

> **Destructive actions require confirmation.** Cancelling orders, issuing refunds,
> deleting records and similar actions will pause for the user's explicit approval before
> they run.

Three of the deletes above do not pause. Order cancellation via `update-order-status` does
not pause. Recording a payment does not pause. The prompt is making a safety promise the
gate does not keep, and the prompt is the only place the operator is told the rule.

*(Side note: there is no refund tool in the registry at all, so the "issuing refunds"
clause describes a capability that doesn't exist.)*

**Fix:** derive the destructive set from the verb prefix rather than an allowlist —
default-deny, with an explicit `SAFE_MUTATION_ALLOWLIST` for the handful that genuinely
don't need a pause (`add-to-waitlist`, `create-shift-template`). An allowlist of dangerous
things is the wrong polarity: every new tool added to the repo is safe-by-omission today.

---

## 1. Security

### 1.1 🔴 `AI_TOOL_APPROVAL_SECRET` fails open

`chat.service.ts:113` —

```ts
experimental_toolApprovalSecret:
  process.env.AI_TOOL_APPROVAL_SECRET || undefined,
```

`.env.example:93` ships it blank. When unset, approval requests are unsigned, which
removes exactly the property the comment eight lines above claims:

> The secret HMAC-signs each approval request so a client cannot forge one for a tool the
> model never actually asked to run.

Compare `api-key.service.ts:123-131`, which handles the same class of secret correctly —
throws when `MCP_INTERNAL_TOKEN_SECRET` is missing or under 32 chars, with an explicit
comment that an unset secret must disable the feature rather than weaken it. Two secrets,
opposite failure modes.

**Fix:** validate at boot. If the assistant is enabled and the secret is absent, refuse to
start (or refuse to serve `/chat`) rather than silently dropping the signature.

### 1.2 🔴 MCP `GET` and `DELETE` don't verify session ownership

`mcp.service.ts:213-233`. The POST path checks it:

```ts
if (entry.apiKeyId !== apiKeyContext.id) {
  res.status(403).json({ error: 'Session does not belong to this API key' });
```

`handleGetRequest` and `handleDeleteRequest` check only `this.sessions.has(sessionId)`.
Any caller holding *any* valid API key — including one belonging to a different tenant —
can attach to another session's SSE stream or close it. Session ids are `randomUUID`, so
this needs the id to leak; it is written to the application log at `mcp.service.ts:189`.

Cross-tenant read on the GET, trivial denial-of-service on the DELETE.

**Fix:** apply the same `apiKeyId` comparison in both handlers.

### 1.3 🔴 The client owns the conversation and the server replays it

`chat.service.ts:98` passes client-supplied `dto.messages` straight into
`convertToModelMessages`. A client can forge prior assistant turns and fabricated tool
results to steer the model — including toward a destructive call that then needs one
approval click, or toward one of the 51 that need none.

This is **A2** in the redesign plan; server-side history closes it. Noted here because it
compounds §0: forged context plus an ungated mutation is a complete path.

### 1.4 ✅ Correct

- `deriveInternalToken` / `validateInternal` (`api-key.service.ts:143-202`) — HMAC over the
  key id, `timingSafeEqual` comparison, fail-closed secret. Well done.
- `resolveEffectiveToolName` (`tool-router.core.ts:139-151`) unwraps a routed `invoke_tool`
  call to its real target *before* the destructive check. Subtle, and right — checking the
  outer name would let a routed destructive call through unapproved.
- `DESTRUCTIVE_TOOL_CASES` is a single source of truth for both registration gating and
  the approval gate, pinned by `destructive-gating.spec.ts`. The mechanism is sound; §0 is
  about its *coverage*, not its design.
- Tenant scoping holds: every tool resolves `ctx.businessId` from the validated key, never
  from tool input.

---

## 2. Correctness

### 2.1 🟠 `syncOpenRouter` hard-deletes operator-owned rows

`model-catalog.service.ts:112-117`:

```ts
const liveIds = usable.map((m) => m.id);
const removed = await this.prisma.aiModel.deleteMany({
  where: { providerSlug: 'openrouter', modelId: { notIn: liveIds } },
});
```

Two problems:

1. Every other write in this file is careful to preserve operator state — `seedStaticModels`
   comments *"`enabled` is operator-owned — never clobber it on resync."* Then this deletes
   the row outright, taking `enabled` and `isDefault` with it. A model that stops being free
   for one sync and returns the next comes back disabled, silently changing which model the
   assistant runs.
2. If `usable` is empty — OpenRouter changes its response shape, or the `pricing.prompt === '0'`
   string comparison stops matching — `notIn: []` matches every row and **deletes the entire
   OpenRouter catalog**. The `!res.ok` and `catch` paths return early, but a `200` with an
   unexpected body does not.

**Fix:** soft-disable (`update … { enabled: false, isFree: false }`) instead of deleting, and
bail out of the reconciliation entirely when `usable.length === 0`.

### 2.2 🟡 `domainRank` substring matching mis-ranks purchase orders

`tool-selection.ts:70-75` uses `lower.includes(d)` against a priority array whose first
entry is `'order'`. `list-purchase-orders` contains `order`, so it ranks at priority 0
alongside `get-order` — ahead of inventory, sales and analytics — despite `'purchase'`
sitting at index 20. The same applies to every `*-purchase-order-*` tool.

With `DIRECT_TOOL_LIMIT = 48` against 204 tools, direct slots are scarce, so this
displaces tools an operator actually asks for.

**Fix:** match on token boundaries rather than substrings, and check longer domain terms
first.

### 2.3 🟡 Temporal-dead-zone fragility in session init

`mcp.service.ts:180-196` — the `onsessioninitialized` callback closes over `server`, which
is declared with `const` *after* the transport. It works today only because the SDK invokes
the callback inside `transport.handleRequest`, by which point the binding is initialized.
An SDK change that fires it from the constructor turns this into a `ReferenceError` at
runtime. Move the `createServer` call above the transport.

---

## 3. Performance & scale

### 3.1 🟠 `/ai/status` opens a full MCP session just to count tools

`chat.controller.ts:110` calls `mcpTools.connect()`, and `mcp-tools.service.ts:50-60` does
an HTTP handshake to `127.0.0.1`, runs `registerAllTools` (204 `server.tool()` calls with
Zod schema construction), discovers the tool list, and closes — all to return
`toolCount`. This fires on every panel open and every assistant page load.

It is also the direct cause of §3.3 in the UI audit (the layout jump while readiness
resolves), because the check is slow enough to be visible.

### 3.2 🟠 Per-message MCP loopback

The same handshake + 204-tool registration runs again for every chat message
(`chat.service.ts:65`). Tool schemas change only on deploy.

**Fix (both):** an in-process tool registry — build the `ToolSet` directly from
`mcp/tools/*` with an `McpContext` derived from the authenticated session, and cache the
schema per (business type, role). Keep the MCP HTTP server unchanged for external clients.
This is already the plan's Phase 0.

### 3.3 🟠 No abort wiring on the stream

`chat.service.ts:115` relies on `onEnd` to close the MCP session. There is no
`req.on('close')` → `abortSignal`. A client that navigates away mid-stream leaves the model
generating (and billing) to completion, and the MCP session lingers until the 30-minute
sweep at `mcp.service.ts:361`.

### 3.4 🟠 In-memory session and rate-limit state blocks horizontal scaling

- `mcp.service.ts:64` — `sessions` is a process-local `Map`. A second instance behind a load
  balancer cannot resolve a session created on the first.
- `mcp-tools.service.ts:88-93` — `MCP_INTERNAL_URL` defaults to `127.0.0.1:${PORT}`, which
  is correct *only* single-instance.
- `mcp.service.ts:68` — `rateLimits` is process-local too, so the effective limit is
  `rateLimit × instanceCount`, and entries are never evicted (bounded by key count, so
  minor on its own).

Single-instance today is a legitimate choice; it should be a documented constraint rather
than an implicit one.

### 3.5 🟡 `checkRateLimit` returns the wrong status

`mcp.service.ts:138` throws `BadRequestException` → HTTP 400. Should be 429 with
`Retry-After`; MCP clients and the AI SDK both treat 429 as retryable and 400 as fatal.

---

## 4. Operational & commercial gaps

### 4.1 🟠 No feature gate, no quota, no cost accounting

`chat.controller.ts:39-46` has `@BusinessRoles` and nothing else. There is no
`@RequireBusinessFeature('ai-assistant')`, no per-business token budget, and no row anywhere
recording what a conversation cost. Token spend is unbounded and unattributable, and the
assistant cannot be sold as a module — which is the stated point of the à-la-carte pricing
wedge.

### 4.2 🟠 Audit logging is best-effort and out-of-transaction

`mcp.service.ts:292-319` — `ctx.audit()` wraps the write in `try/catch` and downgrades
failure to `logger.warn`. It also runs *after* the mutation, not inside its transaction. For
the destructive set specifically, a missing audit row should fail the call, not be logged
and forgotten. Compare the repo's own rule in `CLAUDE.md`: *"record side-effects inside the
order-creation transaction."*

### 4.3 🟠 No test coverage on any service

`ai/` ships three specs — `system-prompt.spec.ts`, `tool-router.spec.ts`,
`tool-selection.spec.ts` — all covering pure functions. There is **zero** coverage for
`ChatService`, `McpToolsService`, `AiProviderService`, `ModelCatalogService`, or
`ChatController`.

`CLAUDE.md` mandates unit tests on the money path. `create-payment`, `create-order` and
`update-item-price` are reachable through an untested pipeline.

### 4.4 🟡 `McpService` injects 37 services

`mcp.service.ts:76-110`. Every MCP session constructs a server registering all 204 tools
across all 37, and `McpModule` must import all of them — a wide surface for circular
imports and a slow module graph. The in-process registry (§3.2) is the natural place to
break this into per-domain providers.

---

## 5. What's genuinely good

Worth stating, because the redesign should preserve it:

- The **two-tier tool router** (48 direct + `search_tools`/`invoke_tool`) is a well-reasoned
  answer to provider tool caps, and the reasoning is documented where the decision lives.
- **`tool-router.core.ts` is deliberately free of the ESM-only `ai` import** so the logic is
  unit-testable under the CommonJS Jest transform. That is a real constraint handled well.
- **Provider status derivation** (`ai-provider.service.ts:117-127`) puts env-derived
  conditions above persisted state, so a pulled key can't read `HEALTHY`.
- **`testConnection` hits `/models`** rather than burning a completion, and special-cases the
  Cloudflare-gateway 401 with the exact remediation step.
- **`AiModule.onModuleInit`** never blocks boot on AI config.
- Comments throughout explain *why*, not *what*. The `destructive-tools.ts` header even
  records the prior bug (pattern matching missed 9 tools) that motivated the current design.

---

## 6. Priority

| Rank | Finding | Effort |
|------|---------|--------|
| 1 | §0 — destructive gate covers 17/68 mutations; invert to default-deny | M |
| 2 | §1.1 — `AI_TOOL_APPROVAL_SECRET` fails open | S |
| 3 | §1.2 — MCP GET/DELETE session ownership | S |
| 4 | §1.3 — server-side conversation history (plan Phase 0) | L |
| 5 | §2.1 — `syncOpenRouter` catalog wipe | S |
| 6 | §3.1–3.2 — in-process tool registry, drop the loopback | M |
| 7 | §4.1 — feature gate + quota + cost rows | M |
| 8 | §3.3 — abort wiring | S |
| 9 | §4.3 — service test coverage, money path first | M |
| 10 | §2.2, §2.3, §3.5, §4.2, §4.4 | S each |

Items 2, 3, 5 and 8 are each a few lines and are worth doing independently of the redesign.
Items 1, 4, 6 and 7 are Phase 0 of `AGENT-REDESIGN-PLAN.md`.
