# ocopus

Monorepo for the multi-tenant POS and billing platform (pnpm workspaces + Turborepo).

| Path | What |
|---|---|
| [`apps/api`](apps/api/README.md) | NestJS API (Prisma, PostgreSQL, Redis). Setup, scripts and env vars are in its README. |
| `packages/config` | Shared tsconfig, ESLint and Prettier presets |

```bash
pnpm install                          # Node 24 (.nvmrc), pnpm 10
pnpm turbo run typecheck test         # every workspace
pnpm --filter api start:dev           # API dev server on :3000
docker build -f apps/api/Dockerfile . # API image, from the repo root
```
