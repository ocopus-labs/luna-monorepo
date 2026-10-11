# AI assistant, assistant usage and API keys: design brief

- **Status:** proposal, 2026-10-11. This is the build spec for [PRD 15](../prd/15-ai-assistant-api-keys.md): the assistant (full page, thread, floating panel), assistant usage, the cost controls the PRD doesn't have yet, and the API-keys page with MCP. Nothing on the assistant side is built in `apps/web`. The API-keys page exists from PRD 16 and is refitted here.
  - Behaviour comes from PRD 15 (`AI-FR-01..42`). Where they disagree, the PRD wins unless a decision in §11 says otherwise.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]**. They are listed in §9 (BE-AI-NN, BE-KEY-NN) and §11.1.
  - **This brief adds one thing the PRD left out on purpose: cost control** (§7). `APP-FEATURES.md` §7 calls the assistant "the biggest variable cost" and asks for a message cap or credits. PRD 15 only knows the per-user daily env cap and `costMinor = 0`.
- **Builds on:**
  - [00-foundations.md](../prd/00-foundations.md): §4 (capability map), §6 (data fetching, `Section`), §7 (codes), §8 (idempotency), §11 (client storage), §12 (IST, `en-IN`), §13 (design system), `FND-FR-88` (a11y, reduced motion).
  - [docs/contracts/agent-api.md](../../contracts/agent-api.md) v1.6 (the wire contract; this brief doesn't restate it).
  - [settings-brief.md](settings-brief.md) §4.12 (the shipped API-keys section) and [platform-admin-brief.md](platform-admin-brief.md) §3.4, §6 (per-business plans, plan limits), pa17 (AI providers).
  - [analytics-brief.md](analytics-brief.md) (the dashboard prompt and reports header that hand a question to the assistant, `ANL-FR-43/50`).
- **Evidence:** an audit of `apps/api/src/modules/{agent,ai,mcp}`, `prisma/schema.prisma`, `packages/domain/src/{feature-registry,nav,mcp-scopes,errors,roles}.ts`, `packages/client-core/src/settings`, `packages/ui/src/icons/registry.ts` and `apps/web` on `dev` @ `6da3253b`. Findings with `file:line` are in §1 (paths relative to `apps/api/` unless they start with `packages/` or `apps/web`). The security audit is [`docs/api-audit/flows/07-ai-agent-mcp.md`](../../api-audit/flows/07-ai-agent-mcp.md) (AI-01..29); status from `FIX-LOG.md` re-checked against the code. Refero screens in §2.
- **Launch constraints:**
  - India: INR, `en-IN`, times in the business timezone (Asia/Kolkata in practice).
  - Restaurants only (restaurant, cafe, bar, food truck). Tool copy says "orders", "menu", "tables".
  - The VIEWER role is gone. ACCOUNTANT stays and has **no** assistant and **no** API-keys page.
  - The assistant is **PRO and opt-in** (`ai-assistant` feature). API keys and MCP are **ENTERPRISE** (`api` feature).
- **Rules that don't bend:**
  - **No "AI" clichés.** No sparkles, stars, magic wands, gradient orbs, shimmering borders, rainbow text, glow, "✨ Ask AI", robot avatars or typewriter flourishes. The assistant looks like the rest of the product: a page surface, type, hairlines, the business accent on the send button only. §4.1 has the full list.
  - Semantic tokens only, plus the business palette (`--primary` from `settings.palette`). No hex, no `gray-*`.
  - Solar icons via `<Icon>`, never Lucide.
  - `packages/ui` primitives only (our Bits UI library, the repo's shadcn equivalent): `Button`, `IconButton`, `Textarea`, `Field.*`, `Checkbox`, `Switch`, `Dialog`, `AlertDialog`/`ConfirmDialog`, `Sheet`, `Popover`, `DropdownMenu`, `Tooltip`, `Skeleton`, `EmptyState`, `ErrorState`, `Alert`, `CopyButton`, `Kbd`, `Progress`, `DataTable`, `StatStrip`, `SegmentedControl`. New primitives go into `packages/ui` with a story, a unit test and an axe test (§5.0).
  - **Minimal cards.** Messages aren't cards. Tool activity is divided rows. Session lists are rows. Key lists are rows. The **only** boxed objects are: the approval card (a discrete decision), the composer (an input surface), dialogs and sheets.
  - **Same role rules as the app.** The assistant can never show or do what the user can't do in the UI. **STAFF never see money aggregates** (sales, revenue, payment ledgers, cash-drawer totals, costs, margins), not in an answer, a tool card or the usage page.
  - **Every write the assistant proposes needs explicit confirmation.** The server's gate is default-deny (every non-allowlisted mutation pauses). The UI never auto-approves, never offers "always allow" and never batches approvals into one click.
  - **Transcripts are encrypted at rest** with today's `agent-message-parts` semantics (tool `input`/`output` encrypted, text parts readable for search). The client never stores transcript content.
  - **API keys:** the secret is shown once, every key is scoped, every key is revocable, and every create, rotate and revoke is audited.
  - Light and dark on every screen. WCAG 2.2 AA. Targets ≥ 44 px. `prefers-reduced-motion` honoured.

The assistant exists to save an owner or manager a trip through three screens: "what sold yesterday", "which items are low", "cancel ORD-1043". It earns trust by being boringly exact: it says which tools it used, it never acts without a yes, and it stops politely when the business has used its allowance. It is a paid feature with a real cost per message, so the allowance is a first-class part of the design, not an error state.

---

## 1. Current state and gaps

### 1.1 What exists on `dev` (6da3253b)

| Piece | Where | State |
|---|---|---|
| Agent API | `src/modules/agent/agent.controller.ts` (`business/:businessId/agent`, class-level `@RequireBusinessFeature('ai-assistant')` L103-105) | Built: `status` (L119), sessions CRUD, `branch`, `messages/:id/feedback`, `usage` (L294), `sessions/:id/chat` (L329). `AGENT_ROLES` (L58-64) = SA, FO, OWNER, MANAGER, STAFF; local to the API, not in `packages/domain`. |
| Readiness | `agent.controller.ts` status | `{ready:false, code: NO_PROVIDER/NO_APPROVAL_SECRET/NO_TOOLS}` or `{ready:true, toolCount, providers, defaultProviderSlug, locale, quota?}`. **No grace flag**: in grace, write tools just aren't registered (`mcp/tools/index.ts` L102-138), so `toolCount` drops silently. **No consent field.** |
| Chat | `agent-chat.service.ts` | Server-owned history. Body `{message?:{role,parts:unknown[]}, regenerateFromMessageId?, providerSlug?}` (`dto/chat.dto.ts`); **`parts` unvalidated (AI-14)**. Quota check (L147) before provider resolve and persist (L181). `MAX_STEPS` 12, `DIRECT_TOOL_LIMIT` 48 plus `search_tools`/`invoke_tool`; **`invoke_tool` skips the inner tool's schema (AI-05)**. Client disconnect aborts but the partial turn is persisted and metered (L230-235). |
| Approval gate | `mcp/destructive-tools.ts` `requiresApproval` L229-238 | Default-deny: 19 `DESTRUCTIVE_TOOL_CASES` (L21-110) always pause; read prefixes (`list-`, `get-`, …, L150) and `global-search` pass; a 15-tool `SAFE_MUTATION_ALLOWLIST` (L187-205) passes; everything else pauses. HMAC signature with `AI_TOOL_APPROVAL_SECRET` (≥ 32 chars, `tool-approval-secret.ts`). `recordIntent` writes an `AuditLog` row before a gated tool runs and refuses to run if that write fails (`agent-tools.service.ts` L213-220). |
| Consequence text | `approvalFor` L328-373, `consequence.ts` | `data-consequence {toolCallId, toolName, text, severity}` part, persisted with the message, never quotes PII (contract §6). |
| **Resume once (AI-06)** | `buildConversation` L405-429, `onEnd` L281-295 | **Not fixed.** The answer is merged into the stored turn but only re-persisted at stream end, so two concurrent continuations both see `approval-requested` and **both run the tool**. A late replay gets a fresh model run, not a 409. |
| **Approval integrity (AI-07)** | `agent-history.ts` `mergeApprovalResponses` L109-151 | **Not fixed.** Checks state, `toolCallId` and deep-equal input, then **returns the client's whole part** (L147), so a client can still forge `output-available`. |
| Quota | `agent-usage.service.ts` L25, L81-92 | Env `AGENT_DAILY_MESSAGE_LIMIT` only; unset = unlimited, `quota` omitted. **Per user per business per business-local day, messages only.** Check-then-record race (record after stream, L143). Auto-titles unmetered. No plan carries an AI allowance. |
| Usage | `GET usage?from&to&scope` | `{scope, from, to, totals{messages,tokens,costMinor,currency}, daily[], quota?}`; `scope=business` for SA/FO/OWNER only (else 403 `FORBIDDEN`, L301-312); ≤ 366 days (`INVALID_RANGE`). **`costMinor` always 0** (L183-189). |
| Providers | `ai/provider-registry.ts`, `resolveModel` L640-678 | groq, cerebras, openrouter via Cloudflare AI Gateway. Keys are env vars only. `AiModel` has `isFree`, no prices. **New free models arrive enabled (AI-11).** |
| Tools | `mcp/tools/*.tools.ts` (~204), `deriveAgentAccess` L84-113 | Feature scopes minus disabled features, read-only scopes in grace, per-tool effective-permission checks. `destructive` scope only for SA/FO/OWNER/MANAGER (`DESTRUCTIVE_ROLES` L48-53), so STAFF never get the 19 destructive tools; `create-payment` etc. need permissions STAFF lack. `create-order`/`add-order-items` broken (AI-20). **No test asserts the STAFF tool set shows no money aggregates** (analytics, finance, cash-drawer tools are permission-gated, but the rule isn't pinned). |
| Transcript encryption | `agent/agent-message-parts.ts` | Tool-part `input`/`output` (`ENCRYPTED_FIELDS` L55) replaced by `{__enc}` via `encryptJsonField` (AES-256-GCM, `FIELD_ENCRYPTION_KEY`, `iv:tag:ct`, `src/lib/crypto/field-encryption.ts`). Production throws without a key (L91-96). Decrypt failure renders "This result could not be decrypted." (L154-160). **Plaintext:** text, reasoning, `data-consequence`, **`errorText` (AI-24)**. Search: titles + text parts by ILIKE (`agent-session.service.ts` ~L217-245). `agent_tool_calls` keeps redacted input and an output summary only. |
| Consent | `schema.prisma` L181-197 `ConsentRecord` | Generic, user-level, no business. **BE-new-AI-03 (disclosure consent per user per business) doesn't exist** and is PRD 15's release blocker. |
| Usage model | `AgentUsageDaily` L2933 | Unique (business, user, date); messages, prompt/completion tokens, `costMinor`, `currency`. **No allowance, credit or pack model.** |
| Admin AI | `ai/ai-admin.controller.ts`, `apps/web/src/routes/(protected)/admin/ai/+page.svelte` | SA + 2FA, audited: providers enable/test, models enable/sync. **No pricing, no platform AI usage or cost view** (`admin-metrics` has nothing for AI). |
| API keys API | `mcp/api-key.controller.ts` (`business/:businessId/api-keys`), `api-key.service.ts` | `POST`, `GET` (`@AllowInactiveBusiness`), `GET grantable`, `DELETE :id` (`@AllowInactiveBusiness`), `POST :id/rotate`; all `@BusinessRoles(SA,FO,OWNER,MANAGER)` (L29-34, GET L72-74 — **BE-new-AI-02 is done**, FIX-LOG is stale). Plan gate `api`, 60 s cache (L37-41, L129-150), re-checked on every MCP call. Ceiling = effective permissions (L157-186); `destructive` owners only (L96-100). Cap 5 counting `isActive` (expired still count, **AI-19**); cap and ceiling refusals are **codeless 400 strings**. Secret `pos_k_` + 32 hex, SHA-256 (L206-207); `keyPrefix` = first 12 chars, 24 bits, `@unique` (**AI-18**). Rotate not atomic, copies a past `expiresAt` (**AI-17**). **No audit log on create/rotate/revoke. No `inactiveReason` (BE-new-AI-04). No labels endpoint (BE-new-AI-05).** `API_KEY_ROLE_REQUIRED` unreachable (the guard's `ROLE_REQUIRED` fires first; BE-31). |
| MCP | `mcp/mcp.controller.ts`, `mcp.service.ts` | `/api/v1/mcp` Streamable HTTP; `Bearer pos_k_…`; `@AllowAnonymous` + `@SkipThrottle`, so **bad keys hit the DB unthrottled (AI-16)**; sessions in process memory, 30 min, **unbounded per key (AI-15/27)**; `TenantContext` (AI-09 fixed); grace = read-only proxy; per-key 60/min (`-32029`). **No human approval on MCP; ~50 mutations need no `destructive` scope (AI-08).** |
| Domain | `packages/domain/src/feature-registry.ts` L247-265, `nav.ts` L92-100, `mcp-scopes.ts`, `errors.ts` L1251-1305 | `ai-assistant` PRO, icon **`Sparkles`**; `api` ENTERPRISE. Nav `assistant` → `biz('agent/sessions')`. 30 scopes + `destructive`, `SCOPE_FEATURES`, `graceReadOnlyScopes`. Assistant codes registered. |
| Web: API keys | `apps/web/src/routes/(protected)/[business]/[slug]/settings/api-keys/+page.svelte` (261 lines), `lib/settings/api-keys/{CreateKeyDialog,KeyReveal}.svelte`, `labels.ts` | Built under PRD 16 (#66/#67): list (live / revoked blocks), create dialog from `grantable`, reveal once, rotate/revoke confirms, MCP URL with copy, upgrade note. Scope labels **client-side** (`labels.ts`); `ApiKeyRow` (`packages/client-core/src/settings/model.ts` L517) has no `inactiveReason`; `MAX = 5` literal (L33). |
| Web: assistant | — | **Missing**: no `assistant` routes, no `settings/assistant-usage`, no `@ai-sdk/*` dependency, no chat primitives in `packages/ui`, no client-core agent store or transport. Icon registry has `assistant: 'stars'` (L148) — the cliché this brief removes — and no thumbs up/down or code icon. |

### 1.2 Gaps

1. **P0 safety on the server:** an approved write can run twice (AI-06) and a client can forge a tool result (AI-07). The UI's "send once" (AI-FR-21) narrows this but can't close it; the server must. `invoke_tool` skips schema validation (AI-05).
2. **P0 release blocker:** no server consent record, so AI-FR-28 keeps send disabled forever.
3. **P0 cost:** no business-level allowance. A Pro business with 15 staff and no env cap is unbounded; with the env cap, the limit is per user and identical for every plan. The check-then-record race lets a burst overshoot.
4. **Role parity isn't pinned:** nothing proves STAFF tools can't surface money aggregates.
5. **Plaintext leftovers:** `errorText` (AI-24) can echo tool input (a phone number, a name).
6. **Grace is invisible:** the composer can't be disabled before the first refused write.
7. **API keys:** no audit, codeless 400s, expired keys hold slots, rotate isn't atomic, weak display prefix, no `inactiveReason`, labels hardcoded on the client.
8. **MCP:** unthrottled auth failures, unbounded sessions, mutations without a write scope.
9. **Platform:** no model prices, so no one at the platform can see what the assistant costs.
10. **Web:** the whole assistant surface, its primitives and its store.

---

## 2. Research

Refero screens opened and studied (images, not listings), 2026-10-11.

| Source | Took | Left |
|---|---|---|
| Shopify Sidekick in admin (`68cb6518-2188-45dc-90e2-2c849b546d8c`, flow 5426; also `bc973f32-…`, `bfd9cefa-…`) | **The docked right panel** beside a live admin page: question in a muted bubble right, answer as plain text left, a single "source" row linking to the report it used, thumbs under the answer, follow-up chips, "Ask anything…" composer pinned at the bottom. Panel header: title, new-chat, expand, close | Its purple suggestion chips and branded glyph (we use outline chips in foreground and no mascot) |
| Meta AI steps drawer (`cfabfb60-e991-4ba6-9772-a6686fbe3e40`) | **Tool activity as a vertical step list**: one line per step ("Searching local events", "Opening …"), past steps as a hairline timeline, the live step last with a spinner; the thread shows a single collapsed line "Checking local free events ›" | The always-open right drawer (ours expands inline, collapsed by default) and source favicons |
| Cofounder chat with tool timeline and auto-approve toggle (`c1e8e9a2-fd7a-4ad9-a99c-51c66a78439b`) | The timeline of tool calls ending in "Completed", then a plain bulleted summary of what was done | **The "auto-approve (dangerous)" toggle** in the composer. That's exactly what we refuse: every write asks |
| Cycle verify AI suggestion (`c1c2e9c3-86b5-4689-b61d-bec0da43a0e9`) | Human verification of an AI-proposed change with the proposal shown verbatim and Discard as an equal choice | A modal for it (ours is inline in the thread, so the context stays visible) |
| Claude usage limit (`60eb02a6-35ce-43a7-a9db-d92694142e93`, `4d366989-…`) | **The limit state lives in the composer's place**: "You are out of free messages until 3 AM" with the reset time, plus one action | A toast duplicating it; an upgrade button for a user who can't pay (ours shows the upgrade only to the owner) |
| Cofounder usage dashboard (`399ce73a-cd7d-47a5-a9e0-5f9e8896900b`) | "250 used / 3,981 total (3,731 remaining)", period dates, a thin bar and "6.3% used" — the allowance stated in numbers first, the bar second | Card per figure (ours is one `StatStrip` and one bar) |
| Cartesia usage (`2c4af944-0a85-4987-ac74-fafa922fa9c3`) | Daily usage bars with a date range and a per-key filter | Dark capability cards |
| n8n trial strip over chat (`79a81880-0053-465b-b6d0-5308700316ed`) | A slim usage strip above the thread when the trial matters, gone otherwise | A permanent upgrade banner |
| OpenAI create key (`8edc5c9b-50e5-43d8-b294-5c64092a3b91`), revoke (`45bbb3bc-ac45-4d4d-ba8b-6114b323b583`) | Key table with **Created by** and **Permissions** columns; create dialog with name and permission level (All / Restricted / Read only); the revoke confirm shows the masked key (`sk-…nYcA`) and states that requests using it will be rejected immediately | The green brand button and the edit pencil per row |
| Linear create API key (`5f7214f7-e4f5-4e9e-8c18-2fce39998fd3`) | "When using the API key all actions are attributed to you"; "Only enable the minimum permissions required"; a preset (Full access / Only select permissions…) before the long list | "Full access" as the default (ours defaults to read-only) |
| Steel key created (`764f128f-8c6c-4d9b-bfc4-557f7926a4fa`) | **Reveal-once dialog**: "Please keep this key as you will not be able to see it again", masked field with Show key, Copy as the primary, Close secondary | — |
| Vercel tokens (`afdf07c3-a375-4872-957b-51f50f32e39d`, create `abd522f2-c959-45ec-8e35-23ca7256b4b2`) | Dense table: name, scope, last active; "These tokens allow other apps to control your account. Be careful!" in one sentence above it; expiration chosen at creation | Bulk delete checkboxes |
| Mapbox tokens (`249739a0-c0d8-4825-8e00-e00c75d886ab`, create `b5282c5e-f458-48ef-a6bb-033bc886c92e`) | Scope checkboxes grouped into public/secret; a warning that a secret token must be copied now | Two token kinds |
| Enode regenerate (`850a9864-9559-4998-8ec0-145da0e55768`) | Type the name to confirm an irreversible secret regeneration | Typed confirmation for routine rotation (we use it only for revoking a key with `destructive`) |

Searched and not used: Notion AI, Intercom Fin and Linear's in-product agent returned no in-product panel screens in Refero; Stripe's assistant isn't indexed. Shopify Sidekick covers the docked-panel pattern.

### 2.1 What we draw from it
- A docked panel beside the live page (Sidekick) and a full page with the same thread, one store behind both.
- Answers as plain text on the surface; the user's turn in a quiet muted bubble.
- Tool activity as collapsed one-line steps that expand into a hairline timeline (Meta AI, Cofounder), each step naming the tool in plain words.
- Writes as an inline decision card in the thread with the consequence verbatim.
- The allowance stated as numbers with a reset time; the limit replaces the composer (Claude, Cofounder).
- Keys: one table with created-by, scopes, last used, expiry; reveal once with Copy primary; revoke confirm with the masked key and the immediate effect.

### 2.2 What we're avoiding
- Sparkle/star icons, gradient "AI" accents, an animated orb, a mascot, "Ask AI ✨" buttons.
- **Any auto-approve setting** (Cofounder's toggle) and any "Approve all".
- An upgrade button shown to someone who can't buy (staff, managers).
- Full-access-by-default keys (Linear's preset). Ours preselect nothing; the template chips offer "Read only" first.
- Showing an AI cost in rupees before we price it honestly (`costMinor` is 0).
- Toasts as the only carrier of a limit or error.

---

## 3. Scope

| Area | Screens | Phase |
|---|---|---|
| Assistant full page | ai01 home · ai02 thread · ai03 tool activity · ai04 approval card · ai05 disclosure · ai07 sessions list · ai08 blocked/role/plan states | A |
| Floating panel and hand-off | ai06 panel (desktop docked, mobile sheet) · dashboard/reports hand-off (`AI-FR-42`) | B |
| Allowance and usage | ai09 allowance in the composer · ai10 `settings/assistant-usage` · ai16 Settings › Features › Assistant (owner controls) | B |
| API keys and MCP | ai11 list · ai12 create · ai13 reveal once · ai14 rotate/revoke · ai15 role/plan/suspended states · MCP connect block | C |
| Platform cost view | AI usage and cost on the admin AI page (extends pa17) | D |

**Out:** AI order creation (AI-20; the tools are removed from the set, BE-AI-15), voice input, file attachments, image output, model picker for STAFF, sharing a session with another user, transcript export to anyone but its owner, credit packs checkout (D: modelled and shown, purchase deferred unless the user confirms §11 D9), a public developer portal.

---

## 4. Visual direction

### 4.1 Identity without the clichés
- **Name:** "Assistant". Not "AI", not "Copilot", not a persona name. The nav label is "Assistant"; the page title is "Assistant"; the panel header is "Assistant".
- **Icon:** replace `assistant: 'stars'` in `packages/ui/src/icons/registry.ts` with Solar **`chat-round-dots`** (linear in nav, duotone in the empty state). Change `feature-registry.ts`'s `icon: 'Sparkles'` to the registry name `assistant` (BE-AI-17). `surprise: 'magic-stick'` is never used by assistant UI.
- **Colour:** the business accent appears on the **send button** and the focus ring, nowhere else. Status colours (`warning`, `destructive`, `success`) only for the allowance, approvals and errors, always with a word beside them.
- **Type:** answers in the body size (15/24 desktop, 16/24 mobile), max measure 68ch. Tables inside answers use the app's `DataTable` dense variant. Numbers tabular.
- **Motion:** streaming text appears as it arrives with no fade; a 2 px caret at the end while streaming (static, not blinking, under reduced motion); the live tool step uses `Spinner` (replaced by "…" text under reduced motion). No skeleton shimmer for a streaming answer. Panel open/close: 160 ms slide (instant under reduced motion).
- **No avatar for the assistant.** The user's turn has no avatar either; the bubble is enough.
- **Copy voice:** plain, short, specific. "I'll cancel order ORD-1043." not "Sure! I'd be happy to help ✨".

### 4.2 Layout
- **1280 (full page):** app shell sidebar · sessions column 280 px (search, New, list) · thread column centred at 760 px max with the composer pinned to the bottom of the column. No right drawer; tool details expand inline.
- **1280 (panel):** docked right, 400 px, pushes the page (no overlay) on ≥ 1280; overlays as a non-modal region at 1024–1279. Header 48 px: "Assistant" + session title (truncated) · New chat `IconButton` · Open full page `IconButton` · Close `IconButton`.
  - *Built (phase B):* docked from **1440**, overlay at 1024–1439. Pages lay out on viewport breakpoints, and pushing at 1280 left them about 490 px wide under a desktop layout (the dashboard's figures overlapped). The launcher is the sidebar's Assistant item (a modified click still opens the full page), the 44 px top-bar button below `md`, and the More sheet item.
- **375:** full page = sessions list as its own screen (`/assistant`), the thread as a push screen (`/assistant/[id]`) with a back arrow; the composer sticks above the bottom nav and the keyboard. The panel becomes a full-height `Sheet` (modal, focus-trapped, `AI-FR-06`). The launcher is the "Assistant" item in the More sheet and a 44 px `IconButton` in the top bar — **no floating action bubble** over POS or KDS.
- The launcher is **not mounted** on `/pos`, KDS, the hall board or `/display` (busy touch surfaces where a stray tap costs money). [PRD] AI-FR-06 says "every business page"; this narrows it (D17).

---

## 5. Screens

### 5.0 New `packages/ui` primitives

| Primitive | What | Notes |
|---|---|---|
| `Composer` | Auto-growing `Textarea` (1–8 lines) in a bordered surface; send `IconButton` (primary) that becomes Stop while streaming; a slot above for the allowance line; Enter sends, Shift+Enter newline (desktop), button-only on touch | Disabled states take a reason text that replaces the placeholder and is read by screen readers |
| `MessageText` | Renders assistant markdown subset (paragraphs, lists, bold, inline code, tables via `DataTable`, links internal only) with a streaming caret | No raw HTML; links outside the app origin render as text |
| `ToolSteps` | Collapsed one-line summary ("Used 3 tools · Orders, Menu") that expands to a hairline timeline of steps, each: plain-language label, state word, duration; result envelope below a finished step | States: `running`, `done`, `failed`, `refused`, `waiting for you` |
| `ApprovalCard` | The one boxed object in the thread (border, `card` surface, 12 px radius): consequence text, details disclosure (the redacted input as label/value rows), two buttons | §5.4 |
| `EnvelopeView` | `table` / `record` / `series` / `text` / `raw` renderers from contract §6, money via `formatMoney(locale)` | `series` always ships its table toggle |
| `UsageMeter` | "412 of 1,000 messages this month" + thin `Progress` + reset line | §7.4 |

Icons to add to the registry: `thumb-up` (Solar `like`), `thumb-down` (`dislike`), `code` (`code`), `chat-round-dots` (used by `assistant`).

### 5.1 ai01 Assistant home (`/[business]/[slug]/assistant`)
- **Ready, no sessions:** centred in the thread column: `assistant` icon duotone 32 px, "Ask about your orders, menu, stock and team.", then 4 suggestion chips (outline `Button size=sm`) chosen **by role and enabled features** from a fixed list (e.g. OWNER/MANAGER: "How did yesterday compare to last Tuesday?", "Which items are running low?"; STAFF: "Which tables are waiting for bills?", "What's on order ORD-1043?" — never a money question for STAFF). Composer below. One line under the composer: "Assistant can make mistakes. It always asks before changing anything." (`text-muted-foreground`, 13 px).
- **Ready, with sessions:** the same, sessions column populated (§5.7).
- **Checking:** composer `Skeleton` and three chip skeletons (`AI-FR-02`); sessions column row skeletons.
- **First use:** the disclosure (§5.5) sits above the composer; chips and send disabled until acknowledged.

### 5.2 ai02 Thread (`/assistant/[sessionId]`)
- **User turn:** right-aligned `bg-muted` bubble, 12 px radius, max 80 %, time on hover/focus (business timezone).
- **Assistant turn:** left, no bubble. Order inside a turn: `ToolSteps` summary (if any tools), `MessageText`, envelopes (if any), approval cards (if any), then the actions row.
- **Actions row** (hidden while streaming, `AI-FR-16`): Copy, Regenerate, Edit (on the user turn), Branch, thumbs up/down (`IconButton`s with tooltips; a rated thumb shows `aria-pressed`, clicking it again does nothing), "Used: Orders, Menu" text link opening the steps. Tokens and latency in a `Tooltip` on a small "Details" text (`AI-FR-18`; no money).
- **Streaming:** the caret; Stop replaces Send; the live tool step shows "Looking up today's orders…" with a spinner. `aria-live="polite"` announces "Answer ready" at the end, not tokens. Scroll follows only if the user is at the bottom; otherwise a "Jump to latest" pill.
- **Load earlier:** a text button at the top (`AI-FR-12`), disabled while a turn is in flight.
- **Stopped by user:** the partial answer stays with a muted "Stopped" line. It counted towards the allowance (the server meters it); the line says so only when the allowance is ≤ 20 % left.

### 5.3 ai03 Tool activity
- Summary line: `chevron-right` + "Used 3 tools" + the resource labels (from `getResourceLabel`, restaurant vocabulary). Expand → timeline rows: label (e.g. "Read today's orders"), state word, time. Failed: `destructive` word "Failed" + the server error text. Refused by role: "Not allowed for your role" (`NO_TOOLS`/permission refusal surfaced in the step). A tool removed by grace: "Paused while billing is overdue".
- Result envelopes render under the step **and** under the answer when the model refers to them; money via `locale`, major units (contract §6). A `series` shows a line chart with a "Show table" toggle.
- Decrypt failure (`{error:'This result could not be decrypted.'}`): the step shows "This result can't be shown" with no detail.

### 5.4 ai04 Approval card (awaiting confirmation)
- **Content:** heading = the server's consequence text (`data-consequence.text`), e.g. "Cancel order ORD-1043 (₹1,240, table 6)". Below, a `Details` disclosure with the tool's redacted input as label/value rows. For `severity: 'high'`: a one-line `warning`-soft note "This can't be undone." and the approve button in the `destructive` variant.
- **Buttons:** **"Don't do it"** (secondary, first in DOM and first focused, `AI-FR-20`) and the approve button labelled with the action ("Cancel order ORD-1043"; fallback "Run <tool label>"). Never "Yes"/"OK"/"Approve". No keyboard shortcut approves; Enter on the card does nothing.
- **States:**
  - awaiting: border `border`, both enabled.
  - sending: both disabled, "Sending…" text, `aria-busy` (`AI-FR-21`).
  - approved & running: card collapses to a row "You approved · 14:32 · Running…".
  - done: "You approved · 14:32 · Done" + the result.
  - declined: "You declined · 14:32". The model's follow-up text continues below.
  - failed after approval: "You approved · 14:32 · Failed: <server error>". No retry button; the user asks again (a retry is a new approval).
  - no longer pending (`NOTHING_TO_RESUME`, or answered on another device): "This was already answered" and the thread re-reads (`AI-FR-22`).
  - not answerable (branched copy, superseded turn): greyed row "Not answered in this copy".
- Two approvals in one turn: two cards, each answered separately; the continuation goes once both are answered (PRD §9.1). A "2 actions waiting for you" line above the composer, which is disabled with "Answer the actions above first".
- **No "approve all", no "always allow", no timer.** An unanswered approval stays pending; leaving the page doesn't answer it.

### 5.5 ai05 Disclosure (first use per user per business)
- Inline block above the composer (not a modal), hairline top border: heading "Before you start"; body: "Your questions and the business and customer data the assistant reads to answer them are sent to <provider labels from status> to generate replies. Conversations are stored encrypted and kept for <retention>. The assistant follows your role's permissions and asks before changing anything." Link "How the assistant handles data" (help page). `Checkbox` "I understand" and Button "Start using the assistant" (disabled until checked).
- States: writing (button busy), failed ("Couldn't save. Try again." inline, send stays disabled, `AI-FR-28`), done (block disappears, focus moves to the composer).
- If the provider list changes or the disclosure version bumps (BE-AI-03 `version`), the block returns once.
- Same text on Assistant usage and Settings › Features (read-only there, with "Acknowledged on 11 Oct 2026").

### 5.6 ai06 Floating panel
- Desktop docked (§4.2) / mobile `Sheet`. Shows the current session or a fresh one. Shares the client-core `agent` store with the full page: open the full page mid-stream and the stream continues in place (`AI-FR-05`).
- Header: title · New chat · Open full page · Close. Escape closes, focus returns to the launcher (`AI-FR-06`). Draft kept across navigation.
- The panel doesn't show the sessions list; "Open full page" for that.
- Hand-off (`AI-FR-42`): the dashboard prompt and the reports header write the question to the store and open the panel; one session create + one chat POST; if consent, allowance or grace blocks, the text waits in the composer.

### 5.7 ai07 Sessions list
- Search (debounced 250 ms, `/` focuses), "Archived" `Switch`, rows: title, relative time, pin icon if pinned. Row `DropdownMenu`: Rename, Pin/Unpin, Branch from here is in the thread only, Export (Markdown, business timezone), Archive/Restore, Delete (`ConfirmDialog`: "Delete this conversation? The record of actions it took stays in the audit log."). Shortcuts `n`, `e`, `/` outside editable elements (`AI-FR-10`).
- Empty: "No conversations yet". Search empty: "No conversations match 'x'". Archived empty: "Nothing archived".
- Error: `ErrorState` + Retry (never an empty list).

### 5.8 ai08 Blocked, refused and failure states (all in place of the composer or the thread body)

| State | Trigger | Copy and action |
|---|---|---|
| Role refused (no entry) | ACCOUNTANT, or codeless 403 / `ROLE_REQUIRED` | Full-page `EmptyState`: "The assistant isn't available for your role." No launcher, no nav entry, no `/agent/status` call (`AI-FR-01`) |
| Refused by role mid-answer | the model wanted a tool the role lacks | In-thread step "Not allowed for your role" and the model's reply explaining it; no card |
| `NO_TOOLS` | role has no usable tools | "Your role has no assistant tools. Ask the owner to adjust your permissions." |
| `FEATURE_DISABLED` | owner hasn't switched it on | Owner: "The assistant is off for <business>." + Button "Turn on in Features". Others: "The assistant is off. Ask the owner to turn it on." |
| `PLAN_FEATURE_REQUIRED` | below Pro | Owner: "The assistant is part of Pro." + "See plans" (billing). Others: "Available on Pro. Ask the owner." |
| Grace read-only | status `writes:'grace_readonly'` (BE-AI-04) or a `FEATURE_GRACE_READONLY` | Composer stays usable for questions; line above it: "Billing is overdue, so the assistant can only read. Changes are paused." Owner gets "Update billing". |
| Provider down | `NO_PROVIDER` (503) or a provider error frame | "The assistant can't reach its AI service right now. Your conversation is saved." + Retry; status re-read with backoff 10 s → 60 s. A mid-stream drop keeps the partial text with "Interrupted" and Regenerate. |
| `NO_APPROVAL_SECRET` | deployment fault | "The assistant isn't set up yet. An administrator has to finish setup." (support email) |
| `RATE_LIMITED` | 429 + `Retry-After` | Composer line "Too many messages at once. Try again in 12 s" counting down, then re-enabled |
| Allowance reached | §7 | §7.4 |
| `SESSION_NOT_FOUND` | foreign/deleted id | "This conversation was deleted or belongs to someone else." + "Back to conversations" |
| Hydrate error | any other load failure | `ErrorState` + Retry within the 00 §6 timeout; never a spinner |
| Offline | `navigator.onLine` false / socket-less fetch fails | Composer disabled "You're offline"; after reconnect a dropped stream re-reads the session (no resend) |
| `TURN_TOO_LARGE` | BE-AI-07 per-turn ceiling hit | "That question needed too much work in one go. Try a narrower range or one item at a time." The partial answer stays |
| Unknown | anything else | "Something went wrong. Your conversation is saved." + Retry, with the code in small text for support |

### 5.9 ai09 Allowance in the composer — see §7.4.

### 5.10 ai10 Assistant usage (`/settings/assistant-usage`)
- Roles: `AGENT_ROLES`; feature-disabled and role-forbidden separate (`AI-FR-25`).
- Header: "Assistant usage" + date range (`PeriodStepper`, default this allowance period, ≤ 366 days, business-local dates, kept in the URL).
- **Owner/FO/SA:** `SegmentedControl` "This business / Just me" (`AI-FR-26`). Business view: `UsageMeter` for the business allowance (§7.4), `StatStrip` (Messages, Tokens, Active people — count only, never names, contract §5), daily bars (missing days drawn as 0), packs balance if any (D9).
- **Manager/Staff:** "Just me" only: their own messages and tokens, their daily limit if set ("You've sent 23 of 100 today"), and the business allowance as a **percentage only** for MANAGER ("Business allowance: 41 % used this month") and **not at all** for STAFF (D6). No money anywhere on this page (`AI-FR-18/26`).
- Toggle failure (403): previous data stays, inline error.
- Disclosure text (read-only) at the bottom.

### 5.11 ai16 Settings › Features › Assistant (owner)
A section on the existing Features page, label/description rows with dividers:
- **Assistant** `Switch` (exists via feature toggle).
- **Monthly allowance** (read-only): "1,000 messages a month on Pro · resets 1 Nov" + "Assistant usage" link.
- **Daily limit per person** `NumberInput` (blank = no extra limit; default 100), "Stops one person using the whole month's allowance" (BE-AI-06).
- **Who can use it** — checkboxes for Manager and Staff (Owner always). Default both on. (Narrows `AGENT_ROLES` per business; BE-AI-06.)
- **Providers** (shown only when AI-11/BE-AI-10 lands): list of enabled providers with a per-business opt-out `Switch` each (`AI-FR-30`).
- **Disclosure**: the text and who has acknowledged it ("4 of 6 people").

### 5.12 ai11 API keys list (`/settings/api-keys`, refit)
- Roles SA/FO/OWNER/MANAGER only (already); STAFF/ACCOUNTANT get the role state and no request (`AI-FR-31`).
- Intro (one paragraph, Vercel/Linear): "Keys let other software and AI tools act on <business> through the API and MCP. Actions are recorded as the person who created the key. Give each key only what it needs."
- Count line: Owner "3 of 5 keys"; Manager "Your keys: 2" (`AI-FR-35`). Max from the server (BE-KEY-03 returns `limit`), not the `MAX = 5` literal.
- **Table** (`DataTable`, rows not cards): Name · Key (`pos_k_ab12…` display prefix, BE-KEY-06) · Access (scope summary: "Read only · Orders, Menu" or "Read and write · 6 areas" + "Includes destructive actions" in `warning` text) · Created by (owners only, `AI-FR-36`) · Last used (relative, "Never") · Expires ("in 82 days", `warning` under 7 days, "Expired" `destructive`) · row menu: Rotate (own active keys only), Revoke.
- **Inactive** block below (hairline heading "Inactive"): reason from `inactiveReason` (`AI-FR-39`): Revoked by <name> on <date> · "The person who created it left the business" · "Your plan no longer includes API access" · "The business is suspended" · "Expired" · fallback "Inactive". Kept 90 days, then hidden (D15).
- **Lifecycle notes** (`AI-FR-39`): a `Details` disclosure "When does a key stop working?" with the four reasons, scopes dropped for disabled features, grace = read-only.
- **Connect an AI tool (MCP)** section: MCP URL with Copy, then a `SegmentedControl` (Claude Desktop · Cursor · Other) showing a config snippet with `<YOUR_KEY>` as a placeholder; the real key appears in snippets **only** inside the reveal dialog (§5.14).
- **Activity** (P2, BE-KEY-12): "Recent key activity" — last 20 audit rows (created/rotated/revoked by whom, when) with a link to the business audit log.
- Empty: `EmptyState` "No keys yet" + Create (if allowed). Loading: row skeletons. Error: `ErrorState` + Retry (`AI-FR-41`).

### 5.13 ai12 Create key (`Dialog`, 560 px; full-screen `Sheet` at 375)
- **Name** (`Field`, 1–100). **Access** `SegmentedControl`: "Read only" (default) · "Read and write" · "Custom". Read only preselects every grantable read permission; read and write adds writes; neither ever adds `destructive`.
- **Areas**: checkboxes per scope from `grantable.scopes` grouped by the labels endpoint (BE-KEY-10; `packages/domain` fallback), each with its permissions in a nested disclosure under Custom. "Select all" excludes `destructive` (`AI-FR-33`).
- **Destructive actions** (owners only, only if `grantable` has it): a separate `Checkbox` below a hairline, `destructive` text: "Allow this key to delete, refund and cancel. Use only for software you control."
- **Expiry** `NativeSelect`: 30 days · 90 days (default) · 1 year · Custom date (future, business timezone). "No expiry" is not offered (D13).
- Footer: Cancel · "Create key". Refusals by code (BE-KEY-03): limit reached → inline `Alert` "This business already has 5 active keys. Revoke one first."; ceiling → "You can't grant: <labels>" listing the refused items.
- `grantable` failed → Create disabled with Retry; zero grantable → "You have no permissions you can give a key".

### 5.14 ai13 Reveal once (`Dialog`, cannot be dismissed by backdrop click)
- Title "Copy your key now". Body "This is the only time it's shown. Store it somewhere safe; if you lose it, rotate the key." Masked field + "Show" toggle + **Copy** (primary). Below: the MCP snippet for the chosen client **with the real key filled in only while "Show" is on**; Copy snippet.
- Footer: "I've copied it" (primary after a copy, secondary before). Closing without a copy asks once: "You haven't copied the key. Close anyway? It can't be shown again." Key held in component state only; cleared on close; never in stores, URL, storage or logs (`AI-FR-34`).

### 5.15 ai14 Rotate and revoke
- **Rotate** (`ConfirmDialog`): "Rotate <name>? The current key stops working as soon as the new one is created. Update the software using it right away." Confirm "Rotate key" → reveal dialog. Refused (plan/ceiling): "Your existing key still works." (`AI-FR-37`). Expiry: keeps the same lifetime from today (BE-KEY-05).
- **Revoke** (`ConfirmDialog`, destructive): "Revoke <name>? Requests using `pos_k_ab12…` will be refused immediately and any connected AI tool will disconnect." Keys with `destructive`: type the key name to confirm (Enode pattern). Works while suspended (`AI-FR-38`).

### 5.16 ai15 API-key access states

| State | Copy |
|---|---|
| Role (STAFF/ACCOUNTANT) | "API keys are managed by the owner and managers." |
| Below Enterprise | Owner: "API access and MCP are part of Enterprise." + "See plans"; existing keys listed and revocable, Create hidden (`AI-FR-32`). Manager: same without the plan link |
| Grace | "Billing is overdue. Keys work read-only and new keys can't be created." Revoke allowed |
| Suspended | List and Revoke only; "The business is suspended, so keys don't work." |
| Offline | Create disabled "You're offline" |

---

## 6. States matrix (screens × conditions)

Every screen is shot at **375×812 and 1280×800, light and dark**, plus a reduced-motion pass for ai02/ai04/ai06 (static caret, no spinner animation, no slide).

| Condition | ai01/02 page | ai06 panel | ai10 usage | ai11–15 keys |
|---|---|---|---|---|
| Loading | composer + chip skeletons; thread message skeletons | same, compact | strip + chart skeleton | row skeletons |
| Empty | suggestions | suggestions (2) | "No usage in this range" | "No keys yet" |
| Streaming | caret, Stop, live step | same | — | — |
| Tool running | `ToolSteps` live row | same | — | — |
| Awaiting confirmation | `ApprovalCard`, composer disabled | same, card full width | — | — |
| Refused by role | entry hidden / in-thread step | launcher hidden | role state | role state |
| Provider down | §5.8 | same | n/a (page works) | n/a |
| Allowance reached | §7.4 | same | meter at 100 % | n/a |
| Grace read-only | read-only line | same | n/a | create/rotate off |
| Feature/plan off | §5.8 | launcher hidden | feature state | upgrade panel |
| Error | `ErrorState` + Retry | same | inline, data kept | `ErrorState` |
| Offline | composer disabled | same | banner | create disabled |

---

## 7. Usage and cost control

### 7.1 The problem in numbers
- Every assistant turn costs provider tokens; a turn can run up to 12 model steps and dozens of tool calls (`MAX_STEPS`, `DIRECT_TOOL_LIMIT`), so one "question" is between ~2k and ~60k tokens.
- Pro is ₹2,499/month per business (seed, `APP-FEATURES.md` §5). If the assistant should cost us at most ~10 % of that (₹250 ≈ US$3), the allowance has to be sized to the providers' real prices, which we don't store (`AiModel` has `isFree` only). **Until prices are persisted (BE-AI-08) every number below is a planning default to confirm.**
- Today the only brake is a per-user daily env cap, identical for every plan, unset by default.

### 7.2 Options

| # | Model | For | Against |
|---|---|---|---|
| O1 | **Per-user daily cap only** (today) | Built; simple | Cost scales with team size (15 staff × cap); same for every plan; not sellable |
| O2 | **Per-business monthly message allowance by plan** | Matches per-business billing (platform-admin D1); one number an owner understands ("1,000 messages a month"); easy meter | A huge question costs the same as "hi"; needs a per-turn ceiling |
| O3 | **Token-weighted credits** (1 credit ≈ N tokens) | Tracks cost closely | Owners can't predict "how many questions is 50 credits"; a meter in tokens reads as opaque |
| O4 | **Rupee budget** (₹ per month) | Exact cost control | Needs per-model INR pricing and FX the platform deliberately doesn't carry (contract §5); shows our margin |
| O5 | **Allowance + packs** (O2 plus one-off message packs, e.g. +500) | Gives heavy users a path without a plan jump; `APP-FEATURES.md` §8 already lists "AI message packs" | Needs a Dodo one-time product and a balance ledger |

### 7.3 Recommended default (D5–D9, confirm)
**O2 now, O5 shaped in, purchase later.**
1. **Business allowance per plan period** (resets with the billing period; for Free there is no assistant): **Pro 1,000 messages / month; Enterprise 5,000; Pro trial 150 for the 14 days.** A "message" is one user turn (send, regenerate or edit-and-resend); an approval continuation is **not** a new message; a stopped turn counts. Stored as plan limit `aiMessagesPerPeriod` (BE-AI-05), shown on the plan cards.
2. **Per-turn ceiling** so a message has a bounded cost: 12 steps (today) **and** 60k total tokens; over that the turn ends with `TURN_TOO_LARGE` and counts once (BE-AI-07).
3. **Per-person daily limit**, owner-set, default **100**, so one person can't drain the month (BE-AI-06). The env `AGENT_DAILY_MESSAGE_LIMIT` stays as a platform safety ceiling above it.
4. **Atomic reservation**: the server reserves one message before the model call (conditional increment) and releases it only if the turn fails before the first provider call; no check-then-record race (BE-AI-05).
5. **Soft warning at 80 %, hard stop at 100 %** for the business; at 100 % read-only history, no sends, until the period resets or a pack is added.
6. **Packs (O5)**: model the ledger now (`ai_allowance_ledger`: grants from plan, packs, admin comps; consumption by turn) so packs are a grant row later. **Purchase UI is deferred** unless D9 is confirmed for launch; platform admins can grant a comp pack from the admin console (D: audited).
7. **Show messages, never rupees or tokens as the meter.** Tokens stay on the per-message Details tooltip and the usage page for those who care. `costMinor` stays hidden from tenants.
8. **Platform sees cost**: persist model prices (USD per Mtok, as published) and compute provider cost per turn in **USD micro-units**, admin-only, bucketed per currency, never converted (BE-AI-08/09). This is how we tune the allowance numbers after launch.

### 7.4 The meter (ai09)
- **Composer line** (only when it matters, n8n pattern): hidden under 80 %. At ≥ 80 %: `warning` text "212 messages left this month · resets 1 Nov". Per-person limit near: "8 of your 100 for today left".
- **At 100 % (business):** the composer is replaced by a bordered line (Claude pattern): "This month's assistant allowance is used up. It resets on 1 Nov." Owner: Button "View usage" (+ "Add messages" when packs ship). Manager: "Ask the owner if you need more." STAFF: "The assistant is unavailable until 1 Nov." History stays readable; approvals already pending can still be answered (continuations aren't metered).
- **At 100 % (person):** "You've used your 100 messages for today. More at midnight." (business timezone).
- **Usage page:** `UsageMeter` "412 of 1,000 messages · 1 Oct – 31 Oct · resets 1 Nov", bar in `primary` under 80 %, `warning` 80–99 %, `destructive` at 100 % (with the word). Packs balance as a second line when present.
- **Email** to the owner at 80 % and 100 % once per period (templated, respects `MAIL_DELIVERY`; BE-AI-05).
- Never a modal, never a toast as the only signal.

---

## 8. Privacy and security rules

**Assistant**
1. **Role parity:** the tool set is the user's effective permissions minus disabled features (built); a spec pins that **STAFF's tool set returns no money aggregates** (sales, revenue, payments ledger, cash drawer totals, expenses, costs, margins), and STAFF suggestion chips never ask about money (BE-AI-12).
2. **Every write asks.** Default-deny gate stays; the UI never auto-approves; MCP has no human, so MCP writes need explicit write scopes (BE-KEY-09).
3. **Approval integrity:** the server accepts only `{toolCallId, approved}` (BE-AI-02) and runs each approved call **once** (BE-AI-01). The approval re-validates the tool input server-side against the stored, signed input; money tools re-price server-side (CLAUDE money rules).
4. **Transcripts encrypted:** keep `agent-message-parts` semantics (tool `input`/`output` encrypted, text readable for search). Add `errorText` to the encrypted fields (BE-AI-11). `data-consequence` text never contains PII (contract §6; spec on `consequence.ts`).
5. **No client persistence:** agent responses NetworkOnly in the service worker; no transcript, draft or key in localStorage/IndexedDB/Cache Storage; the hand-off question lives in memory only; sign-out and business switch dispose every `Chat` (`AI-FR-29`).
6. **Consent before first send**, recorded per user per business with the disclosure version and provider list (BE-AI-03). Providers named in the disclosure.
7. **Session privacy:** a session is visible only to its owner. Owners see business totals, never another person's conversations or per-person usage (contract §5).
8. **Retention:** soft-deleted sessions purged after 30 days; conversations with no activity for 180 days purged (tool-call audit rows kept, they hold no payload) (BE-AI-16, D11).
9. **Prompt injection:** tool outputs (customer notes, item names, review text) are data, never instructions: the system prompt says so, and the approval gate is the backstop — injected text can at most *propose* a write the user must confirm with the consequence in front of them.
10. **Links:** only same-origin links render as links in answers.
11. **Providers:** India data leaves the country to the providers; DPDP notice in the disclosure and the privacy policy (D10, legal).

**API keys and MCP**
1. Secret shown once; stored as SHA-256; display prefix carries no lookup value (BE-KEY-06).
2. Scoped: least privilege by default (Read only preselected; `destructive` separate and owner-only).
3. Revocable by the minter and by owners; revoke closes MCP sessions (built).
4. **Audited:** create, rotate, revoke, and every MCP write tool call (key id, minter, tool, result summary) in the tenant audit log (BE-KEY-01).
5. Expiry required (max 1 year).
6. Auth failures throttled per IP; generic 401 text (BE-KEY-07).
7. Owner emailed when a key with write or destructive access is created or rotated (BE-KEY-13).
8. Keys never in URLs, logs, analytics events, error reports or client storage.

---

## 9. Backend items

One migration per phase at most; stamps after whatever is on `dev` when the phase starts (hand-authored, applied with `db execute` + `migrate resolve`; not applied to staging/prod here).

### 9.1 P0

| ID | Item | Phase |
|---|---|---|
| BE-AI-01 | **Approval resume exactly once (AI-06, BE-22).** On a continuation, claim each answered `toolCallId` with a conditional update on `agent_tool_calls` (`state='approval-requested'` → `approved`/`denied`, unique on `(messageId, toolCallId)`) inside a transaction **before** executing; a lost claim → `409 NOTHING_TO_RESUME`; a continuation for a turn with nothing pending → 409 (not a fresh model run). Persist the merged turn before streaming. Spec: two concurrent continuations → one tool run, one 409. | A |
| BE-AI-02 | **Accept only the answer (AI-07, AI-14).** Approval body `{approvals: [{toolCallId, approved}]}` (or `message.parts` limited to approval-response parts with those two fields); the server builds the `approval-responded` part from its stored copy; any other part shape → 400. Validate `parts` in the DTO. Contract v1.7. | A |
| BE-AI-03 | **Consent record (BE-new-AI-03).** `agent_consents (user_id, restaurant_id, version, providers jsonb, acknowledged_at)`, unique (user, business, version). Status adds `consent: {required: boolean, version}`; `POST /agent/consent {version}`; chat refuses with `403 CONSENT_REQUIRED` without it. Release blocker. | A |
| BE-AI-05 | **Business allowance + atomic metering.** Plan limit `aiMessagesPerPeriod` (Pro 1,000, Enterprise 5,000, trial 150; `-1` unlimited); `ai_allowance_ledger` (grant: plan/pack/comp; consume: turn id) with a period key; reserve before the model call (conditional insert/update), release on pre-provider failure; continuations unmetered; auto-titles metered as 0 messages but tokens recorded. Status/usage `quota` becomes `{business:{used, limit, periodEnd, warnAt}, person?:{used, limit, resetsAt}}`; `QUOTA_EXCEEDED` with `details.scope: 'business'|'person'`. 80 %/100 % owner emails. Spec: 20 parallel sends at 999/1,000 → one succeeds. **Money-adjacent: mandatory tests.** | B |
| BE-AI-12 | **Role parity spec.** A test that builds the STAFF and ACCOUNTANT (expect none) tool sets for a restaurant with every feature on and asserts no tool returns money aggregates; remove or permission-gate any that do. | A |
| BE-AI-13 | **`invoke_tool` validates the inner tool's schema (AI-05)** and applies the same approval gate as a direct call. | A |
| BE-KEY-01 | **Audit.** Create/rotate/revoke write tenant `AuditLog` rows (actor, key id, display prefix, scopes, permissions, expiry, IP) in the same transaction; MCP write-tool calls record `apiKeyId` + tool + result summary. | C |
| BE-KEY-07 | **MCP auth throttling (AI-16).** Per-IP limiter on failed bearer auth (e.g. 10/min → 429), constant-time hash lookup, generic "Invalid API key" text. | C |

### 9.2 P1

| ID | Item | Phase |
|---|---|---|
| BE-AI-04 | **Status exposes writes and plan (BE-new-AI-01):** `writes: 'allowed' | 'grace_readonly'`, `planTier`, `canManage` (owner-ish, for upgrade CTAs). | A |
| BE-AI-06 | **Per-business settings** `settings.assistant = {dailyLimitPerPerson (default 100, null = none), roles: ['MANAGER','STAFF']}` enforced in the agent guard (role outside → `ROLE_REQUIRED`); env cap remains the ceiling. | B |
| BE-AI-07 | **Per-turn ceiling:** stop after 60k cumulative tokens with an `error` part `TURN_TOO_LARGE` (new code), persisted and metered once. | B |
| BE-AI-08 | **Model prices:** `AiModel.inputPriceMicrosUsdPerMtok`, `outputPriceMicrosUsdPerMtok` from the catalogue sync (openrouter `pricing`; manual for groq/cerebras); `AgentMessage.providerCostMicrosUsd`. Admin-only; tenant `costMinor` stays 0. | D |
| BE-AI-10 | **Models arrive disabled (AI-11)**; per-business provider opt-out `settings.assistant.disabledProviders` honoured in `resolveModel`; status lists only allowed providers. | B (opt-out UI ships with it) |
| BE-AI-11 | **Encrypt `errorText` (AI-24)** in `agent-message-parts.ts` and `agent_tool_calls`; backfill script. | A |
| BE-AI-14 | **Codes:** `CONSENT_REQUIRED` (403), `TURN_TOO_LARGE` (422 / stream part), `QUOTA_EXCEEDED.details.scope`; register in `ERROR_CODES`; regenerate the contract. | A, B |
| BE-AI-15 | **Remove `create-order`/`add-order-items` from the tool set (AI-20)** instead of exposing broken tools. | A |
| BE-KEY-02 | **`inactiveReason` (BE-new-AI-04)** + `revokedAt`, `revokedById` columns; reasons `revoked`, `minter_removed`, `plan`, `business_status`, `expired`. | C |
| BE-KEY-03 | **Coded refusals:** `API_KEY_LIMIT_REACHED {limit}` and `API_KEY_SCOPE_NOT_GRANTABLE {refused[]}`; `GET /api-keys` returns `{keys, limit, activeCount}`. | C |
| BE-KEY-04 | **Cap counts usable keys only (AI-19):** expired keys don't hold a slot. | C |
| BE-KEY-05 | **Rotate atomic (AI-17):** one transaction revoke + create; new expiry = same lifetime from now, never in the past. | C |
| BE-KEY-06 | **Prefix (AI-18):** display prefix `pos_k_` + 8 chars, not unique and not used for lookup; lookup by hash only. | C |
| BE-KEY-08 | **MCP sessions bounded (AI-15/27):** ≤ 5 per key, oldest closed; Redis-backed when `REDIS_URL` is set. | C |
| BE-KEY-09 | **MCP write scopes (AI-08):** split each scope into read and write permissions (already partly in `VALID_PERMISSIONS`); a mutation needs the write permission; money mutations (refunds, payments, voids, price changes) also need `destructive`. Templates in the create form map to these. | C |
| BE-KEY-10 | **Labels endpoint (BE-new-AI-05):** `GET /api-keys/catalogue` → scopes with labels, grouped permissions with labels and read/write flags, restaurant vocabulary via `getResourceLabel`. | C |
| BE-KEY-14 | **Expiry required**, max 1 year; existing no-expiry keys keep working and show "No expiry — set one" to owners. | C |

### 9.3 P2

| ID | Item | Phase |
|---|---|---|
| BE-AI-09 | **Admin AI usage:** `GET /admin/ai/usage?from&to` → per day, per provider/model: turns, tokens, cost in USD micros; top 20 businesses by messages (id, name, plan, messages, % of allowance). | D |
| BE-AI-16 | **Retention job:** purge soft-deleted sessions after 30 days and inactive sessions after 180 days (configurable); keep `agent_tool_calls` and audit rows. | B |
| BE-AI-17 | **Domain:** move `AGENT_ROLES` to `packages/domain`; feature registry icon → `assistant`; contract §4 text fixed (both fields allowed = edit-and-resend). | A |
| BE-AI-18 | **Packs:** Dodo one-time product per pack size, webhook grants a ledger row (idempotent via `WebhookEvent`). Only if D9 = launch. | D |
| BE-KEY-11 | **BE-31:** make `API_KEY_ROLE_REQUIRED` reachable or retire it from `ERROR_CODES`. | C |
| BE-KEY-12 | **Key activity:** `GET /api-keys/activity` (last 20 audit rows for keys) and `lastUsedIp` (truncated /24) on rows. | C |
| BE-KEY-13 | **Owner email** on create/rotate of a key with write or destructive access. | C |

### 9.4 Verified, no work
- `GET /api-keys` is already role-gated (BE-new-AI-02 done; update FIX-LOG).
- BE-15 (plan from the owner) and BE-32 (`ROLE_REQUIRED` on role 403s) are fixed.
- Tool calls run in `TenantContext` (AI-09); `recordIntent` audits before a gated tool runs.
- Grace = read-only for both the agent and MCP; plan `api` re-checked on every MCP call.
- `data-consequence` is persisted with the message, so a reopened thread explains past approvals.

---

## 10. Build plan

One agent per phase: an API PR and a stacked web PR, the web PR never landing first. Branches from `dev`. Each agent runs API and web from its own worktree on free ports (never 6000) and never stops the user's :3000/:5173. **No real AI provider calls in tests or screenshots:** a fake provider (`ai/testing/fake-provider.ts`, scripted streams incl. tool calls, approvals, errors) behind `AI_PROVIDER_FAKE=1` in dev/e2e only.

| Phase | API PR | Web PR | Done when |
|---|---|---|---|
| **A. Safe thread** | BE-AI-01, -02, -03, -04, -11, -12, -13, -14 (consent code), -15, -17; contract v1.7; fake provider | `packages/ui`: `Composer`, `MessageText`, `ToolSteps`, `ApprovalCard`, `EnvelopeView`, icons; client-core `agent` store + own transport (status/code mapping, `Chat` per session, answered approvals by `toolCallId`, no persistence); routes `assistant`, `assistant/[sessionId]`; sessions list; disclosure; every §5.8 state; nav entry via capability map | Double click + second tab → one continuation POST and one tool run; drop after approve → re-read, no resend; forged `output-available` → 400; consent on device A, none asked on B; ACCOUNTANT has no entry and makes no agent call; STAFF tool-set spec green; storage test (no transcript text in Cache Storage/IndexedDB/localStorage); axe clean; shots ai01–ai05, ai07, ai08 at 375/1280 light/dark + reduced motion |
| **B. Panel, hand-off and allowance** | BE-AI-05, -06, -07, -10, -14 (rest), -16 | Floating panel (docked/sheet), launcher rules (§4.2), hand-off from dashboard/reports (`AI-FR-42`); composer allowance line and limit states; `settings/assistant-usage`; Features › Assistant section; plan cards show the allowance | 20 parallel sends at 999/1,000 → exactly one accepted; person limit and business limit render their own copy; stream continues across panel → page; hand-off sends once and never via URL; 80 % email once; usage page has no currency symbol; shots ai06, ai09, ai10, ai16 |
| **C. API keys and MCP hardening** | BE-KEY-01..14 (one migration: `revoked_at`, `revoked_by_id`, `inactive_reason`, display prefix) | Refit `settings/api-keys`: table with created-by/access/last used/expiry, inactive block with reasons, templates + catalogue-driven areas, required expiry, reveal-once with snippets, typed confirm for destructive keys, activity list, server `limit` | Manager form has no `destructive`; owner "Select all" excludes it; sixth key → coded limit message; rotate is atomic (spec) and never yields a past expiry; 11 bad bearer tokens/min from one IP → 429; audit rows for create/rotate/revoke and an MCP write; no raw key in any storage after closing; shots ai11–ai15 |
| **D. Platform cost (and packs if confirmed)** | BE-AI-08, -09; BE-AI-18 only if D9 = launch | Admin AI page (pa17) gains "Usage and cost": per-day turns/tokens/USD cost by provider/model, top businesses vs allowance; comp-pack grant action (audited); owner "Add messages" if packs ship | Seeded turns price to a hand-computed USD total; tenant APIs still return `costMinor: 0`; comp grant raises a business's remaining allowance and is in the platform audit log |

**Sequencing:** A before B (B's metering wraps A's chat path). C is independent of A/B and can run in parallel (different module: `mcp/api-key*`, `mcp.controller.ts`). D after B (needs the ledger) and after platform-admin C (merged). A, B and C all add codes to `packages/domain/src/errors.ts`: land A's codes first, rebase, `pnpm contract:generate`. B's plan limit `aiMessagesPerPeriod` touches the per-business plan matrix (platform-admin §6): rebase on whatever billing work is open.

### 10.1 Tests
- **API unit:** BE-AI-01 concurrency (two claims, one run); BE-AI-02 body shapes; BE-AI-03 consent gate and version bump; BE-AI-05 reservation race, release on pre-provider failure, continuation unmetered, period rollover at the business-local boundary; BE-AI-07 ceiling; BE-AI-11 `errorText` round-trip encrypted; BE-AI-12 role tool sets; BE-KEY-03/04/05/06 rules; BE-KEY-07 limiter; BE-KEY-09 write vs read on MCP.
- **Web unit/component:** transport code mapping (pre-stream 429, mid-stream error part); approval card states and focus order; answered-approval store across two `Chat` instances; meter thresholds; reveal dialog clears the key on close; hand-off consumed once.
- **E2E (fake provider):** PRD 15 §12 release criteria, plus the "Done when" rows above.
- **a11y:** axe on every screen; keyboard-only panel and approval flows; live region announces completion once.

---

## 11. Decisions (default — confirm)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Product name and icon | "Assistant", Solar `chat-round-dots`; no sparkles, no persona. **default — confirm** |
| D2 | Who gets it | OWNER, MANAGER, STAFF (and SA/FO); ACCOUNTANT never; owner can switch Manager/Staff off per business. **default — confirm** |
| D3 | Staff and money | STAFF never see money aggregates in the assistant (sales, revenue, payments, cash drawer, costs); order-level bill amounts only where the app already shows them to staff. **default — confirm** |
| D4 | Writes | Every non-allowlisted write asks, with the server consequence text; no auto-approve, no approve-all, ever. **default — confirm** |
| D5 | Allowance model | Per-business monthly message allowance by plan (O2), shaped for packs (O5). **default — confirm** |
| D6 | Allowance numbers | Pro 1,000 messages/month, Enterprise 5,000, Pro trial 150; tuned after BE-AI-08 shows real cost. Managers see a % of the business allowance, Staff don't see it. **default — confirm (pricing)** |
| D7 | What counts | A user turn (send, regenerate, edit) = 1; approvals free; stopped turns count; 60k-token ceiling per turn. **default — confirm** |
| D8 | Per-person limit | 100/day default, owner-editable, blank = none. **default — confirm** |
| D9 | Message packs | Ledger at launch, **purchase deferred**; admins can comp. Alternative: sell +500 for ₹499 at launch (needs a Dodo one-time product and GST invoice). **default — confirm (pricing)** |
| D10 | Third-party providers | groq, cerebras, openrouter (via Cloudflare AI Gateway) named in the disclosure; data leaves India; privacy policy and DPA updated before launch; providers chosen with no-training/zero-retention terms where offered. **default — confirm (legal)** |
| D11 | Transcript retention | Deleted: purged after 30 days. Inactive: purged after 180 days. Tool-call audit rows kept with the business audit log. **default — confirm (legal)** |
| D12 | Cost shown to tenants | Never in rupees at launch; messages on the meter, tokens on details. **default — confirm** |
| D13 | Key expiry | Required; 90 days default, max 1 year; existing no-expiry keys keep working with a prompt. **default — confirm** |
| D14 | Key defaults | "Read only" preselected; `destructive` a separate owner-only checkbox; MCP money mutations need `destructive`. **default — confirm** |
| D15 | Inactive keys | Listed with a reason for 90 days, then hidden (audit rows remain). **default — confirm** |
| D16 | Key cap | 5 usable keys per business (expired don't count) on Enterprise. **default — confirm (pricing)** |
| D17 | Launcher placement | Nav, top-bar button and More sheet; not on POS, KDS, hall board or the public display; no floating bubble. Narrows AI-FR-06. **default — confirm** |
| D18 | Consent | One acknowledgement per user per business, re-asked when the disclosure version or provider list changes. **default — confirm (legal)** |
| D19 | Provider opt-out | Owner can switch individual providers off (BE-AI-10); new models arrive disabled for everyone. **default — confirm** |
| D20 | Platform cost view | Admin-only USD cost per provider/model/day and top businesses vs allowance; never shown to tenants. **default — confirm** |

### 11.1 Amendments to write into PRDs
- **PRD 15:** new §5.8 "Allowance" (business allowance, per-person limit, meter, limit states, `QUOTA_EXCEEDED.details.scope`, `TURN_TOO_LARGE`) replacing AI-FR-15's daily-only model; AI-FR-06 launcher placement (D17); AI-FR-21/23 reference BE-AI-01/02 as the server guarantee; AI-FR-28 consent version (D18); AI-FR-30 provider opt-out becomes in-scope with BE-AI-10; AI-FR-17 drops the AI-20 explanation (tools removed, BE-AI-15); API keys: templates, required expiry (D13/D14), typed confirm for destructive keys, activity list, `inactiveReason` adds `expired`; §2 drops the VIEWER column; §11 updates BE-new-AI-02 to done and maps BE-new-AI-01/03/04/05 to BE-AI-04/03, BE-KEY-02/10.
- **PRD 18 / platform-admin brief:** plan limit `aiMessagesPerPeriod` on plans and plan cards; pa17 gains "Usage and cost" and comp grants (phase D).
- **PRD 16:** Features › Assistant section (§5.11).
- **PRD 00:** icon registry `assistant` → `chat-round-dots`; the "no AI clichés" rule in §13.
- **Contract `agent-api.md` v1.7:** approval body (BE-AI-02), `consent` on status, `writes`/`planTier` on status, new `quota` shape, new codes.
