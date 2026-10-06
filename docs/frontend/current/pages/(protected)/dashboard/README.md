# `(protected)/dashboard`: account dashboard

Account-level pages, used outside any single business.

**Shared layout:**
- `dashboard/+layout.server.ts` loads `GET /business`, `GET /subscription/me`, `GET /franchise` and `GET /onboarding/incomplete` for every page here.
- `dashboard/+layout.svelte` mounts the sidebar plus the impersonation, announcement and subscription banners.
- The billing pages also share `billing/+layout.server.ts` (`GET /subscription/plans`, `GET /subscription/usage`) and the portal action in the header.
- Access is any signed-in user. See [app-shell.md](../../../global/app-shell.md) and [auth-and-session.md](../../../global/auth-and-session.md).

| Route | Doc | One line |
|---|---|---|
| `/dashboard` | [page.md](page.md) | Portfolio rollup across all businesses for a `?period=`, plus the resume-setup banner, franchises and upgrade prompt |
| `/dashboard/billing` | [billing/page.md](billing/page.md) | Current plan and the plan list. Upgrade and downgrade both start a Dodo checkout. Module catalogue. |
| `/dashboard/billing/invoices` | [billing/invoices/page.md](billing/invoices/page.md) | Links to the Dodo portal. Invoices aren't listed in-app. |
| `/dashboard/billing/usage` | [billing/usage/page.md](billing/usage/page.md) | Outlet, order and team limit meters, with alerts at 80% and 95% of the order limit |
| `/dashboard/businesses` | [businesses/page.md](businesses/page.md) | Business grid with today's overlay. Search, filter, sort, delete. |
| `/dashboard/notifications` | [notifications/page.md](notifications/page.md) | Email and push preference toggles (`/users/me/preferences`) |
| `/dashboard/security` | [security/page.md](security/page.md) | Change password, TOTP 2FA, sessions (Better Auth) |
| `/dashboard/settings` | [settings/page.md](settings/page.md) | Profile name and photo, preferences (silently dropped), account deletion (wrong endpoint) |
| `/dashboard/subscriptions/result` | [subscriptions/result/page.md](subscriptions/result/page.md) | Dodo checkout return. Polls `GET /subscription/me`, which the 30s cache breaks. |
| `/dashboard/subscriptions/success` | [subscriptions/success/page.md](subscriptions/success/page.md) | Legacy 307 to `/result`. `/subscriptions` (308 to billing) and `/subscriptions/cancelled` (307 to `/result`) have no page component. |

## Gaps across this group
- There's no in-app plan change. `/subscription/change-plan` is unused.
- There's no cancel UI. `cancelSubscription` is never called.
- There's no data export, consent or deletion-grace UI (`DELETE /users/me`, `POST /users/me/export`, `/users/me/consents*`). See FE-11 and §2 in `docs/api-audit/09-frontend-contract.md`.
