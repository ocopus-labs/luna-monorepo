# Chairs & rooms (resources)

- **Route:** `/[business]/[slug]/appointments/resources` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/appointments/resources/+page.svelte` (+ `+page.ts`)
- **Area:** Appointments

## Purpose
Manage the bookable resources (chairs, rooms, equipment) that an appointment occupies alongside the staff member. Services that need a resource are auto-assigned a free one, and the database refuses double-booking.

## Access
- **Who:** staff session. Backend class-level `MANAGE_ROLES` (super admin, franchise owner, restaurant owner, manager) for create/update/delete. `GET` list and get also allow STAFF (`READ_ROLES`).
- **Feature gate:** `appointments` (layout prefix `/appointments`; backend `@RequireBusinessFeature('appointments')`).
- **UI check:** `canManage = canModify(userRole)` (not viewer/accountant). STAFF see Add, Edit, Retire and Remove, but the backend 403s them.
- See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:id/resources` (`resource.ts#listResources`) | All resources, active and inactive | No status filter, so retired ones can be restored. `depends('app:resources')`. Load failure → `[]` + `error`. |

## Client state
- Editor: `editorOpen`, `editing` (null = new), `name`, `type` (`chair` | `room` | `equipment` | `other`, default chair), `sortOrder` (string; a new row defaults to the current count so it goes last), `notes`, `saving`.
- Remove confirm: `confirmOpen`, `removing`.
- Derived `active` list.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add | `canManage` | `POST /business/:id/resources` (`resource.ts#createResource`) `{name, type, sortOrder, notes}` | toast, close, `invalidate('app:resources')` | toast (409 on duplicate name) |
| Edit | `canManage` | `PATCH /business/:id/resources/:id` (`#updateResource`) with the same payload | toast, reload | toast |
| Retire / bring back | `canManage` | `PATCH …/:id` (`#updateResource`) `{status: 'inactive' \| 'active'}` | toast, reload | toast |
| Remove | `canManage`; confirm | `DELETE …/:id` (`#deleteResource`) | toast, reload | 409 if any appointment ever used it ("Mark it inactive instead") |

All writes clear the `/business/:id/resources` client cache, so reloads are fresh.

## UI states
- **Empty:** "No chairs or rooms yet", with an explanation of auto-assignment.
- **List:** name, type label, notes, status, sort order.
- **Error:** load failure looks the same as empty.
- **Saving:** Save is disabled while saving or when the name is blank.

## Realtime
None. Reload after each write.

## Validation rules
- Client: name required (trimmed). `sortOrder` is `Number()`, falling back to 0.
- Server:
  - `name`: string, non-empty, ≤ 100 characters, unique per business (409 `"<name>" already exists`).
  - `type` ∈ resource types.
  - `sortOrder`: int ≥ 0.
  - `notes`: ≤ 500 characters.
  - Delete is refused once any appointment references the resource.

## Navigation
- **Reached from:** sidebar Appointments → Chairs & rooms.
- **Links / goes to:** none. The diary's room lens appears once ≥1 resource exists ([appointments](../page.md)).

## Known issues and rebuild notes
- Gate manage actions on manager+ (backend `MANAGE_ROLES`), not `canModify`. STAFF currently see actions that 403.
- The 409 messages (duplicate name, "has N appointments against it") are the useful guidance here, but `userFriendlyError` replaces them with generic text. Show the server message.
- Notes are always sent, as `''` when blank, so the backend can't tell "clear" from "unchanged". Keep that explicit in the rebuild.
- Whether a service needs a resource comes from the catalog item's `requiresResource` flag (read in `appointment.service.ts`). **No frontend sets that flag**, so in practice auto-assignment never happens from the UI. The rebuild needs a toggle on the service editor (menu/items), linked from here. Availability also filters by `eligibleResourceIds` (`appointment.service.ts:1024-1030`), which no frontend sets either. Neither key is validated by the menu DTOs today.
- `GET /resources/:id` exists on the backend but `resource.ts` has no client function for it.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `APPOINTMENTS-RESOURCES-MF-01` | P1 | STAFF see Add/Edit/Retire/Remove (`canModify`), which 403. | Manage actions for `MANAGE_ROLES` (super admin, franchise owner, owner, manager); STAFF read-only. | `resource.controller.ts:41-52` |
| `APPOINTMENTS-RESOURCES-MF-02` | P1 | Duplicate-name and "has N appointments, mark it inactive instead" 409s replaced by generic text. | Show the server message; offer "Retire" from the delete-refused state. | `userFriendlyError` |
| `APPOINTMENTS-RESOURCES-MF-03` | P1 | Load failure looks like "no chairs or rooms yet". | Distinct error state. | `+page.ts` |
| `APPOINTMENTS-RESOURCES-MF-04` | P2 | Notes always sent (`''` when blank), so "clear" and "unchanged" are indistinguishable. | Send only changed fields; explicit clear. | `+page.svelte` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `APPOINTMENTS-RESOURCES-SA-01` | P1 | Per-service "needs a chair/room" toggle and eligible-resource picker (in the service editor, linked from here), so auto-assignment actually happens. | read path exists (`requiresResource`, `eligibleResourceIds`); **needs backend work** to validate them in the menu item DTOs | `appointment.service.ts:654,740,1024` |
| `APPOINTMENTS-RESOURCES-SA-02` | P2 | Show which services use each resource. | needs backend work (derive from items) | — |
