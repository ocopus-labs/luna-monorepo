# Frontend functional spec (current app → rebuild)

This is the functional inventory of the current SvelteKit app (`frontend/`). It is the source of truth for the rebuild: SvelteKit 2 + Svelte 5 runes, shared packages in the monorepo, and our own components on Bits UI.

**In scope:** what each page does, who can reach it, the data it loads, its client state, user actions and the API calls behind them, its UI states, realtime behaviour, validation rules, and navigation.
**Out of scope:** layout, styling, visual design and component choice. Those are decided fresh in the rebuild.

**Visual references:** [design-refs/](design-refs/README.md) holds the screenshots chosen for the rebuild (R01–R15). The index records what to adopt, what to adapt and what not to copy from each one, and maps them to pages. Each affected page doc links its references under `## Design references`. They are inspiration, not spec: behaviour still comes from the PRDs. Charts use EvilCharts for Svelte (PRD 00 `FND-FR-115`).

Snapshot of `ocopus-labs/frontend@dev` (`eb5d791`) plus the audit fix branch, 2026-10-06. API paths are relative to `/api/v1` unless noted.

**Paths to the old app.** The old frontend is archived and is not in this monorepo. Every `frontend/...` path in `current/`, `_review/` and `GAPS.md` means `ocopus-labs/frontend@b6504fd:<path>` (for example `frontend/src/lib/api/order.ts` is `ocopus-labs/frontend@b6504fd:src/lib/api/order.ts`). Backend paths in these docs point into this repo (`apps/api/...`). `_coverage.js` needs a checkout of that commit: `FRONTEND_DIR=<checkout> node docs/frontend/_coverage.js`.

**Decision (2026-10-06):** the current frontend will not ship, and launch waits for the rebuild. The current app gets no more fixes. Every bug and gap recorded here is a requirement for the rebuild, captured in `prd/`.

## Two layers

1. **`prd/`: what the new frontend must do.** One PRD per product area. Each covers:
   - problem and goals, personas, scope and non-goals
   - user stories
   - numbered functional requirements (`<AREA>-FR-nn`) with acceptance criteria
   - non-functional requirements
   - edge cases
   - **changes vs. today**

   Scope is parity with the current app plus everything the API audit fixed or found missing. Planned features that aren't built yet are out of scope.
2. **`current/`: what the current app does today,** bugs included. This is the page-by-page and cross-cutting inventory below. PRDs link into it for the exact current behaviour. 

## Structure

| Path | Contents |
|---|---|
| [current/global/](current/global/) | Cross-cutting concerns: app shell logic, auth/session, business context, permissions and feature gating, API client and caching, realtime, client state and storage, offline, formatting/i18n, errors, PWA, domain constants. |
| `current/pages/<route>/page.md` | One file per `+page.svelte`, mirroring `frontend/src/routes`, including route groups like `(protected)`. For example, `/[business]/[slug]/orders/[orderId]` is documented at `current/pages/(protected)/[business]/[slug]/orders/[orderId]/page.md`. |
| [GAPS.md](GAPS.md) | Prioritised cross-cutting gaps for the rebuild (GAPS-nn), the backend dependencies it needs (BE-nn, with status and open decisions), dead code not to port, and out-of-scope features. Start here before writing a PRD. |
| [design-refs/](design-refs/README.md) | Visual references R01–R15: images, adopt/adapt notes, page → reference map, chart mapping. |
| [_TEMPLATE.md](_TEMPLATE.md) | The section layout every page doc follows. |
| [_coverage.js](_coverage.js) | Run `node docs/frontend/_coverage.js` from the repo root. It lists routes that have no page doc, and `lib/api` functions that no doc names. |

### `current/global/` files

Page docs link to these exact names:

| File | Topic |
|---|---|
| `app-shell.md` | Layout loads and guards, redirects, nav gating rules, search, shortcuts, error page, maintenance |
| `auth-and-session.md` | Staff and customer auth clients, SSR session, 401 handling, 2FA, impersonation |
| `business-context.md` | Business resolution, context payload, switcher, business-type adaptation |
| `permissions-and-features.md` | Roles, permission and feature gating, upgrade prompts, grace period |
| `api-client.md` | Client, base URL, GET cache, errors, export bypasses, module table |
| `realtime.md` | Socket.IO contract, rooms, consumers, polling fallbacks |
| `client-storage.md` | Stores and runes modules, every storage key, framework coupling |
| `offline.md` | Offline queue and replay |
| `formatting.md` | Money, currency, timezone, status mappings, i18n, sounds |
| `errors.md` | Error surfacing, error codes handled vs. required, notifications, announcements |
| `domain-constants.md` | Every enum/constant: location, backend source of truth, match status, share or frontend-only |
| `pwa-and-platform.md` | PWA caching, manifest, env vars, proxy, adapter |

## Page index

119 pages across these route groups:

| Group | Pages | Area |
|---|---|---|
| `(auth)` | 5 | Staff sign-in, registration, password reset, email verification |
| `(public)` | 11 | Marketing pages, public order display board, delivery and waitlist tracking |
| `(order)` | 3 | QR table ordering, checkout, order tracking |
| `order-online` | 3 | Online storefront, checkout, customer account |
| `maintenance` | 1 | Maintenance mode |
| `(protected)/dashboard` | 10 | Account dashboard, billing, subscriptions, security, notifications |
| `(protected)/business/setup` | 1 | Onboarding wizard |
| `(protected)/franchise` | 9 | Franchise management |
| `(protected)/admin` | 14 | Platform admin |
| `(protected)/[business]/[slug]` | 62 | The tenant app: POS, orders, KDS, tables, menu, inventory, customers, team, expenses, appointments, assistant, settings, … |

Each group's directory under `current/pages/` has its own `README.md` listing its pages with one line each.

## Rebuild requirements that are not in the current app

These come from the backend pre-launch fixes (see `docs/api-audit/FIX-LOG.md`). The current UI doesn't handle them, but the new one must:
- **Error codes** must be handled, not only shown as `message`:
  - Business: `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`
  - Team: `TEAM_SELF_EDIT`, `TEAM_TARGET_SENIOR`, `TEAM_OWNER_REQUIRED`, `TEAM_ROLE_ESCALATION`, `TEAM_PERMISSION_ESCALATION`, `TEAM_FRANCHISE_OUTRANKS`
  - Ownership: `LAST_OWNER`, `LAST_FRANCHISE_OWNER`, `FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED`, `FRANCHISE_INACTIVE`
  - Access: `API_KEY_ROLE_REQUIRED`, `PLAN_FEATURE_REQUIRED`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`
  - Orders and payments: `PAID_ORDER_EDIT_REQUIRES_MANAGER`, `REFUND_REQUIRED`, `GATEWAY_REFUND_FAILED`, `GATEWAY_REFUND_PENDING`, `PAYMENT_NOT_APPLIED`, `PAYMENTS_UNAVAILABLE`, `GATEWAY_METHOD_NOT_MANUAL`
- **POS totals** come from `POST /business/:businessId/orders/quote`. Never compute tax on the client.
- **Self-reported customer payments** need a confirm/reject flow: `POST …/payments/self-reports/:paymentId/{confirm,reject}`, pinned by `expectedUpdatedAt`.
- **Gateway payment results** (Razorpay/Stripe, online and POS) need retry with backoff and a "don't charge again" state. The response must never be re-requested after money was taken.
- **Public order display** uses `join:display <slug>` → `display:changed {orderId, status}`.
- **Pollers** must not go through a shared GET cache (FE §4 in `docs/api-audit/09-frontend-contract.md`).
- **Role-gated UI:**
  - The API-keys page is for owners and managers, on plans with `api` only.
  - Managers' invite role picker offers only staff (VIEWER removed, decision 2026-10-07).
  - The permission editor must be able to revoke role defaults.
- **Exports and auth-adjacent calls** must build URLs from the API base. FE-01..05 were broken by relative `/api/...` paths.
