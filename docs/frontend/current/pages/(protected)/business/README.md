# `(protected)/business`: onboarding

This group has one page: the wizard that creates a business or a franchise location. It renders full-screen, outside the dashboard layout. Access is any signed-in user (see [app-shell.md](../../../global/app-shell.md)).

| Route | Doc | One line |
|---|---|---|
| `/business/setup` | [setup/page.md](setup/page.md) | Six-step wizard: essentials (create), features, menu, tables, payment and tax, launch. Progress is resumable (localStorage, then `PATCH /business/:id/onboarding`). `?franchise=` creates the business under a franchise. |

**Parity contract:** the business-type picker must match the backend `BUSINESS_TYPES` (10 types). `frontend/scripts/check-business-types.mjs` checks this. See [domain-constants.md](../../../global/domain-constants.md).
