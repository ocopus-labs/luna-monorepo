# `.claude/` — agents, hooks, and skills for ocopus

Project-scoped Claude Code configuration for the monorepo (`apps/api`, `apps/web`,
`apps/marketing`, `packages/*`). Everything here is committed, so it applies to any
session opened at the repo root.

## Layout

```
.claude/
  agents/     specialist subagents, invoked by name or auto-selected by description
  skills/     procedural playbooks, loaded on demand when a task matches
  hooks/      shell-level enforcement that runs around tool calls
  settings.json         hook wiring and the shared permission allowlist (committed)
  settings.local.json   personal permission allowlist (not shared, gitignored)
```

## Agents

Spawned via the Agent tool. Each runs in its own context and reports back, so a broad
audit does not flood the main conversation.

| Agent | Use it for |
|---|---|
| `tenant-isolation-auditor` | Prisma queries missing `restaurantId`, missing guards, client-controlled tenant ids in `apps/api`. Run before any API PR touching queries. Read-only. |
| `money-path-reviewer` | Diffs in order/payment/pricing/coupon/tax/loyalty/inventory — checks the mandatory-tests, server-side-reprice, in-transaction-side-effects, webhook-idempotency rules. Read-only. |
| `ui-convention-enforcer` | `apps/web` Svelte vs the enforced UI conventions (`packages/ui` components on Bits UI, design tokens, `Field`, `Section` + Skeleton). Report-only by default. |
| `pii-boundary-auditor` | Customer PII across the encrypted `Customer` and plaintext `EndCustomer` domains — plaintext leaks, ciphertext-equality lookups, PII in logs/exports, DSR gaps. Read-only. |
| `backend-module-scaffolder` | Creating a new NestJS feature module in `apps/api/src/modules/` to spec. Writes code. |
| `prisma-migration-author` | Schema changes under dev-DB drift — hand-authors SQL and runs the four-step apply. Writes code. |
| `test-author` | Jest specs matching the API's mock conventions, for the money path, tenant isolation, PII, and currency/time contracts. Writes code. |
| `api-contract-checker` | The web app's API usage (`apps/web`, `packages/client-core`, `packages/contract` once generated) vs the `apps/api` controllers. Read-only. |

## Skills

Loaded automatically when a task matches the description, or invoked as `/<name>`.

**Repo workflow**
- `verify-changes` — the pre-PR gate (`pnpm install --frozen-lockfile`, `pnpm turbo run
  typecheck test build`, per-file lint), including the traps (API `lint:fix` breaks tsc;
  never reset the dev DB; never kill dev servers; the Prisma DLL lock on Windows)
- `add-backend-module` — NestJS module conventions end to end
- `add-frontend-feature` — `apps/web` + `packages/*` conventions, starting from the PRDs
- `prisma-migration` — the hand-authored migration protocol
- `feature-gating` — `@RequireBusinessFeature` + the feature registry
- `ship-pr` — one branch, one PR into `dev` for the whole monorepo (no submodules)

**Domain correctness**
- `pii-and-compliance` — the two identity domains, blind-index lookup, consent/export/erasure
- `currency-and-time` — per-currency buckets, currency stamped at write, tz-aware business days

**Knowledge-graph** (require the `code-review-graph` MCP server)
- `explore-codebase`, `debug-issue`, `review-changes`, `refactor-safely`

## Hooks

All hooks are wired in `settings.json` as `node .claude/hooks/<hook>.mjs` and run from the
repo root. They read the tool payload as JSON on stdin.

### Blocking — `PreToolUse` on Bash/PowerShell

`hooks/guard-footguns.mjs` denies three operations that have repeatedly broken this
repo. Each refusal explains the alternative.

1. **`prisma migrate dev` / `migrate reset` / `db push --force-reset`**, however prisma
   is launched (`npx`, `pnpm exec`, `pnpm --filter api exec`) — the local dev DB is
   drifted; these want to reset it. Use the `prisma-migration` skill.
2. **Killing node / dev servers** — `taskkill`, `Stop-Process`, `pkill`, `kill-port`
   (`npx`/`pnpm dlx`), and port-targeted variants. The user runs their own servers on
   :3000 (API), :5173 (web) and :4321 (marketing).
3. **Autofix lint across the API** — `lint:fix` run from the root (turbo fans out to
   every workspace), through `pnpm turbo`, with `--filter api` / `-F api`, or inside
   `apps/api`; and `eslint --fix` over `{src,test}`, `src/**` or `apps/api/src/**`. The
   autofix strips Prisma-required `as object` assertions and breaks `tsc`. Plain `lint`
   is check-only since the monorepo move and is allowed, as are `eslint --fix <one file>`
   and `lint:fix` scoped to another workspace (`--filter marketing`, `--filter=web`, or a
   cwd inside `apps/web`/`packages/*`). A legacy `backend` cwd still counts as the API
   unless it holds a `pnpm-workspace.yaml` (the monorepo root).

Read-only inspection is deliberately still allowed: checking whether a port is
listening, curling a dev server, `db:generate`, `db execute`, `migrate resolve`.

Note that the guard reads the whole command string, so a heredoc or `node -e` script that
merely *contains* one of those phrases is blocked too. Put such text in a file instead.

### Silent fix — `PostToolUse` on Edit/Write

`hooks/normalize-eol.mjs` rewrites CRLF → LF on edited source files (including `.astro`).
Windows edits write CRLF against an LF repo, which turns a three-line change into a
whole-file diff. Extension-allowlisted; skips `pnpm-lock.yaml`, `package-lock.json`,
`node_modules`, `.turbo/`, `.astro/`, `build/`, `dist/`, `.svelte-kit/`.

### Advisory — `PostToolUse` on Edit/Write

These never block. They feed a note back so violations get fixed in the same turn.

- `hooks/check-frontend-conventions.mjs` — on `.svelte` files in `apps/web/src/`: raw
  `<button>`/`<input>`/`<select>`/`<textarea>`/`<dialog>`/`<label>` (use `packages/ui`;
  no shadcn), hardcoded greys, raw hex, hand-rolled `animate-pulse`. In
  `packages/ui/src/` (the primitive layer, where raw elements are the point) only the
  token rules apply. Case-sensitive, so `<Button>` (correct) is not confused with
  `<button>` (wrong). Line numbers match the real file. Until `packages/ui` ships its
  token lint, this hook and review are the gate.
- `hooks/check-tenant-scope.mjs` — on `apps/api/src/**/*.ts` (legacy `backend/src/` also
  accepted): Prisma calls in methods with **no** reference to a tenant id anywhere in the
  method body. Analysis is per-method rather than per-query, because two legitimate
  patterns dominate here (fetch-then-mutate ownership checks, and scoping through a
  tenant-owned FK); flagging those individually made the check unusable. `@Cron` sweeps
  and token-credential lookups are also exempt. Currently fires on 18 of 85 service
  files, mostly genuinely platform-level ones (`admin`, `franchise`, `business`,
  `subscription`).
- `hooks/check-pii-boundary.mjs` — on `apps/api/src/**/*.ts` (legacy `backend/src/` also
  accepted): the two silent failures in the encrypted `Customer` path: plaintext writes
  that bypass `buildEncryptedCustomerPii()`, and equality lookups on encrypted columns
  (AES-GCM's random IV makes `where: { phone }` match nothing once a key is set). Both
  are invisible in dev, where encryption is disabled — which is why they are worth a
  hook. Recognizes local helper wrappers such as `buildPiiWriteData()`, and exempts
  index-aware erasure writes. Fires on 3 of 607 non-spec API files.

## Tuning

- **Tenant hook too noisy for a model?** Add it to `GLOBAL_MODELS` in
  `hooks/check-tenant-scope.mjs`.
- **Need a blocked command once?** Ask the user to run it themselves with
  `! <command>` — do not weaken the guard to get around it.
- **Hooks not firing?** They are wired in `settings.json` and run `node` from the repo
  root. Test one directly (from the repo root):
  ```bash
  echo '{"tool_name":"Bash","cwd":".","tool_input":{"command":"pnpm --filter api lint:fix"}}' \
    | node .claude/hooks/guard-footguns.mjs; echo "exit=$?"   # expect exit=2
  echo '{"tool_name":"Bash","cwd":".","tool_input":{"command":"pnpm --filter api lint"}}' \
    | node .claude/hooks/guard-footguns.mjs; echo "exit=$?"   # expect exit=0
  echo '{"tool_name":"Edit","tool_input":{"file_path":"./apps/api/src/modules/admin/admin.service.ts"}}' \
    | node .claude/hooks/check-tenant-scope.mjs               # expect a JSON note
  ```
