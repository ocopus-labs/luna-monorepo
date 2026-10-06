---
name: ship-pr
description: Open a PR in this monorepo — one branch and one PR per change (API, web, packages and docs together), feature → dev → main, with the verification gate and the description call-outs this repo requires. Use when asked to open, describe, or prepare a PR.
---

# Shipping a PR here

## One repo, one PR

`apps/api`, `apps/web`, `apps/marketing`, `packages/*`, `docs/` and `.claude/` all live
in this one pnpm + Turborepo repository. A change that spans the API and the web app is
**one branch and one PR** — there are no submodules and no pointer bumps. Land the API
change, the regenerated contract (`packages/contract`, once P4 exists) and the web change
together so the PR is consistent at every commit.

## Branch flow

feature branch → `dev` → `main`. Branch from `dev` (or the base the user names); never
commit directly to `main` or `dev`. Open the PR against `dev`.

## Before opening

Run the gate — see the `verify-changes` skill. Short form, from the repo root:

```bash
pnpm install --frozen-lockfile                 # the lockfile must already be right
pnpm turbo run typecheck test build            # every affected workspace
pnpm --filter api exec eslint <file>           # lint per changed file
git diff --stat                                # a small change must not show hundreds of lines
```

Never run `pnpm --filter api lint:fix` (or `eslint --fix` across `apps/api`): the autofix
strips Prisma-required `as object` assertions and breaks `tsc`. Plain `lint` only checks.
If `git diff --stat` balloons, CRLF crept in — normalize with
`perl -pi -e 's/\r\n/\n/g' <file>`.

If a lockfile change is part of the PR, say why (new dependency, version bump) — CI runs
`pnpm install --frozen-lockfile` and fails on an out-of-date `pnpm-lock.yaml`.

## The description must call out

- **Migrations**: authored but **not applied to staging or production**. Always state
  this — otherwise a deploy ships code against a schema that does not exist.
- **Money-path changes** (order/payment/pricing/inventory): which unit tests cover the
  change, and confirmation that prices are re-validated server-side and side effects
  recorded inside the order-creation transaction.
- **Tenant scoping**: for new queries, that `restaurantId` is enforced.
- **New feature slugs**: that they were added to `feature-registry.ts` in the same PR.
- **API contract changes**: which endpoints changed shape, and that the generated
  contract was regenerated (once P4 exists).
- **Verification**: the commands you ran and their actual results (suite counts, not
  "tests pass").

## Commits, pushing and attribution

- Only commit when asked, and only push or open the PR when the user explicitly asks.
  Never force-push a shared branch.
- Use the commit and PR attribution lines given in the current session's instructions
  (CLAUDE.md, memory or the system reminder) — do not hardcode a model name here.
- Use `gh pr create --base dev` once the user has asked for the PR.

## Useful specialists

- `money-path-reviewer` — before any order/payment/pricing/inventory PR
- `tenant-isolation-auditor` — before any API PR touching queries or guards
- `pii-boundary-auditor` — before any change touching customer data
- `ui-convention-enforcer` — before any `apps/web` or `packages/ui` PR
- `api-contract-checker` — when a change touches API routes the web app calls
