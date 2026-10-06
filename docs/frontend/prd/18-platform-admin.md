# PRD 18 — Platform admin and billing

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update). Platform switches other than maintenance mode are removed (BE-38 decision). **India-only launch** (FIX-LOG Decision 2026-10-06): plan prices and billing are in INR, money is formatted `en-IN`, business addresses are Indian (state + pincode); other currencies, countries and tax regimes are hidden in admin pickers at launch while the code stays generic.
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced sections: §4 capability map, §6 data fetching, §7 errors, §8 money paths & idempotency, §15 exports & URLs.

Two parts: **ADM** = the super-admin console (`/admin/*`); **BIL** = the account owner's billing and subscription flows (`/dashboard/billing*`, `/dashboard/subscriptions/*`).

## 1. Problem and goals

Admin actions that look final only edit the database (subscription cancel/change don't reach Dodo; webhook retry strands events), impersonation can't be seen or stopped, exports 404, and most platform switches do nothing. On the user side, every plan change opens a new Dodo checkout (double billing), a move to free 400s, and the result page polls through a cache and reports success with the old plan.

| # | Goal (measurable) |
|---|---|
| G1 | No user can end up with two paid subscriptions from the UI: plan changes only via `POST /subscription/change-plan`; checkout only from free (GAPS-30, IDT-11). |
| G2 | Subscription result is confirmed only by an uncached `GET /subscription/me` showing the target plan (`DASHBOARD-SUBSCRIPTIONS-RESULT-MF-01/02`). |
| G3 | Impersonation is visible in every protected shell and can always be stopped, from server state (GAPS-05, BE-08). |
| G4 | Every admin control has a real effect: admin subscription changes reach Dodo (BE-09), webhook retry stays in auto-retry (BE-10), no no-op settings are rendered (BE-38). |
| G5 | Every admin CSV export downloads in production (FE-01, GAPS-52). |

## 2. Personas and roles

| Capability | Who | Gate |
|---|---|---|
| Entire `/admin/*` console | platform `super_admin` only | layout redirect + `AdminController @Roles([SUPER_ADMIN])` |
| Impersonate a user | super admin; target not super admin; no active impersonation | `POST /admin/users/:id/impersonate` |
| Stop impersonation | the impersonating admin (from any shell) | `POST /admin/impersonate/stop` |
| Billing pages, plan change, cancel, portal, usage, invoices | any signed-in user (subscription is per user account, across owned businesses) | session |
| Business-scoped billing banner (grace, past due) | members of the business; actions for its owner | business context |

Sources: [admin README](../current/pages/(protected)/admin/README.md), [billing](../current/pages/(protected)/dashboard/billing/page.md#access).

## 3. Scope

- **In (ADM):** `/admin` overview, `/admin/businesses`, `/admin/businesses/:id`, `/admin/users`, `/admin/users/:id`, `/admin/subscriptions`, `/admin/plans`, `/admin/announcements`, `/admin/ai-providers`, `/admin/audit-logs`, `/admin/analytics`, `/admin/monitoring`, `/admin/webhooks`, `/admin/settings` (docs under [../current/pages/(protected)/admin/](../current/pages/(protected)/admin/README.md)); the impersonation banner in every protected shell; maintenance mode end-to-end with `/maintenance` behaviour for admins.
- **In (BIL):** `/dashboard/billing` ([doc](../current/pages/(protected)/dashboard/billing/page.md)), `/dashboard/billing/usage` ([doc](../current/pages/(protected)/dashboard/billing/usage/page.md)), `/dashboard/billing/invoices` ([doc](../current/pages/(protected)/dashboard/billing/invoices/page.md)), `/dashboard/subscriptions/result` ([doc](../current/pages/(protected)/dashboard/subscriptions/result/page.md)), `/dashboard/subscriptions/success` ([doc](../current/pages/(protected)/dashboard/subscriptions/success/page.md)), plus the plan-state banners shown in the account and business shells.
- **Out / non-goals:**
  - The 6 no-op platform settings (registration, email verification, max free businesses, default plan, support email, name) — removed unless BE enforces them (BE-38).
  - Undo of a scheduled cancel (no backend); trial UI (IDT-39: trials not implemented).
  - Per-business subscriptions (`GET /subscription/business/:id`) unless billing becomes per outlet (`DASHBOARD-BILLING-SA-03`).
  - Public pricing page (public PRD); account dashboard and account settings (account PRD).
  - Using the Better Auth admin client (all 15 admin-plugin endpoints are disabled).
  - `specific_plan` (plan-targeted) announcements: dropped at launch (Q39); the target option is not rendered.
  - Non-INR plan currencies, non-Indian business countries and non-GST tax regimes in admin pickers and filters: hidden at launch, code stays generic (FIX-LOG Decision 2026-10-06, India-only launch; Q71).
  - SMS settings, SMS usage metrics or SMS provider configuration: none at launch (FIX-LOG Decision 2026-10-06, SMS deferred).

## 4. User stories

| ID | Story |
|---|---|
| ADM-US-01 | As a super admin, I want to impersonate a business owner to debug, always see that I'm impersonating, and stop with one click. |
| ADM-US-02 | As a super admin, I want to ban a user with a reason (optionally timed) and know their sessions are revoked and the action audited. |
| ADM-US-03 | As a super admin, I want a cancel or plan change I make to actually change the customer's Dodo subscription. |
| ADM-US-04 | As a super admin, I want to retry a failed webhook and have it processed. |
| ADM-US-05 | As a super admin, I want to turn on maintenance mode knowing what it does, and keep using the admin console while it's on. |
| ADM-US-06 | As a super admin, I want live platform stats that are actually live. |
| BIL-US-01 | As a paying owner, I want to upgrade or downgrade in place, without being charged twice. |
| BIL-US-02 | As a paying owner, I want to cancel and keep my plan until the period I paid for ends. |
| BIL-US-03 | As an owner returning from checkout, I want a clear success, still-processing or failed result. |
| BIL-US-04 | As an owner, I want to see usage against limits and get to the right upgrade from an alert. |

## 5. Functional requirements

### 5.1 Admin shell, impersonation, maintenance

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ADM-FR-01 | `/admin/*` requires `super_admin`; others are redirected to `/dashboard` (no admin chrome flashes). Sidebar counters from `GET /admin/stats` load independently. | Non-admin GET `/admin/users` → 307 `/dashboard`; stats failure shows inline retry. | admin README, `ADMIN-MF-02` |
| ADM-FR-02 | **Impersonation banner from server state** (BE-08: impersonation status on the session or a status endpoint) in the admin, account, franchise and business shells: who is impersonating, the target, and expiry. Never read from `document.cookie`. | During impersonation every protected page shows the banner with target and expiry. | `ADMIN-MF-01`, `DASHBOARD-MF-01`, `ADMIN-USERS-SA-01`, GAPS-05, BE-08 |
| ADM-FR-03 | **Start** (`POST /admin/users/:id/impersonate`, confirm naming the target): on success wipe every client cache and store (00 sign-out cleanup without signing out the admin's server session), then **hard-navigate** to `/dashboard` or the business dashboard. **Stop** (`POST /admin/impersonate/stop`) from the banner: wipe caches again, hard-navigate to `/admin/users/:id`. Expiry reached → banner shows "Expired" and Stop. | After stop, no data of the impersonated user is present in memory or client storage (test); navigation is a full reload. | `ADMIN-BUSINESSES-ID-MF-05`, `ADMIN-USERS-MF-01`, GAPS-05, GAPS-06 |
| ADM-FR-04 | Impersonate hidden for super-admin targets and while an impersonation is active. | Target super admin: no control. | `users/[id]` rules |
| ADM-FR-05 | **Maintenance mode** toggle with a confirm stating the effect: every non-exempt API call returns 503 and non-admins land on `/maintenance`; exempt: `/api/auth`, `/api/v1/admin`, `/webhook`, `/health`. While on, a persistent "Maintenance is ON" banner shows across `/admin/*` with a one-click turn-off. | Enable → banner visible on all admin pages; disable from the banner works. | `ADMIN-SETTINGS-MF-02`, `-SA-01`, BE-55 |
| ADM-FR-06 | While maintenance is on, the admin shell calls only exempt endpoints (`/api/v1/admin/*`, `/api/auth/*`); the global 503→`/maintenance` redirect does not apply inside `/admin`. Announcements, business list and subscription calls are not made by the admin shell. | Maintenance on: navigating every admin page makes zero non-admin API calls; admin isn't redirected. | `ADMIN-SETTINGS-MF-03` |
| ADM-FR-07 | Platform settings page shows only enforced settings: at launch, maintenance mode only (BE-38 decision). Unsaved-changes guard; post-save re-read uncached. | No registration/email-verification/limits switches rendered. | `ADMIN-SETTINGS-MF-01`, `-MF-04`, BE-38, GAPS-40 |

### 5.2 Businesses

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ADM-FR-08 | List with search, status (incl. `deleted`), type filter from `packages/domain` (all business types, including those hidden at launch: the backend keeps them and pre-existing or test businesses can have them; restaurant-only launch, 00 `FND-FR-113`), sort (`sortBy`, `sortOrder`), pagination. | Type filter lists every `BUSINESS_TYPES` entry (CI diff). | `ADMIN-BUSINESSES-MF-02`, `-MF-03`, `-SA-01` |
| ADM-FR-09 | Bulk suspend/activate with a confirm; result lists failed ids with reasons, not just counts. | Bulk on 3 with 1 failure: failure row named. | `ADMIN-BUSINESSES-MF-03` |
| ADM-FR-10 | CSV export via the 00 §15 URL builder with the applied filters. | Prod-like split origin: download works. | `ADMIN-BUSINESSES-MF-01`, FE-01 |
| ADM-FR-11 | Detail edit sends the full `address` and `contact` objects (or the backend merges, BE-11); after save the page re-reads. | Edit only the phone: state, pincode and coordinates are unchanged after reload. | `ADMIN-BUSINESSES-ID-MF-01`, `-MF-02`, BE-11 |
| ADM-FR-12 | Status-aware actions: active → Suspend; suspended/inactive → Activate; deleted → **Restore** (`PATCH …/status {status:'active'}`). Delete copy says it's a soft delete and can be restored. | Deleted business shows Restore, not Suspend; copy has no "permanent". | `ADMIN-BUSINESSES-ID-MF-04`, `-SA-01`, GAPS-22 |
| ADM-FR-13 | Transfer ownership uses a user picker (`GET /admin/users?search=`), and the confirm discloses that the old owner becomes manager. | Picker finds by email; confirm text includes the demotion. | `ADMIN-BUSINESSES-ID-MF-03`, `-SA-02` |
| ADM-FR-14 | Orders, payments and audit tabs paginate (`page`, `limit=20`) with money per the business currency (INR, `en-IN`, at launch). Not-found vs server error distinguished. | Unknown id → 404 page; 500 → retry. Amounts render with lakh grouping (`₹1,23,456.00`). | `ADMIN-BUSINESSES-ID-MF-06` |

### 5.3 Users

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ADM-FR-15 | List with search, role, banned filters, sort and pagination; CSV export via 00 §15. | Export downloads in prod-like setup. | `ADMIN-USERS-MF-02`, `-MF-03` |
| ADM-FR-16 | **Ban** (`POST /admin/users/:id/ban {reason?, expiresIn?}`) with reason and optional duration (timed ban); copy states sessions are revoked, memberships untouched, the action is audited. **Unban** (`POST …/unban`). Not offered for super admins or yourself. Page re-reads; `banExpires` shown. | Ban with 1 day: badge "Banned until <date>"; user's sessions list empty after re-read. | FE-07 (done), `ADMIN-USERS-ID-SA-01`, `-MF-02` |
| ADM-FR-17 | Bulk ban/unban (`POST /admin/users/bulk-action`) is in launch scope (Q39): the backend revokes every selected user's sessions and writes one audit entry per user (IDT-22, IDT-23). The confirm states both; the result lists failed ids with reasons. Super admins and the caller are excluded from the selection. | Given 3 selected users, when bulk ban succeeds, then each user's sessions list is empty on re-read and the audit log has 3 `user.ban` entries (one per user). Bulk on 3 with 1 failure: the failure row is named. Super-admin rows have no checkbox. | IDT-23, IDT-22, Q39 |
| ADM-FR-18 | **Verify email** (`POST /admin/users/:id/verify-email`, audited) shown only when unverified; disable 2FA shown only when enabled; revoke one or all sessions. Each re-reads the user. | After verify, badge flips without reload. | `ADMIN-USERS-ID-MF-02`, FIX-LOG access batch (legacy verify removed) |
| ADM-FR-19 | Role picker offers real platform roles only (incl. `user` once BE-37 lands; until then `user` hidden). | No 400 from the role endpoint in E2E. | `ADMIN-USERS-ID-MF-03`, BE-37, GAPS-39 |
| ADM-FR-20 | Reset password: not offered until the returned temporary password works (IDT-21); instead "Send password reset code" via the email-OTP reset flow (BE-06 decision). | No temp-password dialog in the build unless IDT-21 is fixed. | `ADMIN-USERS-ID-MF-04`, IDT-21, BE-06 |
| ADM-FR-21 | Delete user: confirm; a refusal because the user owns active businesses shows the server message and links to the business list filtered by owner (BE-12 decision). | Owner with a business: refusal + link. | `ADMIN-USERS-ID-MF-05`, BE-12 |

### 5.4 Subscriptions and plans

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ADM-FR-22 | Admin cancel, change-plan and extend-trial call Dodo (BE-09). Until BE-09 ships these controls are **not shown** (launch waits). After BE-09: cancel offers both **"At period end" (default, preselected)** and **"Immediately"** (Q39), each with copy stating the outcome; change-plan picker excludes archived plans; every action requires a reason and re-reads the row. | With BE-09: admin change-plan → Dodo subscription shows the new product (staging check); row status re-read uncached. Cancel dialog opens with "At period end" selected; "At period end" → row shows `cancelAtPeriodEnd: true` with the plan unchanged; "Immediately" → row status `canceled` and Dodo shows the subscription cancelled (staging). | `ADMIN-SUBSCRIPTIONS-MF-01`, `-MF-03`, `-MF-04`, IDT-07, BE-09, Q39 |
| ADM-FR-23 | Filters: status (full enum from `packages/domain`), plan (`planId`); pagination; CSV export via 00 §15. | Status filter options CI-diffed. | `ADMIN-SUBSCRIPTIONS-MF-02`, `-SA-01` |
| ADM-FR-24 | Plans CRUD: feature keys from `packages/domain` (matching `@RequireFeature` and the tier map), currency fixed to INR at launch (the ISO picker is hidden; India-only launch), usage limits per metric where **blank = `null` = unlimited** and **`0` = not included** (Q39), `dodoProductId` required for paid plans with a warning that a wrong id breaks checkout (validation when BE adds it). Archive confirms with the active-subscriber count. | Archive dialog shows "12 active subscribers". New plan form shows currency "INR" read-only and no currency picker. Saving a limit left blank sends `null`; entering `0` sends `0` and the preview reads "Not included". | `ADMIN-PLANS-MF-01`..`-MF-04`, Q39, Q71, FIX-LOG 2026-10-06 |

### 5.5 Announcements, AI providers, audit logs, analytics, monitoring, webhooks

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ADM-FR-25 | Announcements CRUD + publish/unpublish, paginated. The `specific_plan` target is **not offered at launch** (Q39: plan-targeted announcements dropped; IDT-35); an existing `specific_plan` announcement is shown read-only with "Plan targeting isn't available". Datetime fields prefilled and saved in the admin's local timezone (stated next to the field). Delete confirm names the item. | Edit without changes: start/end times unchanged after save. The target select has no `specific_plan` option and no request body contains `targetMeta`. | `ADMIN-ANNOUNCEMENTS-MF-01`..`-MF-03`, `-SA-01`, `-SA-02`, IDT-35, Q39 |
| ADM-FR-26 | AI providers: enable providers/models, test reachability, sync OpenRouter models; every mutation followed by an uncached re-read (default-model side effects shown). Newly synced models default to disabled in the UI copy if the backend auto-enables (AI-11 note). | After sync, new models appear immediately. | `ADMIN-AI-PROVIDERS-MF-01`, `-MF-02`, AI-11 |
| ADM-FR-27 | Audit logs: filters (user via search picker, resource, action, date range) applied before export; export uses the applied filters via 00 §15; action/resource lists from `packages/domain` or free text. Rows link to user and business detail. | Export after changing filters without applying: uses applied filters (or disabled until applied). | `ADMIN-AUDIT-LOGS-MF-01`, `-MF-02`, `-SA-01` |
| ADM-FR-28 | Analytics: date range with presets and `start ≤ end`; inline error with retry; revenue breakdown (`GET /admin/revenue-breakdown`) in per-currency buckets (one INR bucket at launch, `en-IN`). | Invalid range disables Apply. Unit: a mixed-currency response renders separate buckets, never a sum. | `ADMIN-ANALYTICS-MF-01`, `-MF-02`, `-SA-01` |
| ADM-FR-29 | **Monitoring:** live stats (`GET /admin/live-stats`) and health (`GET /admin/health`) polled **uncached** every 10 s while visible, independently (one failing doesn't stop the other), paused when hidden. Money as per-currency buckets (INR at launch). | Network: a request every 10 s with no cache hit; tab hidden → no requests. | `ADMIN-MONITORING-MF-01`, `-MF-02`, `-SA-01`, GAPS-15 |
| ADM-FR-30 | **Webhooks:** list with every status incl. `pending_retry`; detail uncached. **Manual retry** shown only after BE-10 (re-runs the handler and stays in auto-retry); after retry, re-read the event and show the new status/attempt. | Without BE-10: no Retry. With BE-10: retry a failed `subscription.active` → status `processed` on re-read. | `ADMIN-WEBHOOKS-MF-01`..`-MF-03`, IDT-09, BE-10 |
| ADM-FR-31 | Overview: KPIs, type breakdowns (divide-by-zero guarded), recent businesses/users, activity feed with incremental `since` refresh. | Empty platform: 0% not NaN. | `ADMIN-MF-02`, `ADMIN-SA-01` |
| ADM-FR-32 | **Analytics KPI deltas:** each KPI (orders, revenue per currency, new users, new businesses) shows a delta vs the immediately preceding range of equal length, from a second `GET /admin/analytics?startDate&endDate` for that range. Revenue deltas are per currency bucket (one INR bucket at launch, `en-IN`), never across currencies. Direction is stated in text, not colour only. A failed prior-range call leaves the KPIs without deltas. A prior value of 0 shows "new", never a percentage. | Range 1–7 Oct: the network log shows a second call for 24–30 Sep. Orders 120 vs 100 renders "+20 (+20%) vs previous 7 days". Prior 0 renders "new". Force the prior call 500: KPIs render without deltas. | `ADMIN-ANALYTICS-SA-02`, design-refs R10 |
| ADM-FR-33 | **Top-business drill-in:** each top-business row (name, type, orders, revenue in the business's own currency) links to `/admin/businesses/:id` using the `id` already in `topBusinesses[]`. "View details" on the New users and New businesses KPIs opens `/admin/users` and `/admin/businesses`. | Clicking a top-business row opens that business's admin detail page; the row is keyboard-focusable and announced as a link. | `ADMIN-ANALYTICS-SA-03`, design-refs R09 |

### 5.6 Billing (BIL)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| BIL-FR-01 | Plan state from uncached `GET /subscription/me` only; re-read after every billing action and on page focus. Status badge covers the full status enum (`packages/domain`), incl. `past_due`, `canceled`, scheduled cancel. | Every status renders a label; no raw strings. | `DASHBOARD-BILLING-MF-04`, `-MF-05`, `DASHBOARD-BILLING-INVOICES-MF-02` |
| BIL-FR-02 | **Plan change** between paid plans (or free → paid when the user already has an active paid Dodo subscription) calls `POST /subscription/change-plan {planSlug}`. Response `{message}` = changed in place → show "Change requested; confirming…" and poll (BIL-FR-08). Response `{checkoutUrl}` is followed **only** when the current subscription is free or canceled; otherwise show "We couldn't change your plan in place — contact support" (prevents IDT-11 double billing). | Active Pro → Business: one change-plan call, no checkout navigation. Past-due user: no checkout opened. | `DASHBOARD-BILLING-MF-01`, `-SA-01`, GAPS-30, IDT-11 |
| BIL-FR-03 | `POST /subscription/checkout` is called only when the user has no active paid subscription. | Unit: billing controller refuses to call checkout when `me.plan` is paid and status ∈ {active, past_due, trialing}. | `DASHBOARD-BILLING-MF-01`, IDT-11 |
| BIL-FR-04 | `past_due`: plan change is disabled; the primary action is "Update payment method" (portal). | Past-due: plan buttons disabled with reason; portal CTA present. | `DASHBOARD-SA-02`, IDT-11 |
| BIL-FR-05 | **Move to free = cancel**: confirm dialog stating the paid plan stays active until `currentPeriodEnd` (date in the user's timezone) and what is lost after (features over the free tier enter grace read-only). Calls `POST /subscription/cancel`; then shows "Cancels on <date>" from `cancelAtPeriodEnd` + `currentPeriodEnd`. Handle 400 (already free) and 404 (none). Requires IDT-06 (cancel at period end at Dodo) before launch. | After cancel, `me` shows `cancelAtPeriodEnd: true` and the plan unchanged until the date (staging: Dodo shows cancel at next billing date). | `DASHBOARD-BILLING-MF-02`, `-MF-03`, `-SA-02`, IDT-06 |
| BIL-FR-06 | Downgrade copy matches what change-plan does (Dodo prorates immediately); no "takes effect at period end" promise for downgrades. | Copy reviewed against `subscription.service.ts`. | `DASHBOARD-BILLING-MF-02` |
| BIL-FR-07 | Before leaving for checkout (or after a change-plan request), store the **target plan slug** with a timestamp in the storage registry (scope user, cleared on confirmation or after 24 h). | Target survives the Dodo redirect; cleared after success. | `DASHBOARD-SUBSCRIPTIONS-RESULT-SA-01`, GAPS-51 |
| BIL-FR-08 | **Result page** (`/dashboard/subscriptions/result?from=checkout`, path fixed by the backend): poll `GET /subscription/me` **uncached** with backoff (1 s, 2 s, 4 s … max 15 s, total 2 min). Success only when `me.plan.slug === target`. Dodo return params (`subscription_id`, `status`) short-circuit failed/cancelled. Timeout → "Still processing" with manual Re-check (never "cancelled"). `past_due` → payment-failed outcome with portal link. On success, invalidate account and business layout data (plan badge, features). | Webhook arrives at 20 s: page flips to success without reload. No webhook in 2 min: "Still processing" + Re-check. Upgrade from paid: old plan never shown as success. | `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-01`..`-MF-05`, `-SA-02`, GAPS-15 |
| BIL-FR-09 | Result actions link to `/dashboard/billing`, `/dashboard`, `/dashboard/businesses`; "Contact support" uses `mailto:PUBLIC_SUPPORT_EMAIL`. `/dashboard/subscriptions` 308s to billing; `/dashboard/subscriptions/success` and `/cancelled` are server-only redirects to result, query preserved (no page component). | GET `/dashboard/subscriptions/success?x=1` → 307 to result with `x=1`. | `-RESULT-MF-06`, `DASHBOARD-SUBSCRIPTIONS-SUCCESS-MF-01` |
| BIL-FR-10 | **`returnUrl` restricted:** the client never sends a `returnUrl` (backend default) or sends only `${origin}/dashboard/subscriptions/result`; the backend allowlists frontend origins (BE-39). | Contract test: checkout body has no foreign `returnUrl`; staging: `https://evil.com` → 400. | IDT-38, BE-39, GAPS-02 |
| BIL-FR-11 | Payment portal (`POST /subscription/portal`): open a blank tab synchronously on click, then set its location to `url`; if blocked or `url` empty, navigate the current tab or show an error. | Popup blockers don't swallow the portal (Chrome/Safari test). | `DASHBOARD-BILLING-MF-06`, `-INVOICES-MF-01` |
| BIL-FR-12 | Plans list error state with retry (never "no plans"). Contact-for-plan (enterprise) uses the tier's contact link or `mailto:`. | Force plans 500: retry state. | `DASHBOARD-BILLING-MF-07`, BE-07 decision |
| BIL-FR-13 | **Usage** (`GET /subscription/usage`) re-read uncached when the tab opens; inline retry on failure; limit semantics from the contract, confirmed (Q39): **`null` = unlimited, `0` = not included** (per `usage-tracking.service.ts`). A metric with limit `0` shows "Not included" and an upgrade CTA, never a 0/0 bar or a percentage. Alert CTAs start the plan-change flow (BIL-FR-02) with the suggested plan preselected. | Limit `0` renders "Not included" with an upgrade CTA; limit `null` renders "Unlimited" with no bar; limit `10` with 5 used renders "5 of 10" (50 %). No `NaN`/`Infinity` in the DOM. | `DASHBOARD-BILLING-USAGE-MF-01`..`-MF-03`, `-SA-01`, Q39 |
| BIL-FR-14 | **Invoices** page: portal entry (BIL-FR-11); scheduled-cancel date and links to plan/cancel actions; "See plans" when no billing account. | Scheduled cancel visible on invoices page. | `DASHBOARD-BILLING-INVOICES-SA-01` |
| BIL-FR-15 | Plan-state banners in the account and business shells: `past_due` (portal link), cancel scheduled (date), feature grace read-only (`FEATURE_GRACE_READONLY`, with expiry). Critical banners return per billing event (not dismissed forever). | Past-due banner reappears after a new failed charge even if dismissed before. | `DASHBOARD-SA-02`, GAPS-37, GAPS-51 |
| BIL-FR-16 | "Manage modules" links to the business features settings for owned businesses. | Link targets `/{type}/{slug}/settings/features`. | billing User actions |
| BIL-FR-17 | **Plan cards from plan rows** (replacing the static `TIER_COPY`): one selectable card per plan from `GET /subscription/plans`, current plan marked, price in INR (`en-IN`), and each limit (`maxLocations` outlets, `maxTeamMembers` team members, `maxOrdersPerMonth` orders per month) with the user's current usage from `GET /subscription/usage` beside it, using BIL-FR-13 semantics (`null` = Unlimited, `0` = Not included). Included features come from the plan's `features`, labelled from `packages/domain`. On a card whose limit is below current usage, the card lists each limit that would be exceeded ("You have 3 outlets; this plan allows 1") before the user can pick it; picking still runs BIL-FR-02 / BIL-FR-05. If usage fails to load, cards render limits without usage and no exceed warning. | Given usage of 3 outlets and 12 team members, the Starter card (1 outlet, 5 members) shows both exceed warnings; the Business card (unlimited outlets) shows "Unlimited" and no warning. A plan with `maxOrdersPerMonth: 0` shows "Not included". No copy comes from a hard-coded tier table (grep test). | `DASHBOARD-BILLING-SA-04`, Q39, design-refs R13 |

## 6. Data and contracts

**Admin (all `/api/v1/admin`, super admin):** `GET /stats`, `/activity-feed?since&limit`, `/analytics?startDate&endDate`, `/revenue-breakdown`, `/live-stats`, `/health`; businesses `GET /businesses?page&limit&status&type&search&sortBy&sortOrder`, `GET/PATCH/DELETE /businesses/:id`, `PATCH /businesses/:id/status`, `POST /businesses/:id/transfer-ownership`, `POST /businesses/bulk-action`, `GET /businesses/:id/{orders,payments,audit-logs}`, `GET /businesses/export`; users `GET /users?…`, `GET /users/:id`, `PATCH /users/:id/{profile,role}`, `POST /users/:id/{ban,unban,verify-email,disable-2fa,impersonate}`, `GET/DELETE /users/:id/sessions[/:sessionId]`, `DELETE /users/:id`, `POST /users/bulk-action`, `GET /users/export`; `POST /impersonate/stop`; impersonation status (BE-08); subscriptions `GET /subscriptions?page&limit&status&planId`, `PATCH /subscriptions/:id/{cancel,change-plan,extend-trial}`, `POST /subscriptions/bulk-action`, export; plans `GET/POST /plans`, `PATCH /plans/:id`, `PATCH /plans/:id/archive`; announcements `GET/POST /announcements`, `PATCH/DELETE /announcements/:id`, `PATCH /announcements/:id/publish`; AI `GET /ai/providers`, `PATCH /ai/providers/:slug`, `POST /ai/providers/:slug/test`, `GET /ai/models`, `PATCH /ai/models/:id`, `POST /ai/models/sync`; `GET /audit-logs?…`, export; webhooks `GET /webhooks?…`, `GET /webhooks/:id`, `POST /webhooks/:id/retry`; `GET/PATCH /settings`.

**Billing (`/api/v1/subscription`):** `GET /me`, `GET /plans`, `GET /usage`, `POST /change-plan {planSlug}` → `{message} | {checkoutUrl, message}`, `POST /checkout {planSlug}` → `{checkoutUrl}`, `POST /cancel`, `POST /portal` → `{url}`. Announcements for shells: `GET /announcements/active`, `POST /announcements/:id/dismiss`.

**Contract types:** `Subscription {status, plan, cancelAtPeriodEnd, currentPeriodEnd, dodoSubscriptionId?}`, `SubscriptionStatus` enum, `Plan {slug, tier, price, currency /* INR at launch */, features[], limits: Record<metric, number|null>, dodoProductId?, archived}`, `Usage {metric, used, limit: number|null /* null = unlimited, 0 = not included */}`, `ImpersonationState {active, adminId, targetUserId, targetName, expiresAt}` (BE-08), `WebhookEvent {status: pending|processed|failed|pending_retry, retryCount}`, `AdminUser {role, banned, banReason, banExpires, emailVerified, twoFactorEnabled}`, per-currency money buckets.

- **Domain constants:** platform roles, business types, subscription statuses, plan feature keys (from `@RequireFeature` + tier map), webhook statuses/providers, audit actions/resources, ISO currencies (launch set INR; others hidden), announcement targets (launch set excludes `specific_plan`).
- **Validation:** ban reason ≤ 500, `expiresIn` ≥ 0; plan price ≥ 0 (paise integer), currency INR at launch, usage limit integer ≥ 0 or `null`, `dodoProductId` required for paid; announcement window `start < end`; date ranges `start ≤ end`.
- **Client state:** keys `admin:*` per page; no shared GET cache; pollers (monitoring, result page) bypass every cache. Storage registry: `billing.targetPlan` (scope user, TTL 24 h). Impersonation start/stop runs the full client wipe.
- **Realtime:** none; polling only.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Maintenance on | Offline |
|---|---|---|---|---|---|---|
| Admin pages | skeleton | per list | inline retry | redirect | banner; exempt calls only | banner; mutations disabled |
| Monitoring | skeleton | — | per panel, polling continues | — | works | polling paused |
| Billing | skeleton | "No billing account yet" | retry | n/a | `/maintenance` (non-admin) | banner |
| Result | "Confirming your plan…" | — | "Still processing" + Re-check | n/a | — | pause polling, resume online |

| Code / status | Behaviour |
|---|---|
| 503 `{maintenance:true}` | Non-admin: `/maintenance`. Inside `/admin`: never redirect (ADM-FR-06). |
| `RATE_LIMITED` / 429 | Countdown on the trigger. |
| 400 on checkout (no `dodoProductId`) | "This plan can't be purchased right now" + support. |
| 400/404 on cancel | "You're on the free plan" / "No subscription to cancel". |
| `PLAN_FEATURE_REQUIRED` (elsewhere) | Deep link into BIL-FR-02 with the needed tier preselected. |
| Delete-user refusal (owns businesses) | ADM-FR-21. |

## 8. Non-functional requirements

- **Security:** admin console only for `super_admin`; impersonation start/stop always wipe client state and hard-reload; no admin actions via the Better Auth admin client; exports built with the URL builder, never tokens in URLs.
- **Audit:** every admin mutation is audited server-side (IDT-22); destructive admin actions require a reason where the API accepts one.
- **Money:** platform totals as per-currency buckets; never summed across currencies. Launch: INR, `en-IN` formatting (lakh grouping).
- **Billing safety:** no code path can call checkout while a paid subscription is active (BIL-FR-03 unit test is a release gate).
- **Accessibility:** all destructive admin confirms have Cancel first-focused; impersonation banner is a landmark (`role="region"`, labelled) reachable by skip link; result page announces status changes via `aria-live`.
- **Timezone:** admin dates in the admin's local zone (stated); billing dates in the user's zone.

## 9. Edge cases

1. Webhook for a plan change arrives before the user returns from checkout → result page succeeds on first poll.
2. Webhook never arrives → "Still processing" after 2 min; Re-check later succeeds; target cleared after 24 h.
3. User changes plan twice quickly → second request disabled while the first is unconfirmed.
4. Impersonation expires while the admin is mid-action → next call 401/expired → banner "Expired" with Stop; no silent fallback to the target's session.
5. Admin turns maintenance on from a second tab → the first tab's next non-admin call (if any) 503s; admin shell stays on `/admin`.
6. Admin bans themselves (forced) → server rejects; message shown.
7. Business restored from `deleted` whose owner was anonymised → transfer prompt.
8. Plan archived with active subscribers → existing subs keep the plan; picker hides it for new changes.
9. Cancel scheduled, then the user upgrades → change-plan behaviour per backend; banner updates from `me`.
10. Free user with a lingering canceled paid row → checkout allowed (no active paid subscription).

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Every plan change opens a new checkout (`DASHBOARD-BILLING-MF-01`) | change-plan; checkout only from free | Double billing |
| Move to free 400s (`-MF-03`) | Cancel flow at period end | Works |
| Result polls through cache; old plan = success; timeout = cancelled (`-RESULT-MF-01..03`) | Uncached, target-plan match, still-processing | Correct outcome |
| Portal popup blocked (`-MF-06`) | Synchronous open | Works |
| Impersonation invisible/unstoppable (`ADMIN-MF-01`, `ADMIN-USERS-MF-01`) | Server state banner, stop with wipe | Safety |
| Admin cancel/change DB-only (`ADMIN-SUBSCRIPTIONS-MF-01`) | Reach Dodo (BE-09) or hidden | No silent billing |
| Webhook retry strands events (`ADMIN-WEBHOOKS-MF-01`) | Hidden until BE-10 | IDT-09 |
| 6 no-op switches (`ADMIN-SETTINGS-MF-01`) | Removed | BE-38 decision |
| Admin locked to `/maintenance` by own calls (`-MF-03`) | Exempt calls only in admin shell | Can turn it off |
| Monitoring poll cached (`ADMIN-MONITORING-MF-01`) | Uncached | Live |
| Exports 404 (FE-01) | URL builder | Works |
| Edit wipes address (`ADMIN-BUSINESSES-ID-MF-01`) | Full objects / BE-11 | Data safety |
| Temp password that doesn't work (IDT-21) | Email-OTP reset | Works |
| Admin analytics has no deltas or drill-ins; billing plan cards use static `TIER_COPY` (`ADMIN-ANALYTICS-SA-02/03`, `DASHBOARD-BILLING-SA-04`) | Design-reference additions: prior-range KPI deltas and top-business links (ADM-FR-32/33); plan cards built from plan rows with usage and exceed warnings (BIL-FR-17) | design-refs R09, R10, R13 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Need | Status |
|---|---|---|
| BE-08 | Impersonation status on the session or an endpoint | queued (blocks ADM-FR-02/03 and impersonation itself) |
| BE-09 | Admin cancel / change-plan / extend-trial call Dodo (IDT-07) | queued (controls hidden until then) |
| BE-10 | Manual webhook retry re-runs the handler, stays in auto-retry (IDT-09) | queued |
| BE-11 | Admin business edit merges `address`/`contact` | queued |
| BE-37 | Admin role endpoint accepts `user` | queued |
| BE-38 | Remove the 6 no-op settings | **decided** (remove) |
| BE-39 | Allowlist `CreateCheckoutDto.returnUrl` (IDT-38) | queued |
| BE-55 | Maintenance guard exempts `/api/v1/admin` (IDT-29) | done (`8c9e52f`) |
| IDT-06 | User cancel = cancel at next billing date at Dodo | queued (Subscriptions/Dodo batch); blocks BIL-FR-05 |
| IDT-11 | Reject checkout when already subscribed; change-plan never falls back to a second checkout for past_due/trialing | queued |
| IDT-08, IDT-10a | Re-subscribe clears grace; renewal doesn't create a free row | queued |
| IDT-21 | Admin reset password stores a working temp password | not queued (MEDIUM, Phase 3) — ADM-FR-20 uses the OTP reset instead |
| IDT-22, IDT-23 | Every admin action audited; bulk ban revokes sessions and audits each user | **decided in launch scope** (Q39), not queued; blocks ADM-FR-17 (the access batch fixed single ban/unban only) |
| BE-09 (Q39) | Admin cancel supports both `atPeriodEnd` (default) and immediate | **decided**, part of BE-09 |
| BE-40 | Validate currency ids (launch set INR) | queued |
| BE-06 | Email-OTP password reset | decided |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q39 (admin cancel) → offer both "at period end" (default) and "immediately" (ADM-FR-22).
- Resolved: Q39 (bulk ban) → bulk ban revokes sessions and audits each user; fixed before launch (ADM-FR-17, IDT-22/23).
- Resolved: Q39 (plan-targeted announcements) → dropped at launch (ADM-FR-25, §3).
- Resolved: Q39 (usage limit) → `0` = not included; `null` = unlimited (BIL-FR-13, ADM-FR-24).
- Resolved: Q71 → India only at launch: INR plan prices, `en-IN`, Indian addresses (§ scope, ADM-FR-14, ADM-FR-24).

## 12. Release criteria

- [ ] E2E (staging Dodo test mode): Pro → Business via change-plan, one Dodo subscription, result page confirms on target plan.
- [ ] E2E: cancel → `cancelAtPeriodEnd`, plan kept until period end (with IDT-06).
- [ ] Unit: checkout never called with an active paid subscription; `checkoutUrl` from change-plan ignored when paid.
- [ ] E2E: result page with delayed webhook (20 s) succeeds; no webhook → still processing.
- [ ] E2E: impersonate → banner in all four shells → stop → full reload, no target data in storage.
- [ ] E2E: maintenance on → admin navigates every admin page without redirect and turns it off.
- [ ] E2E: every admin export downloads (split origin).
- [ ] E2E: ban with expiry → sessions revoked, audited, badge shows expiry.
- [ ] E2E: bulk ban of 3 users → every session revoked, 3 audit entries (with IDT-22/23).
- [ ] E2E (with BE-09): admin cancel "At period end" (default) and "Immediately" each produce the stated outcome at Dodo.
- [ ] E2E: usage page renders limit `0` as "Not included" and `null` as "Unlimited"; plan editor round-trips both.
- [ ] Build check: no `specific_plan` announcement target; no currency picker in the plan editor; amounts formatted `en-IN`.
- [ ] Build check: no Better Auth admin-client import; no no-op settings rendered.
- [ ] a11y: axe clean on admin and billing pages; banners and result status announced.
