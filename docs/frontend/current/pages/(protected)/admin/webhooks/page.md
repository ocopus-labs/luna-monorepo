# Admin: webhook events

- **Route:** `/admin/webhooks` · **File:** `frontend/src/routes/(protected)/admin/webhooks/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / integrations

## Purpose
Inspect incoming payment-provider webhook events (Dodo, Razorpay, Stripe), view payload and error, and retry failed events.

## Access
- **Who:** global `super_admin` (admin layout guard; others → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.

## Inputs
- **Query params:** `page` (1), `limit` (50), `provider` (`dodo`/`razorpay`/`stripe`), `status` (`pending`/`processed`/`failed`), `eventType` (free text), `startDate`, `endDate`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/webhooks?page&limit&provider&status&eventType&startDate&endDate` (`lib/api/admin.ts#getAdminWebhooks`) | `{data[], total, page, totalPages}` | `depends('app:webhooks')`. |
| open row | `GET /admin/webhooks/:id` (`#getAdminWebhookDetail`) | Full event incl. `payload`, `errorMessage`, `retryCount`, `processedAt` | Client cache 30 s. |

## Client state
- Filters: `providerFilter`, `statusFilter`, `eventTypeFilter`, `startDate`, `endDate`.
- Detail panel: `detailSheetOpen`, `selectedEvent`, `isLoadingDetail`.
- Retry: `retryDialogOpen`, `retryTargetId`, `retryTargetEventId`, `isRetrying`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Filter provider / status | — | `goto(?…&page=1)` | reload | — |
| Filter event type | Enter or blur/change on the field | `goto(?eventType=…)` | | |
| Apply date range | — | `goto(?startDate&endDate)` | | |
| Paginate | `totalPages > 1` | `goto(?page=n)` | | |
| View detail | — | `GET /admin/webhooks/:id` | Panel shows event | Toast; panel closes |
| Retry | `status === 'failed'`; confirm | `POST /admin/webhooks/:id/retry` (`#retryAdminWebhook`) | Toast "queued for retry"; re-fetch detail if open; `invalidate('app:webhooks')` | Toast with message |

## UI states
- **Empty:** no events → empty row. Total count shown.
- Row: provider, event type, status, retry count (when > 0), processed time.
- Detail: provider, status, type, retry count, created/processed times, event id, error message (if any), pretty-printed JSON payload.

## Realtime
None.

## Validation rules
- Server: retry allowed only when `status === 'failed'`.

## Navigation
- **Reached from:** admin sidebar; monitoring webhook-health widget.

## Known issues and rebuild notes
- **Manual retry does nothing (verified, `admin.service.ts#retryWebhookEvent`):** it sets `status: 'pending'`, `retryCount + 1`, clears the error. The automatic retry cron (`dodo-webhook-retry.service.ts`, every minute) only picks up `failed` events with `retryCount < MAX`, and nothing re-processes `pending`. A manual retry can therefore remove an event from automatic retry. Fix in backend or make the action re-run the handler.
- The backend also uses a `pending_retry` status that the status filter does not offer.
- Detail fetch goes through the 30 s client cache; after retry the re-fetched detail may be stale.
- Payloads may contain customer PII and payment data; keep this view super-admin only and avoid copying payloads into logs.
- Cross-cutting: [api-client.md](../../../../global/api-client.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-WEBHOOKS-MF-01` | P0 | Manual retry sets `pending`, which nothing processes, and takes the event out of the automatic retry (it picks `failed` only). A failed `subscription.active` stays unapplied. | Don't offer retry until the backend re-runs the handler. | `admin.service.ts#retryWebhookEvent`, `dodo-webhook-retry.service.ts:25` |
| `ADMIN-WEBHOOKS-MF-02` | P1 | The status filter lacks `pending_retry`. | Full status list. | Known issues |
| `ADMIN-WEBHOOKS-MF-03` | P2 | Detail goes through the 30 s cache; stale after retry. | Uncached detail. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing at launch beyond the fixes above. | — | — |
