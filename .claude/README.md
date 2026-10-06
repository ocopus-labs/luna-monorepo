# `.claude/` — agents and skills for ocopus

Project-scoped Claude Code configuration for the monorepo (`apps/api`, `apps/web`,
`apps/marketing`, `packages/*`). Everything here is committed, so it applies to any
session opened at the repo root.

## Layout

```
.claude/
  agents/     specialist subagents, invoked by name or auto-selected by description
  skills/     procedural playbooks, loaded on demand when a task matches
  settings.json         shared permission allowlist (committed)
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

## Rules (no hooks)

This repo has no Claude Code hooks; they were removed on 2026-10-06. Nothing blocks or annotates tool calls, so these rules are enforced by convention and review:

- **Never run `prisma migrate dev`, `migrate reset` or `db push --force-reset`.** The local dev DB is drifted, and these reset it. Use the `prisma-migration` skill.
- **Never kill node or the dev servers** (`taskkill`, `Stop-Process`, `pkill`, `kill-port`). The user runs their own servers on :3000 (API), :5173 (web) and :4321 (marketing).
- **Never autofix lint across the API** (`lint:fix` from the root or `--filter api`, or `eslint --fix` over `src`). It strips Prisma-required `as object` assertions and breaks `tsc`. Plain `lint` and `eslint --fix <one file>` are fine.
- **Line endings:** the repo is LF. `.gitattributes` normalizes on commit; check `git diff --stat` for whole-file diffs after editing on Windows.
- **UI conventions, tenant scoping and Customer PII:** run the `ui-convention-enforcer`, `tenant-isolation-auditor` and `pii-boundary-auditor` agents on the diff before a PR.
