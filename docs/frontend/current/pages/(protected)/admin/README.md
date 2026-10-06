# Platform admin (`/admin/*`)

Super-admin console. Every page sits under `admin/+layout.server.ts`, which redirects to `/login?returnTo=…` without a session and to `/dashboard` unless `locals.user.role === 'super_admin'`. The backend `AdminController` (`@Controller('admin')`) is class-level `@Roles([SUPER_ADMIN])`. The layout also loads `GET /admin/stats` for the sidebar counters (businesses, users, active subscriptions) and the overview page. Shared admin pieces: `lib/components/admin/{admin-sidebar,activity-feed,bulk-action-bar}.svelte`, and `ImpersonationBanner` (see [auth-and-session.md](../../../global/auth-and-session.md)).

| Page | Route | One line |
|---|---|---|
| [Overview](page.md) | `/admin` | Platform KPIs, breakdowns, recent businesses/users, activity feed. |
| [AI providers](ai-providers/page.md) | `/admin/ai-providers` | Enable AI providers and models behind the Cloudflare AI Gateway, test reachability, sync OpenRouter models. |
| [Analytics](analytics/page.md) | `/admin/analytics` | Date-ranged platform orders/revenue, user and business growth, top businesses. |
| [Announcements](announcements/page.md) | `/admin/announcements` | CRUD and publish/unpublish of platform announcements. |
| [Audit logs](audit-logs/page.md) | `/admin/audit-logs` | Filtered, paged platform audit log with CSV export. |
| [Businesses](businesses/page.md) | `/admin/businesses` | Search/filter all tenants, bulk suspend/activate, CSV export. |
| [Business detail](businesses/[id]/page.md) | `/admin/businesses/:id` | Edit, suspend/activate, soft-delete, transfer ownership, impersonate owner, browse orders/payments/audit. |
| [Monitoring](monitoring/page.md) | `/admin/monitoring` | Live stats and system health (polled). |
| [Plans](plans/page.md) | `/admin/plans` | Subscription plan CRUD and archive. |
| [Settings](settings/page.md) | `/admin/settings` | Platform settings, including maintenance mode. |
| [Subscriptions](subscriptions/page.md) | `/admin/subscriptions` | All subscriptions: cancel, extend trial, change plan, bulk actions, export. |
| [Users](users/page.md) | `/admin/users` | All users: search/filter, bulk ban/unban, export. |
| [User detail](users/[id]/page.md) | `/admin/users/:id` | Role, profile, ban/unban, password reset, verify email, 2FA, sessions, impersonation, delete. |
| [Webhooks](webhooks/page.md) | `/admin/webhooks` | Inbound webhook event log with detail and retry. |

## Cross-cutting issues for the rebuild
- **FE-01:** all four admin CSV exports (`users`, `businesses`, `subscriptions`, `audit-logs`) fetch `/api/admin/.../export` (no `/v1`, relative to the frontend origin). They 404 everywhere. Build from the API base.
- **Mutations don't clear the client GET cache** (30 s, `lib/api/client.ts`). Pages that refetch through the browser client right after a write can get stale data.
- **Impersonation banner never appears.** It checks `document.cookie` for `admin_session_token`, but the backend sets that cookie `httpOnly`. There is no working UI to stop impersonation (`POST /admin/impersonate/stop`). The rebuild needs a server-readable impersonation flag (for example on the session or `/admin/impersonate/status`).
