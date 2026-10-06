# Campaigns

- **Route:** `/[business]/[slug]/customers/campaigns` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/customers/campaigns/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / customers / marketing

## Purpose
Compose email/SMS campaigns for all active customers or for one segment, send them, and view a delivery funnel per campaign.

## Access
- **Who:** staff session. Backend `CampaignController`: every route is MANAGER+ (SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER). Segment list is also MANAGER+. No feature gate.
- **UI gating:** none. There is no nav entry (URL only) and no role check, so STAFF get an empty page and 403 toasts.
- **Redirects and guards:** none.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:campaigns')`) | `GET /business/:businessId/campaigns` (`lib/api/campaign.ts#getCampaigns`) | Campaigns with `segment`, `stats {sent,delivered,opened,failed}`, `status`, `channel` | Works. |
| load | `GET /business/:businessId/customers/segments` (`lib/api/segment.ts#getSegments`) | Segment picker options | **Broken (FE-10):** always fails, falls back to `[]`, so only "All Customers" can be chosen. |
| on demand | `GET /business/:businessId/campaigns/:id/stats` (`#getCampaignStats`) | Funnel `{total,sent,delivered,opened,failed,pending}` plus `stats` plus campaign info | Browser call with no `fetch` passed, so it **is** cached client-side for 30s (FE §4): reopening stats right after a send shows old numbers. |

## Client state
- `campaigns`, `segments` (mirror data), `showCreateDialog`, `showStatsDialog`, `isSubmitting`, `isSending: id|null`, `isLoadingStats`, `statsData`, `deleteDialogOpen`, `deleteTargetId`.
- Form: `formName`, `formSegmentId` (`''` = all customers), `formChannel: 'email'|'sms'|'both'`, `formSubject`, `formBody`, `formScheduleMode: 'now'|'later'`, `formScheduledAt` (datetime-local).
- Derived counters: total, draft, sent, scheduled. `funnelPercent(v,total)`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Create | Validation below | `POST /business/:businessId/campaigns` (`#createCampaign`) `{name, channel, body, segmentId?, subject?, scheduledAt?}`. `scheduledAt` is the local datetime converted to ISO. | Toast, close, reload. Server status is `scheduled` if `scheduledAt` was given, else `draft`. | Toast (404 "Segment not found") |
| Send now (row) | Status `draft` or `scheduled` | `POST /business/:businessId/campaigns/:id/send` (`#sendCampaign`) | Toast shows server `message` ("Campaign queued for sending to N recipients"), reload | Toast: 400 "Campaign is already sending/sent", 400 "No customers match the campaign criteria" |
| View stats (row click or button) | — | `GET …/campaigns/:id/stats` | Dialog with funnel and summary | Toast, dialog closes |
| Delete (row, confirm) | Status ≠ `sending` | `DELETE /business/:businessId/campaigns/:id` (`#deleteCampaign`) | Toast, reload | Toast (400 while sending) |

`getCampaignById` exists but is unused. There is no edit action.

## UI states
- **Empty:** "No campaigns yet" with a Create action.
- **Status:** draft / scheduled / sending / sent / failed. Send is offered only for draft and scheduled. Delete is hidden while sending.
- **Stats dialog:** loading spinner, then funnel (failed and pending bars only if > 0).
- **Segment picker:** "All Customers" plus segments with counts. In practice always empty (FE-10).
- **Errors:** load errors swallowed; action errors as toasts.

## Realtime
None. A campaign in `sending` does not update until the page reloads after another action. No polling.

## Validation rules
| Field | Client | Server (`CreateCampaignDto`) |
|---|---|---|
| name | required | not empty, ≤255 |
| channel | select | `email`, `sms` or `both` |
| subject | required when the channel includes email | ≤500 |
| body | required | not empty |
| segmentId | optional | must belong to the business → 404 |
| scheduledAt | only when "Schedule for later"; no future-date check | `IsDateString` |

## Navigation
- **Reached from:** URL only (no nav entry).
- **Links / goes to:** none. Segments come from [segments](../segments/page.md).

## Known issues and rebuild notes
- **FE-10:** the segment picker is always empty, so every campaign targets all active customers. Fix the backend controller order first ([09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)).
- **Sending is a stub.** `campaign.processor.ts` marks recipients `sent` or `failed` without dispatching email or SMS ("For now we mark as sent"). `delivered` and `opened` never move. Don't present the funnel as real delivery data until a provider is wired.
- **Scheduling has no executor.** Nothing in the campaign module picks up `scheduledAt`, so "scheduled" campaigns never send unless someone clicks Send. Either add a scheduler or drop the option.
- **CAT-11 / no consent:** the per-restaurant `Customer` model has no marketing-consent field and there is no unsubscribe endpoint. `EndCustomer.marketingOptIn` exists but campaigns ignore it, and `/auth/consent` is for staff users only. **CAT-12:** send is non-atomic with no unique recipient constraint, so a double click can double-send. **CAT-28:** a campaign stays `sending` forever after retries are exhausted.
- **No marketing-consent or opt-out filtering** on recipients (all active customers or segment matches). Block this before real sending. See [global/](../../../../../../global/) and `docs/DATA-COMPLIANCE-AUDIT.md`.
- Stats use the 30s client GET cache. Use an uncached read for stats and for any `sending` poll.
- The "Send after creation (draft)" label is misleading: creating never sends. A separate Send click is needed.
- Uses raw radio inputs and labels (UI-convention debt). Add a nav entry gated to MANAGER+.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CUSTOMERS-CAMPAIGNS-MF-01` | P0 | Sending is a stub that marks recipients `sent` without dispatching; the UI reports success and a delivery funnel. | Don't present sends or the funnel as real until a provider is wired. | CAT-11, `campaign.processor.ts` |
| `CUSTOMERS-CAMPAIGNS-MF-02` | P0 | No consent or opt-out filtering: every active customer (or segment match) is a recipient. | Block real sending until recipients are consent-filtered; show the filtered recipient count. | CAT-11 |
| `CUSTOMERS-CAMPAIGNS-MF-03` | P0 | Send is non-atomic with no unique recipient constraint, so a double click can double-send. | Disable on click and send an idempotency key; backend atomic claim. | CAT-12 |
| `CUSTOMERS-CAMPAIGNS-MF-04` | P1 | Segment picker is always empty (FE-10), so every campaign targets all customers. | Working segment picker. | FE-10, CAT-14 |
| `CUSTOMERS-CAMPAIGNS-MF-05` | P1 | Scheduled campaigns never fire (no executor); no future-date check. | Hide scheduling until an executor exists, or validate a future time in the business timezone. | CAT-11 |
| `CUSTOMERS-CAMPAIGNS-MF-06` | P1 | Campaigns stick in `sending` after retries are exhausted; the page never refreshes status; stats go through the 30s client GET cache. | Uncached stats; poll while `sending`; show a stuck/failed state. | CAT-28, FE §4 |
| `CUSTOMERS-CAMPAIGNS-MF-07` | P1 | No role gating (backend is MANAGER+). | MANAGER+ only. | `campaign.controller.ts` |
| `CUSTOMERS-CAMPAIGNS-MF-08` | P2 | "Send after creation (draft)" label is misleading. | Accurate copy: create, then send explicitly. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CUSTOMERS-CAMPAIGNS-SA-01` | P0 | Marketing consent on `Customer` plus an unsubscribe link/endpoint honoured by sends. | needs backend work (no `Customer` consent field, no unsubscribe route; only `EndCustomer.marketingOptIn`, which campaigns ignore) | CAT-11 |
| `CUSTOMERS-CAMPAIGNS-SA-02` | P2 | Campaign detail (`lib/api/campaign.ts#getCampaignById`, unused) and edit of drafts. | detail: existing (`GET …/campaigns/:id`); edit: needs backend work | coverage |
| `CUSTOMERS-CAMPAIGNS-SA-03` | P2 | Nav entry under Customers for MANAGER+. | existing | Navigation |
