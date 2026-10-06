# Agent Rebuild — Parallel Build Batches

**Date:** 2026-07-28 · **Status:** ready to execute
**Reads with:** [`AGENT-REDESIGN-PLAN.md`](./AGENT-REDESIGN-PLAN.md) (architecture) ·
[`AGENT-BACKEND-AUDIT.md`](./AGENT-BACKEND-AUDIT.md) · [`AGENT-UI-UX-AUDIT.md`](./AGENT-UI-UX-AUDIT.md)

This is the execution doc. It slices the work into six batches, each with a **backend track**
and a **frontend track** that can be built at the same time by different people (or different
sessions) without stepping on each other.

---

## How parallel work stays safe

The only thing that couples the two tracks is the HTTP contract. So:

1. **The contract is frozen at the start of each batch**, in `docs/contracts/agent-api.md`
   and mirrored as types in `frontend/src/lib/api/agent.ts`. Both tracks code against that
   file, not against each other.
2. **Within a batch, the contract is additive-only.** Adding an optional field is fine.
   Renaming, removing, or changing a type is a batch-boundary change — it goes in the next
   batch's contract freeze, never mid-batch.
3. **The frontend never waits for the backend.** `agent.ts` ships with a mock adapter behind
   `PUBLIC_AGENT_MOCK=1`, returning contract-shaped fixtures. UI work proceeds against
   mocks; flipping the flag is the integration step.
4. **Every batch ends with an integration checkpoint** — mock off, both tracks merged to the
   feature branch, verification run. No batch is "done" per-track; it's done when integrated.
5. **Contract drift is caught mechanically**, not by review: the existing
   `api-contract-checker` agent cross-checks `frontend/src/lib/api/` against the backend
   controllers. Run it at every checkpoint.

### Quality gates (every batch, both tracks)

Per `CLAUDE.md` and `docs/CODEBASE-GUIDE.md`:

| Track | Gate |
|-------|------|
| Backend | `npx tsc --noEmit` · `npx jest src/modules/agent` · lint **per file** (never repo-wide `npm run lint` in `backend/` — its `--fix` strips Prisma-required `as object` and breaks tsc) |
| Frontend | `npm run check` · `npx prettier --check .` · `npm run lint:tokens` · eslint **per file** on what the batch touched · `npm run test:e2e` for touched flows |
| Both | `api-contract-checker` agent · money-path changes ship with unit tests |

> **Why frontend eslint is per-file too.** `eslint .` reports 1,146 pre-existing errors
> across the frontend (see *Repo hygiene* under B3). Running it repo-wide tells you nothing
> about your change. Unlike `backend/`, `--fix` is not itself dangerous here — the problem is
> only signal-to-noise.

Migrations are **hand-authored** — the dev DB is drifted and `prisma migrate dev` would reset
it. Use the four-step protocol: author `prisma/migrations/<ts>_<name>/migration.sql` →
`prisma generate` → `prisma db execute --file …` → `prisma migrate resolve --applied <name>`.
Migrations are not applied to staging/prod from here; call that out in each PR.

---

## Dependency map

```
B0  contract freeze + safety + design primitives   ← nothing depends on it landing first
     │                                                except: everything after
     ├── B1  persistence & sessions
     │        │
     │        ├── B2  execution & readiness
     │        │        │
     │        │        └── B3  tool-call UI + structured results
     │        │                 │
     │        │                 └── B4  message actions, feedback, usage
     │        │                          │
     │        │                          └── B5  attachments, voice, export
```

B0's two tracks are fully independent of each other — the backend fixes touch no UI, the
frontend primitives touch no API. Start both immediately.

---

## Batch 0 — Contract freeze, safety fixes, design primitives

**Goal:** make the two tracks independent, and close the four security holes that don't need
any new architecture.

### Backend track — B0/BE

| # | Task | Files | Notes |
|---|------|-------|-------|
| BE-0.1 | **Invert the destructive gate to default-deny** | `mcp/destructive-tools.ts`, `mcp/tools/*.ts`, `ai/system-prompt.ts` | Derive "destructive" from the verb prefix (`create-`/`update-`/`delete-`/`cancel-`/`remove-`/`send-`/`adjust-`/`close-`/`approve-`/`redeem-`/`process-`/`mark-`/`assign-`/`record-`/`set-`/`complete-`). Add an explicit `SAFE_MUTATION_ALLOWLIST` for the few that genuinely need no pause. **51 of 68 mutating tools are currently ungated** — see backend audit §0. |
| BE-0.2 | **`AI_TOOL_APPROVAL_SECRET` fail-closed** | `ai/chat.service.ts:113`, `main.ts` or module init | Mirror `api-key.service.ts:123-131`. Refuse to serve `/chat` when unset; don't silently drop the signature. |
| BE-0.3 | **MCP session ownership on GET/DELETE** | `mcp/mcp.service.ts:213-233` | Apply the same `entry.apiKeyId !== apiKeyContext.id` check the POST path already has. Also stop logging raw session ids at line 189. |
| BE-0.4 | **`syncOpenRouter` must not wipe the catalog** | `ai/model-catalog.service.ts:112-117` | Soft-disable instead of `deleteMany`; bail out entirely when `usable.length === 0`. |
| BE-0.5 | **Author the contract** | `docs/contracts/agent-api.md` | Full endpoint + payload spec for B1–B4. This is the artifact the frontend builds against. |

**Decision embedded — gate rollover.** BE-0.1 changes behaviour for external MCP API-key
holders too, not just the assistant. **Default: default-deny for the assistant's approval
pause immediately, and grandfather existing API keys** — auto-grant `destructive` scope to
keys that already exist so no live automation breaks, while new keys get the strict default.
Flag in the PR; reversible either way.

### Frontend track — B0/FE

Entirely independent of the API. All four are repo-wide primitives that everything after
inherits, so they must land before B2 builds new components on top.

| # | Task | Files | Notes |
|---|------|-------|-------|
| FE-0.1 | **Touch-safe button scale** | `ui/button/button.svelte:17-27` | Nothing in the scale reaches 44×44 today (`default` is 28px, `lg` is 32px). See UI audit §2.1. |
| FE-0.2 | **`cursor-pointer` on the base Button recipe** | `ui/button/button.svelte` | Tailwind v4 dropped the default; `suggestion.svelte:38` currently patches it per-component. |
| FE-0.3 | **Light-mode `success`/`warning` text ramps** | `app.css:28-31` | Current values give ~1.9:1 and ~3.0:1 as text. Add `--success-text` / `--warning-text` at ~`oklch(0.45 …)` / `oklch(0.52 …)`, or render those badges solid. Dark mode is already fine. |
| FE-0.4 | **Global `prefers-reduced-motion` block** | `app.css` | Zero result today across all of `frontend/src`. |
| FE-0.5 | **Contract types + mock adapter** | `lib/api/agent.ts` | Types transcribed from `docs/contracts/agent-api.md`; mock fixtures behind `PUBLIC_AGENT_MOCK`. |

**Decision embedded — button scale.** **Default: rebase the whole scale** and add a
`compact` opt-in for dense tables. Scoping new variants to the assistant alone leaves the
rest of the product below the minimum, and every screen built after this inherits whichever
choice is made. Expect a visual pass across existing screens in the same PR.

### Exit criteria — ✅ **shipped 2026-07-28**

- [x] Gate inverted to default-deny in `mcp/destructive-tools.ts` (`requiresApproval`), with a
      read-verb prefix list derived from the real 204 tool names, an exact-match read set, and a
      14-entry `SAFE_MUTATION_ALLOWLIST`. **Tools now pausing: 76, up from ~25.**
- [x] System prompt rewritten to promise what the gate actually does ("every change requires
      confirmation") rather than the narrower, false claim about refunds and deletes
- [x] `resolveToolApprovalSecret` fails closed; `/status` reports `NO_APPROVAL_SECRET`
- [x] Session ownership enforced on GET and DELETE; session ids no longer logged
- [x] `syncOpenRouter` soft-disables instead of deleting, and bails when nothing is usable
- [x] `docs/contracts/agent-api.md` v1 frozen
- [x] `frontend/src/lib/api/agent.ts` + `agent.mock.ts` behind `PUBLIC_AGENT_MOCK`
- [x] `cursor-pointer` on base Button; `--success-text` / `--warning-text` ramps; global
      `prefers-reduced-motion` block; coarse-pointer touch-target expansion; `touch` /
      `icon-touch` button sizes
- [x] Backend: `tsc` 0 errors, eslint 0 on changed files, **196 tests passing** (+24 new)
- [x] Frontend: no new `svelte-check` errors, prettier + eslint clean, token guardrail passes

**Two spec files were added to work around a structural problem, not merely for coverage.**
`chat.service.ts` imports the ESM-only `ai` package and `mcp.service.ts` transitively imports
37 feature modules (one pulling in ESM-only `@thallesp/nestjs-better-auth`), so neither class
can be loaded by the CommonJS Jest transform at all. The testable logic was extracted to
`ai/tool-approval-secret.ts` and `mcp/session-registry.ts`, following the precedent
`tool-router.core.ts` already set. Audit finding §4.4 is the root cause and is still open.

### Deviation from the stated default — button scale

**Recorded because it differs from what this document proposed.** The plan said "rebase the
whole scale". That was not done. The scale is dense by design (`default` is 28px with 12px
text) and rebasing it moves layout on every screen in the product — a visual redesign, not a
fix, and one nobody has signed off.

What shipped instead achieves the accessibility outcome without that blast radius:

1. A coarse-pointer hit-area expansion in `app.css` — every button gets a ≥44px hit target on
   touch devices via a centred pseudo-element, with **zero** change to desktop rendering.
2. Explicit `touch` (h-11, 14px text) and `icon-touch` (44px) sizes for new UI, which the
   assistant will use throughout.

The caveat is documented in `app.css`: two small buttons a few pixels apart get overlapping
hit areas, and the later sibling wins. Dense icon toolbars should move to the explicit `touch`
sizes rather than rely on the expansion. **The full rebase remains open** — it is a product
decision, and this unblocks B2 either way.

---

## Batch 1 — Persistence & sessions

**Goal:** conversations survive a refresh, and the server owns the transcript.

**Contract frozen:** `POST /sessions`, `GET /sessions`, `GET /sessions/:id`,
`PATCH /sessions/:id`, `DELETE /sessions/:id`, and the changed `POST /sessions/:id/chat`
(body carries **one** new message; the server loads history).

### Backend — B1/BE

| # | Task | Files |
|---|------|-------|
| BE-1.1 | Prisma models: `AgentSession`, `AgentMessage`, `AgentToolCall`, `AgentFeedback`, `AgentUsageDaily` | `prisma/schema.prisma` + hand-authored migration |
| BE-1.2 | New `agent` module skeleton; move `system-prompt.ts`, `tool-router*.ts`, `tool-selection.ts` out of `ai/` | `src/modules/agent/` |
| BE-1.3 | `AgentSessionService` — CRUD, search, pin/archive, cursor pagination, all `restaurantId`-scoped | `agent/agent-session.service.ts` |
| BE-1.4 | `AgentController` sessions endpoints | `agent/agent.controller.ts` |
| BE-1.5 | **Server-side history** on `/chat` + persist in `onFinish` with `consumeSseStream: true` | `agent/agent-chat.service.ts` |
| BE-1.6 | Auto-title after the first exchange, cheapest enabled model | `agent/agent-session.service.ts` |

Closes backend audit §1.3 (client-forged transcripts) as a side effect.

### Frontend — B1/FE

| # | Task | Files |
|---|------|-------|
| FE-1.1 | Route split: `assistant/+layout.svelte`, `assistant/+page.svelte`, `assistant/[sessionId]/+page.svelte` + loaders | `routes/(protected)/[business]/[slug]/assistant/` |
| FE-1.2 | `agent.svelte.ts` store — sessions CRUD, optimistic updates, one bound `Chat` per session; replaces `assistant.svelte.ts` | `lib/stores/` |
| FE-1.3 | `session-sidebar.svelte` + `session-list-item.svelte` — search, grouped Today/Yesterday/Last 7 days, inline rename, pin, archive, delete-with-confirm, Shimmer while loading | `lib/components/assistant/` |
| FE-1.4 | Sidebar nav entry for `/assistant` (it is currently URL-only) | nav config |

### Exit criteria — ✅ **shipped 2026-07-28**

- [x] Refresh mid-conversation → thread intact. `+layout.ts` loads the session list,
      `[sessionId]/+page.ts` loads the transcript, and `agent.hydrate()` memoises one `Chat`
      per session so returning to a thread never rebuilds a live reader.
- [x] Deep link to `/assistant/<id>` loads that session
- [x] Forged assistant turns in the request body are ignored — `agent-history.ts`
      (`mergeApprovalResponses`), 13 specs
- [x] Session list is `restaurantId` + `userId` scoped, including the raw search query
- [x] Five Prisma models + hand-authored migration `20260728000000_add_agent_sessions`,
      applied to the dev DB via the four-step protocol
- [x] `agent` module created; `system-prompt`, `tool-router*`, `tool-selection`,
      `tool-approval-secret` moved out of `ai/`, which is now provider admin + the MCP bridge
- [x] Auto-titling after the first exchange, off the response path
- [x] Route split, `agent.svelte.ts` store, session sidebar, sidebar nav entry
- [x] Backend: `tsc` 0 errors, eslint 0 on changed files, **247 tests passing** (+51)
- [x] Frontend: `svelte-check` unchanged from the B0 baseline (21 errors / 154 warnings, all
      pre-existing in 6 untouched files), prettier + eslint clean, token guardrail passes
- [ ] Integration checkpoint: `PUBLIC_AGENT_MOCK=0`, `api-contract-checker` clean — **not run**

**The scoping check was done with specs, not the `tenant-isolation-auditor` agent.**
`agent-session.service.spec.ts` asserts the predicate on every path, including the raw
search query that bypasses the Prisma `where` clause the rest of the service relies on. That
is stronger than a one-time audit because it fails on regression, but it is not the same
thing as the audit the plan called for — run the agent before merge.

### Decisions taken during B1

**A session is scoped to a user, not just a business.** `AgentSession` carries both
`restaurantId` and `userId`, and every query filters on both. A manager sharing a tenant
with the owner cannot read the owner's threads. Sessions belonging to another operator
return 404, never 403 — a 403 confirms the id exists, which is enough to enumerate other
people's conversations one guess at a time.

**Delete is soft.** `AgentToolCall` is the agent's audit trail, and it hangs off messages.
An operator tidying their sidebar should not be able to erase the record of what the
assistant changed in the business.

**`AllExceptionsFilter` now passes through a `code`.** The contract specifies a stable,
machine-readable `code` on every error, and the global filter was dropping it. The change is
additive — responses whose thrower does not set one are byte-identical to before.

**`ai/chat.controller.ts` and `ai/chat.service.ts` are gone**, not deprecated. Their
replacements live at `/business/:businessId/agent/*`. Leaving the old endpoint up would have
left a second, unauthenticated-by-session chat path that still accepted a client transcript —
exactly the hole B1 exists to close.

---

## Batch 2 — Execution & readiness

**Goal:** kill the API-key wall and the per-message MCP loopback; make the surface feel instant.

**Contract frozen:** `GET /status` response shape (adds `quota`, drops `apiKeyName`),
`providerSlug` on the chat request.

### Backend — B2/BE

| # | Task | Files |
|---|------|-------|
| BE-2.1 | `AgentToolsService` — in-process `ToolSet` from `mcp/tools/*` with an `McpContext` built from the authenticated session; no HTTP hop | `agent/agent-tools.service.ts` |
| BE-2.2 | Scopes derived from `BusinessUser.role` via `business-adapter`; **remove the API-key requirement** | `agent/agent-tools.service.ts` |
| BE-2.3 | Cache tool schemas per (business type, role) — they change only on deploy | same |
| BE-2.4 | `GET /status` served from cache, no MCP session | `agent/agent.controller.ts` |
| BE-2.5 | `@RequireBusinessFeature('ai-assistant')` + registry slug; quota check before stream | `agent.controller.ts`, `business/config/feature-registry.ts`, `agent/agent-usage.service.ts` |
| BE-2.6 | Abort wiring: `req.on('close')` → abort signal | `agent/agent-chat.service.ts` |
| BE-2.7 | Rate limit → 429 + `Retry-After` (currently 400) | `mcp/mcp.service.ts:138` |

Closes backend audit §3.1, §3.2, §3.3, §3.5, §4.1 and plan item A3.

### Frontend — B2/FE

| # | Task | Files |
|---|------|-------|
| FE-2.1 | `empty-state.svelte` — centred composer, greeting by name, four capability cards (Sales / Inventory / Staff / Customers) expanding to role- and business-type-aware prompts, live tool-count chip, recent sessions below the fold | `lib/components/assistant/` |
| FE-2.2 | `composer.svelte` — PromptInput + model selector, Enter/Shift-Enter, stop, autofocus | same |
| FE-2.3 | Wire `ai-elements/model-selector` (installed, unused; backend already accepts `providerSlug`) | same |
| FE-2.4 | `status-line.svelte` — live "Reading orders…" during streaming, via `ai-elements/task` | same |
| FE-2.5 | Shimmer readiness state — fixes the layout jump (UI audit §3.3) | `jay-chat.svelte` successor |
| FE-2.6 | Panel: dialog semantics, focus trap, Escape, focus return; `Sheet` below `md`; offset above the bottom-nav | `jay-panel.svelte` successor |
| FE-2.7 | `100dvh` (not `100vh`); `max-w-[68ch]` measure on assistant prose; 16px body text | page shell + message components |
| FE-2.8 | Friendly error mapping — rate limit / provider down / quota exhausted, instead of a raw transport string in `font-mono` | error component |

### Exit criteria — ✅ **shipped 2026-07-28**

- [x] A brand-new user with no API key can send a message. `AgentToolsService` builds the
      `ToolSet` in-process from `registerAllTools`; scopes and permissions come from
      `BusinessUser.role`. `McpToolsService` and the HTTP loopback are **deleted**.
- [x] `/status` responds without opening an MCP session — one indexed membership read plus a
      per-role name cache
- [x] Feature toggle off → 403 `FEATURE_DISABLED` (`ai-assistant` added to the registry, PRO
      tier, and to the `[slug]` layout's `ROUTE_FEATURE_MAP` so the page redirects rather
      than 403-ing after render); quota exceeded → 429 `QUOTA_EXCEEDED` with its own UI copy
- [x] Panel: `role="dialog"` + `aria-modal`, Tab trapped, Escape closes, focus returns to the
      FAB; `Sheet` below `md`; the FAB clears the mobile bottom nav
- [x] Abort on client disconnect; MCP rate limit is 429 + `Retry-After` (was 400)
- [x] Empty state with capability cards, composer, provider selector, live status line,
      Shimmer readiness, friendly error mapping for every contract code
- [x] Backend: `tsc` 0 errors, eslint 0 on changed files, **287 tests passing** (+40)
- [x] Frontend: `svelte-check` unchanged from baseline (21 errors / 154 warnings, all
      pre-existing in 6 untouched files), prettier + eslint clean, token guardrail passes
- [x] `tenant-isolation-auditor` and `api-contract-checker` both run; every finding
      either fixed or recorded below
- [x] Jest can load the ESM-only dependencies, closing backend audit **§4.4** —
      **744 tests across 62 suites**, including `app.controller.spec.ts`, which had been
      red since before B0
- [ ] Keyboard-only run through the full flow — **not run** (needs a live stack)
- [ ] Integration checkpoint: `PUBLIC_AGENT_MOCK=0` against a live backend — **not run**

### Post-B2 audit — what the two agents found

**One critical, fixed.** `get-franchise` and `get-franchise-by-slug`
(`mcp/tools/franchise.tools.ts`) called `findByIdOrFail` / `findBySlug`, the only three read
paths in `FranchiseService` that take no `userId` and apply no ownership filter. Safe
internally, where callers access-check first — and safe on the MCP surface only because
someone had to tick the `franchise` scope by hand when minting a key. **B2 removed that
accident**: the assistant grants every feature scope from the role, so any
`FRANCHISE_OWNER` or `SUPER_ADMIN` could read another customer's franchise record —
name, owner, settings JSON, branding, location counts — by guessing a slug, with no
approval pause (both are `get-` prefixed, so `requiresApproval` treats them as reads) and
the result persisted into their own transcript. Now gated on `validateFranchiseAccess`,
answering `NotFoundException` rather than the underlying `Forbidden` so the slug space
stays non-enumerable.

**Per-member permissions were ignored.** `deriveAgentAccess` read `ROLE_PERMISSIONS`, but
`BusinessUser.permissions` is not an extras list — it is *seeded* from the role at
membership creation and then edited by `AuthService.grantPermission` / `revokePermission`.
A manager whose `billing:refund` had been explicitly revoked still got every refund tool
inside the assistant. The agent now takes the membership `BusinessAccessGuard` already
resolved, via a new `@CurrentBusinessUser()` decorator, and the member list wins when
non-empty. This also fixes a franchise owner reaching one of their own locations: they have
no `BusinessUser` row, so the old lookup reported `NO_TOOLS` and the system prompt told the
model they were `'staff'`. Two DB queries removed on the way.

**Also fixed, from the contract check:**

- `DELETE /sessions/:id` **always failed in the browser.** The shared client ended with an
  unconditional `response.json()`, which rejects on a 204 body — so a successful delete
  looked identical to a failed one and the optimistic removal rolled itself back. The
  session reappeared in the sidebar despite being gone server-side.
- **`FEATURE_DISABLED` was reported as a network error.** `checkReadiness` collapsed every
  exception to `NETWORK`, so a business with the feature switched off was told to check its
  internet connection instead of being handed the "Open features" action that already
  existed.
- **`RATE_LIMITED` was unreachable.** The only thrower was the MCP controller, which B2
  stopped calling. Agent 429s come from the global `ThrottlerGuard`, whose exception body is
  a bare string — so no `code` survived and every throttled operator was told to retry
  immediately, which is what throttled them. New `CodedThrottlerGuard` emits the code and a
  `Retry-After` header, platform-wide.
- **The error body is `message: string[]`, not `string`.** `AllExceptionsFilter` array-wraps
  every message, so the frontend's string-only check never matched and the generic fallback
  always showed placeholder copy instead of the server's own sentence. Contract corrected to
  match reality rather than the other way round; `details` was documented since v1 and never
  emitted, so it is gone.
- **Retry could duplicate the user's question.** `resolveModel` now runs *before*
  `buildConversation` persists the turn, so a pre-stream failure leaves no side effect, and
  the retry button only appears when the last message is a user turn. Proper regeneration
  needs `regenerateFromMessageId`, which the DTO accepted and the controller silently
  discarded — removed until B4 implements it.
- `NOTHING_TO_RESUME` moved 503 → **409**, and it plus `FEATURE_GRACE_READONLY` are now in
  the contract and in the UI's copy table. Both were already being thrown.
- `resolveToolApprovalSecret` now throws with `code: 'NO_APPROVAL_SECRET'`; on the chat path
  it had been a bare 503 with no code.

**The four remaining findings, since fixed:**

- **Cursor pagination was an oracle.** Prisma resolves a `cursor` row's ordering values
  *without* applying the `where`, so no foreign row was ever returned — but a guessed session
  id shifted the page boundary, which could be binary-searched to infer a foreign
  `lastMessageAt`, and the same trick recovered a message's `seq`. Replaced with keyset
  cursors (`agent-cursor.ts`): the cursor carries the ordering values itself, so the query is
  a plain predicate over rows the tenant filter has already restricted. Sessions use
  `(pinned, lastMessageAt, id)` — written out per case because Prisma booleans have no `lt` —
  and messages use `seq`, which is unique within a session the caller already owns. Cursors
  are version-prefixed and base64url, so a bare uuid from the old scheme is rejected rather
  than misread, and a malformed one is a `400 INVALID_CURSOR` instead of a silent restart.
- **Franchise tools are now bounded by the session's business.** They authorised against
  franchise membership alone, so an operator at business A could read and mutate sibling
  location B and franchise-level config while the audit row still said business A — the trail
  could not show where a change landed. All 17 tools taking a `franchiseId` now require it to
  be the franchise owning `ctx.businessId`, on top of the membership check. **This narrows a
  real capability**: an owner of two franchises can no longer drive franchise B from business
  A's assistant. `list-my-franchises` still shows them everything and opening the assistant
  from a business inside B works, so nothing is unreachable — it is just addressed the way
  every other tool in the repo is.
- **`nextCursor` / `prevCursor` are wired through.** The sidebar gets a "Load older
  conversations" button and the thread a "Load earlier messages" one; the store prepends into
  `chat.messages` (the SDK's setter is public) and refuses while a turn is streaming, which
  would drop the partial message being written. A 200-message thread previously showed its
  newest 50 with no sign the rest existed.
- **The internal-token path is deleted.** `deriveInternalToken`, `validateInternal`,
  `findAssistantKey`, `getInternalSecret` and `MCP_INTERNAL_TOKEN_SECRET` existed solely for
  the `McpToolsService` B2 removed; only their own spec called them. Not a hole — forging one
  needed the secret — but a bearer-token authentication path on the public `/mcp` endpoint
  with no legitimate caller is not something to leave lying around. `MCP_INTERNAL_URL` went
  with it; `.env.example` documents `AGENT_DAILY_MESSAGE_LIMIT` in its place.

**Still open:**

- The mock fixtures never exercise `ready: false` or pagination, so those paths stay
  untested until `PUBLIC_AGENT_MOCK=0`.
- `UpdateSessionDto` does not enforce the contract's "at least one field required"; an empty
  `{}` is accepted and issues a no-op update.

### Backend audit §4.4 — closed

The root cause was never the 37-service fan-out itself; it was that several dependencies
ship ESM-only builds (`@thallesp/nestjs-better-auth` is `"type": "module"` with a single
`dist/index.mjs`, and the AI SDK is the same shape) which the CommonJS Jest transform could
not parse. Anything importing one — directly or through a Nest module — could not be loaded
in a test at all, which is why `mcp.service.ts` and its neighbours had their logic extracted
into import-free `*.core.ts` modules first.

`test/esm-transformer.cjs` wraps ts-jest with the one rewrite TypeScript will not do
(`import.meta` → its CommonJS equivalent), `tsconfig.spec.json` turns on `allowJs`, and
`transformIgnorePatterns` is emptied so `node_modules` is transformed too. Type-checking
stays with `tsc --noEmit`, which covers the same files and does not mis-resolve bundled
`.d.ts` copies the way per-file ts-jest does.

`agent/esm-loadability.spec.ts` pins it: if `AgentChatService`, `AgentToolsService` or
`McpService` stop loading, that file goes red and the import-free-core workaround is
load-bearing again. Cost is the full suite going from ~42s to ~78s.

### Decisions taken during B2

**`McpContextFactory` extracted.** Both `McpService` and `AgentToolsService` need a context
holding all 37 feature services. The fan-out now lives in one class instead of two.
It is *centralised*, not *reduced* — backend audit §4.4 stands, and this is now the single
place that would have to change to fix it. `VALID_SCOPES`/`VALID_PERMISSIONS` moved to an
import-free `mcp/scopes.ts` for the same reason: the old home imported all 37 services to
type `McpContext`, which made the string lists unloadable under the Jest CommonJS transform.

**The `destructive` meta-scope is granted to MANAGER and above, not STAFF.** That scope
exists to protect *unattended* automation — an API key runs with nobody watching. The
assistant is the opposite, and every tool behind it pauses for explicit approval anyway, so
the scope is not the real ceiling; the role's permission list is, and that is checked per
tool regardless. Withholding it from STAFF buys a second barrier on the terminal most likely
to be left signed in. Reversible in one line (`DESTRUCTIVE_ROLES` in `agent-tools.core.ts`).

**Abort on disconnect reverses part of B1.** B1 drained a tee'd copy of the stream so a
client that navigated away did not cost the operator the reply. Once tool calls entered the
picture that was the wrong trade: an abandoned run keeps up to `MAX_STEPS` of tool calls
going, so it can still *change business data* minutes after the operator walked away, and
bill them for tokens nobody reads. The drain stays — it is what guarantees `onFinish` fires
and the partial answer is persisted — but the run is now cancelled.

**Tool results are unwrapped.** MCP handlers return `{ content: [{ type: 'text', text: JSON }] }`.
Through the old client that envelope reached the model verbatim, so it read a JSON string
nested in a JSON object and the UI rendered an escaped blob. `unwrapToolResult` returns the
underlying value. B3's envelope replaces this one layer up.

**Quota is env-configured, not plan-tier.** `AGENT_DAILY_MESSAGE_LIMIT`, per operator per
business-local day. No subscription tier carries an assistant allowance today, and putting a
number in the code that billing never agreed to would be worse than no cap. Unset =
unlimited, and `/status` omits `quota` entirely.

### Deviation from the plan — the status line

FE-2.4 said "via `ai-elements/task`". `Task` is a collapsible, which is wrong for a
single transient line — it adds a chevron that does nothing. What shipped uses `Task` only
when the turn has **more than one** tool call, where a collapsible list of steps is exactly
what it is for; a single step renders as one inline line with a spinner. The tool-name
humaniser (`list-orders` → "Reading orders") is derived from the verb prefix rather than a
lookup table, because a table over 204 tools is stale within a release.

---

## Batch 3 — Tool-call UI & structured results

**Goal:** stop rendering JSON at operators. This batch needs a **backend change to enable the
frontend one** — hence the contract work up front.

**Contract frozen:** the tool-result envelope. Tools return a discriminated shape the UI can
render without guessing:

```ts
type ToolResultEnvelope =
  | { kind: 'table';  columns: {key: string; label: string; format?: 'money'|'date'|'number'}[]; rows: Record<string, unknown>[] }
  | { kind: 'record'; fields: {label: string; value: unknown; format?: string}[] }
  | { kind: 'series'; unit: 'money'|'count'; points: {t: string; v: number}[] }
  | { kind: 'text';   text: string }
  | { kind: 'raw';    data: unknown };   // fallback
```

Plus, on every approval request: `consequence: string` — a plain-language summary
("Refund ₹450 to order #1043") the UI shows above Approve/Reject.

### Backend — B3/BE

| # | Task | Files |
|---|------|-------|
| BE-3.1 | Envelope helpers + migrate the six highest-traffic tools to emit them | `mcp/tools/` (order, menu, inventory, analytics, customer, payment) |
| BE-3.2 | `consequence` string generator for every gated tool | `agent/` |
| BE-3.3 | Persist `AgentToolCall` rows — input, output, state, approver, duration. Doubles as the agent audit trail (backend audit §4.2) | `agent/agent-chat.service.ts` |
| BE-3.4 | Make `ctx.audit` failure hard for destructive calls, inside the transaction | `mcp/mcp.service.ts:292-319` |
| BE-3.5 | Fix `domainRank` substring mis-ranking (`list-purchase-orders` ranks as a core order tool) | `agent/tool-selection.ts:70-75` |

### Frontend — B3/FE

| # | Task | Files |
|---|------|-------|
| FE-3.1 | `tool-call/tool-call.svelte` — humanised header ("Looked up today's sales · 340 ms"), status, Details tab | `lib/components/assistant/tool-call/` |
| FE-3.2 | Renderer registry keyed by envelope `kind`, then by tool name for specialisations | `tool-call/renderers/index.ts` |
| FE-3.3 | Six renderers: orders table, sales summary, stock list, customer card, metric chart, `generic-table` fallback (array-of-objects → DataTable, replacing `<pre>`) | `tool-call/renderers/` |
| FE-3.4 | `approval-card.svelte` — `consequence` prominent, **Reject as the visually primary action**, consequence in the button label (UI audit §2.3) | `tool-call/` |
| FE-3.5 | Memoise serialization via `$derived`, truncate >10 KB, skip entirely while `input-streaming` (UI audit §3.1) | `tool-call.svelte` |
| FE-3.6 | Labelled + focusable raw-output regions (`aria-labelledby`, `tabindex="0"`) | same |
| FE-3.7 | Citations — link stated figures to the tool result, via `ai-elements/sources` + `inline-citation` (both installed, unused) | message component |

Charts follow the `dataviz` conventions; every chart ships its table alternative (that's what
the `table` envelope gives you for free).

### Exit criteria — ✅ **shipped 2026-07-28**

- [x] "Show me open orders" renders a table, not JSON
- [x] A 5,000-row result doesn't stall the stream — serialization is `$derived` (once per
      output, not per token), the table renders 25 rows behind a "show more", and the raw
      JSON region truncates at 10 KB
- [x] Approval card states the consequence in words; Reject is the dominant action
- [x] `AgentToolCall` rows written for every call, destructive ones with approver + timestamp
- [ ] Integration checkpoint — needs `PUBLIC_AGENT_MOCK=0` against a live stack

Verification: backend `tsc` clean, **65 suites / 819 tests**, eslint clean on changed files.
Frontend `npm run check` at the B0 baseline (21 errors / 154 warnings, all in six
pre-existing untouched files), design-token guardrail passes, eslint clean apart from the
five documented `svelte/no-navigation-without-resolve` hits.

### Decisions taken during B3

**The envelope keeps the whole row.** `columns` is a display hint over `rows`, not a
projection of them. Trimming each row to its six displayed columns would have hidden the
rest of the record from the *model* too, so "what's the phone number on that one?" would
have cost a second tool call. Same for `record.data`.

**Columns degrade rather than fail.** Each migrated tool names a `prefer` list; anything
missing is skipped and the remaining columns are derived from the data. A renamed service
field costs a column ordering, never an empty table. `deriveColumns` also hides
`phoneIndex`/`emailIndex` globally — a hash of someone's phone number rendered beside their
name reads as "this is how we store it", which is both wrong and alarming.

**Money is major units.** The v1 contract sketch said integer minor units. No service in the
codebase returns money that way — `Order.pricing.total` and `Payment.amount` are decimals in
major units, and Prisma serialises `Decimal` to a *string*. A client following v1 would have
shown every amount at 1% of its value. Corrected in contract v1.5, and the formatter parses
strings before formatting.

**Consequences travel as a data part.** `ToolApproval.consequence` was pencilled into the B0
contract and cannot work: the AI SDK's approval-request chunk has no free-text field
(`reason?: never` on the `user-approval` branch). The server writes a `data-consequence`
part keyed by `toolCallId` from inside the `toolApproval` callback, which is why the stream
is now built with `createUIMessageStream` — the generation is created *inside* `execute` so
the writer is in scope before any approval can fire.

**Consequence generation is two-layered.** Hand-written templates for the ~28 calls that can
lose money or destroy records (the same set `destructive-tools.ts` already pins), and a
generic verb+noun form for everything else. The gate is default-deny, so most calls that
pause will never have a template and the fallback has to be a real sentence. It never quotes
a phone number back: the string is persisted with the message.

**Reject is the primary action.** The default on a dialog that changes live data should be
the one that changes nothing — an operator clicking through a stream of approvals on a busy
shift lands on the safe answer, and approving is the act that requires aim. The approve
button carries the consequence ("Mark order ORD-1043 as cancelled"), not the word "Approve".

**A ranked result is a table, not a chart.** `get-peak-hours` returns the *top six* hours by
volume, so its points are neither contiguous nor in time order; drawing that as a line would
assert a trend across hours never measured next to each other. Only `get-revenue-trends`
became a `series`.

**Renderers are keyed by kind, and there are no tool-name overrides yet.** Orders, stock and
payments differ only in the columns the backend chose, so a per-domain component would be
three copies of the same table waiting to drift apart. The `BY_TOOL` hook exists so the
first genuine specialisation (a floor plan for `list-tables`, say) doesn't require rewiring
the dispatcher.

**No inline per-figure citations.** FE-3.7 sketched `inline-citation`, which needs the model
to emit citation markers — it does not. The alternative, matching numbers in the prose
against numbers in the tool output, would attach a source to a figure it cannot prove
produced it. On a surface where the figures are money, a citation that is right most of the
time is worse than none, because it converts "check this" into "this was checked". What
shipped is a message-level "Based on N lookups" strip that jumps to the call, which claims
exactly what it knows.

### BE-3.4 — how far it got

BE-3.4 asked for the destructive audit write to be **hard, inside the transaction**. The
first half is not reachable from where `ctx.audit` is called: it fires *after* the service
has committed, so throwing there announces a failure for a change that already happened and
invites a retry that refunds the customer twice.

`McpContextFactory.recordIntent` runs from the agent's execute wrapper *before* any gated
tool, deliberately not wrapped in a try — if the audit row cannot be written, the call does
not run, and since nothing has changed yet the failure is safe to retry. The row is written
as `status: 'attempted'` and `completeIntent` moves it to `completed` or `failed` with a
duration. A row left at `attempted` is an explicit, queryable statement that a
state-changing call started and its outcome was never observed, rather than something an
auditor has to infer from an absence. The post-hoc `ctx.audit` stays best-effort but logs
at **error** level rather than warn.

**Still open:** genuinely atomic with the business write. Prisma has no ambient transaction
context here, so it needs either a transaction handle threaded through all 37 feature
services or a CLS-based propagation layer (`@nestjs-cls/transactional` or equivalent)
adopted in `PrismaService`. That is an architectural change affecting every module and is
deliberately not bundled into this batch.

### PII in the transcript — fixed

**Tool outputs were persisted unencrypted in `agent_messages.parts`.** This predates B3 — B1
stores the AI SDK part array verbatim so a reloaded thread renders identically to the live
one. But a single `list-customers` call puts twenty-five decrypted phone numbers and email
addresses into a table with no encryption and no retention limit, duplicating exactly the
fields the `Customer` model protects with AES-256-GCM.

Fixed in `agent/agent-message-parts.ts`: tool `input` and `output` are encrypted in place
with the same `field-encryption` helper the `Customer` path uses, wrapped in a `{__enc: …}`
marker so the column stays valid JSON and no migration or backfill is needed. `toMessageDto`
is the single decode point; rows written before this are passed through untouched and
migrate lazily.

**Text parts are deliberately *not* encrypted.** `searchSessionIds` unnests `parts` in SQL
and matches `p->>'text'`, and ciphertext is not ILIKE-searchable — the blind-index trick the
`Customer` model uses answers exact lookups, not substring search over free text. So the
split follows what each part is for: tool payloads are bulk personal data that nothing
searches, and are encrypted; text parts are what was said, are what search exists to find,
and stay readable.

**Residual, recorded rather than pretended away:** if an operator asks about one customer by
phone, the model's prose may repeat that number and it is stored in the clear. That is a
single value the operator already had, not an export of the customer table, and removing it
would mean either encrypting the transcript (losing search) or rewriting the model's words
(losing fidelity).

`AgentToolCall` never held the payload in the first place — `output` is a summary
(`{kind, rowCount, bytes}`) and `input` is redacted by key.

**`find-customer-by-phone` wrote the searched phone number into `audit_logs.details`.**
Fixed in passing, since it was one line in a file already being changed: the row now records
the resolved customer id, which identifies the same person to anyone entitled to look,
without copying plaintext PII into a table with a longer retention than the record it
describes.

### Repo hygiene — the formatting third of the lint gate

`npm run lint` in `frontend/` is `prettier --check . && eslint . && lint:tokens`, and it has
never passed. Two separate problems, only one of which is now fixed.

**Prettier: fixed.** It failed on ~800 files. 526 were vendored registry components
(`ui/`, `ai-elements/`) and are now `.prettierignore`d — reformatting them would put a
permanent diff between us and upstream and make every future `shadcn-svelte add` land with
formatting noise on top of the real change. Storybook scaffolding is ignored on the same
grounds. The remaining 259 were formatted. `prettier --check .` now passes.

A root `.gitattributes` pins `eol=lf`. **Note it only covers the root repository** —
`frontend/` and `backend/` are nested git repos, and git attributes do not inherit across a
repo boundary, so each would need its own file to actually stop the CRLF churn that turns
one-line edits into whole-file diffs. Adding those renormalises a large number of files, so
it is left as a deliberate, separate decision rather than smuggled in here.

**ESLint: not fixed, and deliberately not attempted here.** `eslint .` reports **1,146
errors** across the frontend, all pre-existing. The vendored-directory trick that fixed
prettier does *not* apply — measured, not assumed: **1,145 of the 1,146 are in first-party
code**, and exactly one is in `ui/`, `ai-elements/` or `stories/`.

| Where | | What | |
|---|---:|---|---:|
| `src/routes/(protected)` | 710 | `@typescript-eslint/no-explicit-any` | 455 |
| `src/lib/components` | 248 | `svelte/require-each-key` | 220 |
| `src/routes/(order)` | 47 | `svelte/no-navigation-without-resolve` | 195 |
| `src/routes/(public)` | 41 | `@typescript-eslint/no-unused-vars` | 171 |
| `src/routes/order-online` | 38 | `svelte/prefer-svelte-reactivity` | 55 |
| everything else | 62 | `prefer-const` and a long tail | 50 |

Only 23 are `--fix`-able (the `prefer-const` ones). The two largest groups are not
mechanical: `no-explicit-any` needs real typing per site, and `require-each-key` changes
list reconciliation, so applying it blind can alter rendering behaviour in ways no test
here would catch. `no-navigation-without-resolve` is the debt `CLAUDE.md` already records
as not enforced.

Clearing this is its own project — probably staged by rule, starting with `no-unused-vars`
and `prefer-const` (safe), then `prefer-svelte-reactivity`, and leaving `require-each-key`
until there is E2E coverage on the lists it touches. Sweeping it inside a feature batch
would bury the batch's own diff and risk behaviour changes nobody reviewed.

So the gate as written in *Quality gates* is aspirational for `frontend/`. What B0–B3 have
actually verified, and what the next batch should keep doing, is **per-file** eslint on what
the batch touched, plus repo-wide `npm run check` and `lint:tokens` (both of which do pass,
at 21 known errors in six untouched files). Clearing the 1,146 is its own piece of work.

---

## Batch 4 — Message actions, feedback, usage

**Contract frozen:** `POST /messages/:id/feedback`, `GET /usage`, regenerate/branch semantics.

| Track | Tasks |
|-------|-------|
| **BE** | Feedback endpoint; `GET /usage` (tokens, cost, quota) for the billing surface; regenerate + branch (fork a session at a message); per-message token/cost/latency already captured in B1 |
| **FE** | `message-actions.svelte` — copy, regenerate, edit-and-resend, branch, 👍/👎; usage panel in settings; keyboard shortcuts; export/share a session |

### Exit criteria

- [x] Every assistant message has working copy / regenerate / branch / feedback
- [x] Usage numbers reconcile against `AgentUsageDaily`
- [ ] Integration checkpoint — **not run.** Needs a live backend and a business with
      `ai-assistant` enabled; verified statically instead (routes cross-checked both
      directions, `tsc`/`svelte-check` clean, 878 backend tests green).

**Decisions taken in B4**, all recorded in contract v1.6:

- **Regeneration supersedes, it does not delete.** `AgentToolCall` cascades from
  `AgentMessage`, so a hard delete would erase the record of what the assistant already
  changed in the business. New nullable `agent_messages.superseded_at` plus an index;
  `messageCount` stays monotonic because it doubles as the `seq` allocator.
- **`costMinor` is structurally `0`** and no UI presents it as money. `AiModel` persists
  `isFree` and no prices, and converting a USD list price would need an FX rate this
  platform deliberately does not carry. Wired end to end, reports what is stored. To
  populate: persist prices on `AiModel`, price each turn in `AgentUsageService.record`,
  then settle the currency question.
- **`GET /usage` defaults to the caller**; `scope=business` is owner-only and reports
  totals only, never who spent what.
- **Shortcuts are unmodified single keys** (`n`, `e`, `/`). `createShortcutHandler`
  already ignores focused fields, and Ctrl-combinations collide with the browser —
  Ctrl+Shift+N opens an incognito window and never reaches the page.

---

## Batch 5 — Beyond

Not scoped in detail; revisit after B4 ships.

| Track | Candidates |
|-------|-----------|
| **BE** | Attachment ingestion + storage; image input to vision-capable models; scheduled/proactive briefings (needs a scheduler + notification channel) |
| **FE** | Wire the existing `prompt-input/attachments` + `action-menu` pipeline; voice input; message virtualization (UI audit §3.4); saved prompts |

---

## Test coverage debt (carried across batches)

`ai/` ships three specs today, all covering pure functions. There is **zero** coverage for
`ChatService`, `McpToolsService`, `AiProviderService`, `ModelCatalogService` or
`ChatController` — and `create-payment`, `create-order` and `update-item-price` are reachable
through that untested pipeline.

Every batch adds specs for what it touches; by end of B3, `agent/` should have service-level
coverage. Use the `test-author` agent — it follows the repo's hand-built prisma/tx mock
conventions.

---

## Open decisions

Defaults are embedded above so neither track blocks. Override any of these before the batch
that consumes it:

| # | Decision | Default taken | Needed by |
|---|----------|---------------|-----------|
| 1 | Destructive-gate rollover for external API keys | Default-deny + grandfather existing keys | B0 |
| 2 | Button scale | Rebase the whole scale, add `compact` | B0 |
| 3 | Session retention on lower plans | Indefinite; revisit with pricing | B1 |
| 4 | Keep the floating panel? | Yes, bound to a real session | B1 |
| 5 | Per-business assistant rename (JAY is hardcoded) | Keep JAY for now | B2 |
| 6 | Proactive briefings | Out of scope until B5 | B5 |
