# `.claude/` — agents, hooks, and skills for ocopus

Project-scoped Claude Code configuration. Everything here is committed, so it applies
to any session opened in this repo.

## Layout

```
.claude/
  agents/     specialist subagents, invoked by name or auto-selected by description
  skills/     procedural playbooks, loaded on demand when a task matches
  hooks/      shell-level enforcement that runs around tool calls
  settings.json         hook wiring (committed)
  settings.local.json   personal permission allowlist (not shared)
```

## Agents

Spawned via the Agent tool. Each runs in its own context and reports back, so a broad
audit does not flood the main conversation.

| Agent | Use it for |
|---|---|
| `tenant-isolation-auditor` | Prisma queries missing `restaurantId`, missing guards, client-controlled tenant ids. Run before any backend PR touching queries. Read-only. |
| `money-path-reviewer` | Diffs in order/payment/pricing/coupon/tax/loyalty/inventory — checks the mandatory-tests, server-side-reprice, in-transaction-side-effects, webhook-idempotency rules. Read-only. |
| `ui-convention-enforcer` | Frontend Svelte vs the enforced UI conventions (shadcn primitives, design tokens, `Field.*`, Shimmer). Report-only by default. |
| `pii-boundary-auditor` | Customer PII across the encrypted `Customer` and plaintext `EndCustomer` domains — plaintext leaks, ciphertext-equality lookups, PII in logs/exports, DSR gaps. Read-only. |
| `backend-module-scaffolder` | Creating a new NestJS feature module to spec. Writes code. |
| `prisma-migration-author` | Schema changes under dev-DB drift — hand-authors SQL and runs the four-step apply. Writes code. |
| `test-author` | Jest specs matching this repo's mock conventions, for the money path, tenant isolation, PII, and currency/time contracts. Writes code. |
| `api-contract-checker` | Frontend `lib/api/` clients vs backend controllers. Catches drift between the two submodules. Read-only. |

## Skills

Loaded automatically when a task matches the description, or invoked as `/<name>`.

**Repo workflow**
- `verify-changes` — the full pre-PR gate, including the traps (backend lint autofix
  breaks tsc; never reset the dev DB; never kill dev servers)
- `add-backend-module` — NestJS module conventions end to end
- `add-frontend-feature` — SvelteKit route/component conventions end to end
- `prisma-migration` — the hand-authored migration protocol
- `feature-gating` — `@RequireBusinessFeature` + the feature registry
- `ship-pr` — the split-submodule PR flow (backend and frontend are separate repos)

**Domain correctness**
- `pii-and-compliance` — the two identity domains, blind-index lookup, consent/export/erasure
- `currency-and-time` — per-currency buckets, currency stamped at write, tz-aware business days

**Knowledge-graph** (require the `code-review-graph` MCP server)
- `explore-codebase`, `debug-issue`, `review-changes`, `refactor-safely`

> These four were previously flat files at `skills/<name>.md`. Claude Code only loads
> skills as `skills/<name>/SKILL.md`, so they were never actually active — they have
> been migrated into directories and their `name:` fields corrected to match.

## Hooks

### Blocking — `PreToolUse` on Bash/PowerShell

`hooks/guard-footguns.mjs` denies three operations that have repeatedly broken this
repo. Each refusal explains the alternative.

1. **`prisma migrate dev` / `migrate reset` / `db push --force-reset`** — the local dev
   DB is drifted; these want to reset it. Use the `prisma-migration` skill.
2. **Killing node / dev servers** — `taskkill`, `Stop-Process`, `pkill`, `kill-port`,
   and port-targeted variants. The user runs their own servers on :3000 and :5173.
3. **Repo-wide `npm run lint` in `backend/`** — it is `eslint --fix` and strips
   Prisma-required `as object` assertions, breaking `tsc`. Lint per file instead.
   (Frontend `npm run lint` is explicitly allowed — it does not autofix.)

Read-only inspection is deliberately still allowed: checking whether a port is
listening, curling a dev server, `prisma generate`, `db execute`, `migrate resolve`.

### Silent fix — `PostToolUse` on Edit/Write

`hooks/normalize-eol.mjs` rewrites CRLF → LF on edited source files. Windows edits
write CRLF against an LF repo, which turns a three-line change into a whole-file diff.
Extension-allowlisted; skips lockfiles, `node_modules`, `build/`, `dist/`, `.svelte-kit/`.

### Advisory — `PostToolUse` on Edit/Write

These never block. They feed a note back so violations get fixed in the same turn.

- `hooks/check-frontend-conventions.mjs` — raw `<button>`/`<input>`/`<select>`/
  `<textarea>`/`<label>`, hardcoded greys, raw hex, hand-rolled `animate-pulse`.
  Case-sensitive, so `<Button>` (correct) is not confused with `<button>` (wrong);
  skips `lib/components/ui/`, where raw elements are the point. Line numbers match the
  real file. `frontend/scripts/check-design-tokens.mjs` remains the authoritative gate.
- `hooks/check-tenant-scope.mjs` — Prisma calls in methods with **no** reference to a
  tenant id anywhere in the method body. Analysis is per-method rather than per-query,
  because two legitimate patterns dominate here (fetch-then-mutate ownership checks,
  and scoping through a tenant-owned FK); flagging those individually made the check
  unusable. `@Cron` sweeps and token-credential lookups are also exempt.
  Currently fires on 16 of 68 service files, mostly genuinely platform-level ones
  (`admin`, `franchise`, `business`, `subscription`).
- `hooks/check-pii-boundary.mjs` — the two silent failures in the encrypted `Customer`
  path: plaintext writes that bypass `buildEncryptedCustomerPii()`, and equality
  lookups on encrypted columns (AES-GCM's random IV makes `where: { phone }` match
  nothing once a key is set). Both are invisible in dev, where encryption is disabled —
  which is why they are worth a hook. Recognizes local helper wrappers such as
  `buildPiiWriteData()`, and exempts index-aware erasure writes. Fires on 4 of 534
  backend files.

## Tuning

- **Tenant hook too noisy for a model?** Add it to `GLOBAL_MODELS` in
  `hooks/check-tenant-scope.mjs`.
- **Need a blocked command once?** Ask the user to run it themselves with
  `! <command>` — do not weaken the guard to get around it.
- **Hooks not firing?** They are wired in `settings.json` and run `node` from the repo
  root. Test one directly:
  ```bash
  echo '{"tool_name":"Bash","cwd":"D:/ocopus/backend","tool_input":{"command":"npm run lint"}}' \
    | node .claude/hooks/guard-footguns.mjs; echo "exit=$?"   # expect exit=2
  ```
