# Admin announcements

- **Route:** `/admin/announcements` · **File:** `frontend/src/routes/(protected)/admin/announcements/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / communications

## Purpose
Create, edit, schedule, pin, publish/unpublish and delete platform announcements. Tenants see these in the in-app announcement banner (`GET /announcements/active`, `POST /announcements/:id/dismiss`, rendered by `AnnouncementBanner` in the business layout; see [errors.md](../../../../global/errors.md)).

## Access
- **Who:** `super_admin` (admin layout guard). Backend: `announcement.controller.ts` `@Controller('admin/announcements')`, super-admin.
- **Redirects and guards:** inherited. An unhandled load error shows the error page.

## Inputs
- **Route params:** none. **Query params:** none.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR), `depends('app:announcements')` | `GET /admin/announcements` (`lib/api/admin.ts#getAdminAnnouncements`) | `data[]`, `total`, `totalPages` | No page/limit is sent, so the backend default of 20 applies. **Only the first page is ever shown.** There is no pager. |

`AdminAnnouncement`: `id, title, content, type, target, isPinned, isActive, publishAt, expiresAt, createdAt…`.

## Client state
- Dialog: `dialogOpen`, `editingAnnouncement` (null = create), `isSubmitting`.
- Delete: `deleteDialogOpen`, `deleteTargetId`.
- Form: `formTitle`, `formContent`, `formType` (default `info`), `formTarget` (default `all`), `formIsPinned`, `formPublishAt`, `formExpiresAt` (datetime-local strings).
- Derived per row:
  - status label: `!isActive` → Inactive; `publishAt > now` → Scheduled; `expiresAt <= now` → Expired; else Active.
  - target label.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| New announcement | — | — | open the empty form | — |
| Edit | — | — | open the form prefilled | — |
| Save (create) | form valid | `POST /admin/announcements` `{title, content, type, target, isPinned, publishAt?, expiresAt?}` (ISO) (`admin.ts#createAdminAnnouncement`) | toast; close; `invalidate('app:announcements')` | toast `userFriendlyError` |
| Save (edit) | form valid | `PATCH /admin/announcements/:id` (same body) (`#updateAdminAnnouncement`) | same | same |
| Publish/unpublish | — | `PATCH /admin/announcements/:id/publish` (toggle, empty body) (`#toggleAdminAnnouncementPublish`) | toast; invalidate | toast |
| Delete | confirm dialog | `DELETE /admin/announcements/:id` (`#deleteAdminAnnouncement`) | toast; invalidate | toast |

## UI states
- **Empty:** a "no announcements" row.
- **Submitting:** the Save and Cancel buttons are disabled.
- **Per row:** type badge (info/warning/critical/maintenance), pinned indicator, status label as derived above.

## Realtime
None. The list refreshes via `invalidate` after each mutation (SSR fetch, so no client cache issue).

## Validation rules
| Field | Rule | Source |
|---|---|---|
| title | required (trimmed) | client; backend `@IsString` |
| content | required (trimmed) | client; backend `@IsString` |
| type | `info \| warning \| critical \| maintenance` | backend `@IsIn` |
| target | `all \| business_owners \| staff \| specific_plan` | backend `@IsIn` |
| publishAt / expiresAt | optional; ISO; `publishAt < expiresAt` when both are set | client cross-field check; backend `@IsDateString` |

Validation failures show as a toast.

## Navigation
- **Reached from:** admin sidebar "Announcements".
- **Links / goes to:** none.

## Known issues and rebuild notes
- **`specific_plan` target has no plan picker.** The backend DTO accepts `targetMeta` (object), but the UI never sends it, so a "Specific Plan" announcement has no plan.
- **Timezone bug on edit:** prefill uses `toISOString().slice(0,16)`, which is UTC, in a local datetime field. Each edit shifts the times by the admin's UTC offset.
- No pagination beyond the first 20.
- The delete confirm doesn't show which announcement is being deleted.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-ANNOUNCEMENTS-MF-01` | P1 | A *specific plan* announcement is saved with no plan (`targetMeta` never sent). | Plan picker (SA-01) or remove the option. | Known issues |
| `ADMIN-ANNOUNCEMENTS-MF-02` | P1 | Edit prefill uses UTC in a local datetime field; every edit shifts the times. | Local-time prefill. | `announcements/+page.svelte:92-95` |
| `ADMIN-ANNOUNCEMENTS-MF-03` | P2 | Only the first 20 are listed; the delete confirm doesn't name the item. | Pager; name it. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-ANNOUNCEMENTS-SA-01` | P1 | Plan picker for `specific_plan`, sent as `targetMeta`. | existing (confirm the `targetMeta` shape with the backend) | `announcement` DTO |
| `ADMIN-ANNOUNCEMENTS-SA-02` | P2 | Pagination (`page`, `limit`). | existing | Data loaded |
