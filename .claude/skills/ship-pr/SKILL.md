---
name: ship-pr
description: Open a PR in this repo's split-submodule layout — backend and frontend are separate GitHub repos, so a cross-cutting change needs two coordinated PRs. Use when asked to open, split, or describe a PR, or when a change spans both submodules.
---

# Shipping a PR here

## The layout that trips people up

`backend/` and `frontend/` are **git submodules pointing at separate GitHub repos**
(`ocopus-labs/backend`, `ocopus-labs/frontend`), not directories in one repo. The root
repo tracks their commit SHAs plus `docs/`.

A change that touches both therefore needs:
1. a PR in `ocopus-labs/backend`
2. a PR in `ocopus-labs/frontend`
3. a root-repo commit bumping the submodule pointers, after both merge

Landing the frontend PR before the backend one ships a UI calling endpoints that do not
exist yet. Say the merge order explicitly in both PR descriptions.

## Branch flow

feature branch → `dev` → `main`. Branch from the right base; never commit directly to
`main`.

## Before opening

Run the gate — see the `verify-changes` skill. Short form:

- backend: `npx tsc --noEmit`, `npx jest src/modules/<feature>`,
  `npx eslint <file>` per file (**never** `npm run lint` — it autofixes and breaks tsc)
- frontend: `npm run check`, `npm run lint`
- `git diff --stat` — a small change reporting hundreds of changed lines means CRLF
  crept in; normalize with `perl -pi -e 's/\r\n/\n/g' <file>`

## The description must call out

- **Migrations**: authored but **not applied to staging or production**. Always state
  this — otherwise a deploy ships code against a schema that does not exist.
- **The paired PR**, if the change spans submodules, with the required merge order.
- **Money-path changes** (order/payment/pricing/inventory): which unit tests cover the
  change, and confirmation that prices are re-validated server-side and side effects
  recorded inside the order-creation transaction.
- **Tenant scoping**: for new queries, that `restaurantId` is enforced.
- **New feature slugs**: that they were added to `feature-registry.ts` in the same PR.

## Commit and PR conventions

Commit messages end with:
```
Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
```

PR bodies end with:
```
🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

Only commit or push when explicitly asked.

## Useful specialists

- `money-path-reviewer` — before any order/payment/pricing/inventory PR
- `tenant-isolation-auditor` — before any backend PR touching queries or guards
- `ui-convention-enforcer` — before any frontend PR
- `api-contract-checker` — when the change spans both submodules
