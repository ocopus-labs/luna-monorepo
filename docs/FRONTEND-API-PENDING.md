# Frontend API — Pending Endpoints

**Purpose:** UI that has been built ahead of its backend. Each entry records the exact contract the frontend already codes against, where the temporary mock lives, and what has to happen to cut over.

**Convention:** every mock lives under `frontend/src/lib/mock/` and exports the response types it fakes. Those exported types are the **contract** — build the backend to match them, then delete the mock and swap the import. The page itself should need no changes.

**Status legend:** 🔴 not started · 🟡 backend in progress · 🟢 shipped (remove the entry)

---

## Index

| #   | Endpoint | Consumer | Mock | Status |
| --- | -------- | -------- | ---- | ------ |
| _(none pending)_ |  |  |  |  |

---

## Adding an entry

1. Build the UI against a typed mock in `frontend/src/lib/mock/`.
2. Add a section here: request, response types, backend notes, cutover checklist.
3. Add the row to the index table.
4. On cutover, tick the checklist, delete the mock, and remove the entry.

---

## Shipped

Kept as a short record of what the pattern has produced, so a future entry can
follow the same route. Full detail lives in the code.

### `GET /api/v1/account/dashboard` — shipped 2026-07-19

Account-level portfolio rollup across every business the caller belongs to.

- Backend: `apps/api/src/modules/account/` (`account.service.ts` does the aggregation, `account.util.ts` the windowing/bucketing, both covered by specs).
- Frontend: `frontend/src/lib/api/account-dashboard.ts`; `period` now lives in a `?period=` search param driven by `dashboard/+page.ts`.
- Mock `frontend/src/lib/mock/account-dashboard.ts` deleted.

Two contract changes were made during cutover, both deliberate:

- **`currency` + `mixedCurrency` were added to the response.** The original contract had a bare `revenue: number`, but businesses each bill in their own currency and the platform deliberately does no FX conversion (`apps/api/src/lib/common/utils/money.util.ts`; `Order.fxRate` is always NULL). The endpoint therefore reports the **dominant** currency — the one carrying the most orders in the window — and **excludes** businesses billing in anything else rather than summing across them. `mixedCurrency` tells the UI to say so, which the dashboard renders as a note under the hero.
- **The path is `/api/v1/...`, not `/api/...`.** The global prefix is `api/v1` (`apps/api/src/main.ts`), which the original entry and `CLAUDE.md` both got wrong.

Known limits, deliberate:

- The window and chart buckets resolve in a single **account** timezone (the one most of the caller's businesses share), because the chart has one shared x-axis. Businesses in other zones have their day boundaries shifted by that offset. The per-business summary endpoint below uses each business's own zone.
- Revenue excludes `status = 'cancelled'` **and** soft-deleted orders. The per-business analytics endpoints don't exclude soft-deleted ones, so an account total can read slightly lower than the sum of its per-business dashboards. That looks like a bug in the older path, not here.
- Refunded orders still count their full `pricing.total` as revenue, matching every existing endpoint. `totals.refunds` reports the refund **count** separately.

### `GET /api/v1/account/businesses/summary` — shipped 2026-07-19

Per-business operational summary for the businesses grid; returns only what
`getUserBusinesses()` doesn't already carry.

- Backend: same module; memoised per user for 60s **inside the service**.
- Frontend: `dashboard/businesses/+page.ts`; mock `frontend/src/lib/mock/business-summary.ts` deleted.
- Search/filter/sort stayed client-side — fine to ~100 businesses.

Two things worth knowing:

- **Don't put `@HttpCacheTTL` on an `account/*` route.** That interceptor keys purely on request URL, so on a path with no `:businessId` discriminator it will serve the first caller's portfolio to every subsequent caller. Existing usages are safe only because their URLs contain a business id. Cache inside the service under the user id instead.
- **`alerts.kind: 'sync'` is never emitted.** There is no offline-order or sync-state concept in the schema, so it is omitted rather than fabricated. The kind stays in the union so the UI needs no change when that lands. `subscription` alerts attach to every business, because `Subscription` is keyed on `userId`, not `restaurantId`.
