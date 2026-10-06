---
name: verify-changes
description: Run this repo's full pre-PR verification gate — tsc, tests, per-file lint, design tokens, line endings — for backend, frontend, or both. Use before opening a PR, before saying a change is done, or whenever asked to "check everything passes". Knows the repo-specific traps (backend lint autofix breaks tsc; never reset the dev DB; never kill dev servers).
---

# Verify changes

The checklist every PR in this repo must pass, plus the traps that make the obvious
commands wrong here.

## Decide scope first

`backend/` and `frontend/` are **separate git repositories** mounted as submodules.
A change usually lands in one of them; verify what you touched. `git status` in the
repo root shows which submodules are dirty.

## Backend (`cd backend`)

```bash
npx tsc --noEmit                 # 1. types — always
npx jest src/modules/<feature>   # 2. tests for what you touched
npx eslint src/modules/<f>/<file>.ts   # 3. lint, PER FILE, no --fix
```

**Do not run `npm run lint`.** The backend script is `eslint … --fix` across the whole
tree. Its autofix strips Prisma-required `as object` assertions and breaks `tsc` — you
will spend longer undoing it than you saved. Lint the individual files you changed,
without `--fix`. (A PreToolUse hook blocks the repo-wide form.)

Money-path changes (order, payment, pricing, coupon, tax, loyalty, inventory) **must**
ship with unit tests. Run them and show the output; do not assert they pass.

If you changed the schema, migrations follow the hand-authored protocol — see the
`prisma-migration` skill. `prisma migrate dev` wants to reset the drifted dev DB and
is blocked.

## Frontend (`cd frontend`)

```bash
npm run check       # 1. svelte-check — types across .svelte + .ts
npm run lint        # 2. prettier --check + eslint + lint:tokens (safe, no autofix)
npm run lint:tokens # 3. or just the design-token guardrail on its own
npm run test:e2e    # 4. Playwright, only if you touched a covered flow
```

Frontend `npm run lint` is safe to run repo-wide — unlike backend's, it does not
autofix. `npm run format` (`prettier --write`) is the intentional fixer.

`lint:tokens` runs `scripts/check-design-tokens.mjs` and fails the build on grey
utilities (`bg-gray-*`, `text-gray-*`) and raw hex (`bg-[#…]`). It is the authoritative
colour gate.

## Line endings

Edits on Windows write CRLF; the repo is LF. Left alone, every touched file shows as a
whole-file rewrite and the diff balloons. A PostToolUse hook now normalizes this
automatically, but verify before committing:

```bash
git diff --stat        # a 3-line change should not report 400 changed lines
```

If a file slipped through:
```bash
perl -pi -e 's/\r\n/\n/g' path/to/file.ts
```

## Dev servers

Never kill or restart them — the user runs their own on :3000 (backend) and :5173
(frontend). Work around the symptoms instead:
- `EADDRINUSE` means the server is already up. Use it.
- A locked Prisma query-engine DLL on `prisma generate` means the backend is running.
  Note it and ask the user to restart; do not `taskkill`.

A PreToolUse hook blocks kill commands.

## Reporting

State the actual result of each command you ran, including failures, and say which
checks you skipped and why. "Tests pass" without output is not a verification.
