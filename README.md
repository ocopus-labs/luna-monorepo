# ocopus

Monorepo for **Luna**, the multi-tenant POS and billing platform made by Ocopus Labs (pnpm workspaces + Turborepo). It started as a restaurant POS and is generalised for other business types (salons, gyms, clinics); launch is restaurant-only.

| Path | What |
|---|---|
| [`apps/api`](apps/api/README.md) | NestJS API (Prisma, PostgreSQL, Redis). Setup, scripts and env vars are in its README. |
| [`apps/marketing`](apps/marketing/README.md) | Public marketing site (Astro, static). |
| `packages/config` | Shared tsconfig, ESLint and Prettier presets |
| [`docs/`](docs/) | Product, audit and planning docs. Start with [`docs/CODEBASE-GUIDE.md`](docs/CODEBASE-GUIDE.md) and [`docs/MONOREPO-PLAN.md`](docs/MONOREPO-PLAN.md). The new web app is specified in [`docs/frontend/prd/`](docs/frontend/prd/). |
| [`.claude/`](.claude/README.md) | Claude Code agents, skills and hooks for this repo. [`CLAUDE.md`](CLAUDE.md) holds the project rules. |

```bash
pnpm install                          # Node 24 (.nvmrc), pnpm 10
pnpm turbo run typecheck test         # every workspace
pnpm --filter api start:dev           # API dev server on :3000
pnpm --filter marketing dev           # marketing site on :4321
docker build -f apps/api/Dockerfile . # API image, from the repo root
```

The old SvelteKit frontend (`ocopus-labs/frontend`) is archived and not part of this repo; `docs/frontend/current/` documents it at commit `b6504fd`. The pre-monorepo product README with the full feature matrix is in history at `666daae:README.md`.
