---
name: verify-changes
description: Run this monorepo's full pre-PR verification gate — frozen-lockfile install, turbo typecheck/test/build, per-file lint, design tokens, line endings — for apps/api, apps/web, apps/marketing and packages/*. Use before opening a PR, before saying a change is done, or whenever asked to "check everything passes". Knows the repo-specific traps (API lint:fix breaks tsc; never reset the dev DB; never kill dev servers; prisma generate DLL lock).
---

# Verify changes

The checklist every PR in this repo must pass, plus the traps that make the obvious
commands wrong here.

## Decide scope first

One pnpm + Turborepo repo: `apps/api` (NestJS), `apps/web` (new SvelteKit app, being
built), `apps/marketing` (Astro), `packages/*`. Turbo only runs what is affected, so the
root commands below are cheap on a small change. Use `--filter <name>` to narrow
(`api`, `web`, `marketing`, …).

## Whole repo (from the root)

```bash
pnpm install --frozen-lockfile        # 1. the lockfile matches every package.json
pnpm turbo run typecheck test build   # 2. affected workspaces
git diff --stat                       # 3. sanity: no whole-file CRLF rewrites
```

## API (`apps/api`)

```bash
pnpm --filter api typecheck                                   # tsc --noEmit
pnpm --filter api exec jest src/modules/<feature>             # tests for what you touched
pnpm --filter api exec eslint src/modules/<f>/<file>.ts       # lint, PER FILE, no --fix
pnpm --filter api test                                        # full suite before a PR
```

Baseline for the full API suite: **124 suites / 2022 tests** green. A drop in either count
(not only a failure) is something to explain.

**`lint` checks, `lint:fix` fixes — never run `lint:fix` (or `eslint --fix`) across the
API.** The autofix strips Prisma-required `as object` assertions and breaks `tsc`; you
will spend longer undoing it than you saved. A PreToolUse hook blocks the repo-wide form.
`pnpm --filter api lint` (check only) is allowed but reports ~2000 pre-existing errors,
so per-file lint of what you changed is the useful signal.

Money-path changes (order, payment, pricing, coupon, tax, loyalty, inventory) **must**
ship with unit tests. Run them and show the output; do not assert they pass.

If you changed the schema, migrations follow the hand-authored protocol — see the
`prisma-migration` skill. `prisma migrate dev` wants to reset the drifted dev DB and is
blocked.

## Web and packages (`apps/web`, `packages/*`)

```bash
pnpm turbo run typecheck test build --filter=web...   # web and what it depends on
pnpm --filter web exec eslint <file>                  # per file
```

These may not exist yet (P4/P6). Design-token rules (no grey or hex utilities, dark pairs
for categorical accents) are enforced by review and by the `check-frontend-conventions`
hook on edit until packages/ui ships its token lint (PRD 00 FND-FR-90); once it exists it
runs first in `lint` and is authoritative.

## Marketing (`apps/marketing`)

```bash
pnpm turbo run typecheck build --filter=marketing     # astro check + astro build
```

## Line endings

Edits on Windows write CRLF; the repo is LF (`.gitattributes`). Left alone, every touched
file shows as a whole-file rewrite. A PostToolUse hook normalizes this automatically, but
verify before committing with `git diff --stat`. If a file slipped through:
```bash
perl -pi -e 's/\r\n/\n/g' path/to/file.ts
```

## Dev servers

Never kill or restart them — the user runs their own (API on :3000, web on :5173,
marketing on :4321). Work around the symptoms instead:
- `EADDRINUSE` means the server is already up. Use it.
- A locked Prisma query-engine DLL on `pnpm --filter api db:generate` (or any turbo task
  that depends on `db:generate`) means the API is running. Note it and ask the user to
  restart it; do not `taskkill`. Generated types may be stale until then.

A PreToolUse hook blocks kill commands.

## Reporting

State the actual result of each command you ran, including failures and suite/test
counts, and say which checks you skipped and why. "Tests pass" without output is not a
verification.
