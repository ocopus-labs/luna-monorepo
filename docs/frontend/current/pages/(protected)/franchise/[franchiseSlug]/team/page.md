# Franchise team

- **Route:** `/franchise/[franchiseSlug]/team` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/team/+page.svelte`
- **Area:** Franchise management

## Purpose
Lists the franchise-level members. Owners can also invite existing users, change a member's role between manager and viewer, and remove members.

## Access
- **Who:**
  - Viewing: any active franchise member.
  - Mutations: `franchise_owner` only (UI `isOwner`; backend `validateFranchiseAccess(['franchise_owner'])`).
- **Role semantics:** franchise `manager` and `viewer` are both **read-only** in the backend (`FRANCHISE_ROLES.MEMBER` for reads, `OWNER` for all writes). Through the business guard's franchise fallback, members reach every location: `franchise_owner` as `FRANCHISE_OWNER`, `manager` and `viewer` both as business `VIEWER` (`mapFranchiseRoleToBusinessRole`; a franchise manager used to become a business MANAGER, fixed in the FIX-LOG access batch). See [permissions-and-features.md](../../../../../global/permissions-and-features.md) for business context and permissions).
- **Redirects and guards:** the same as the `[franchiseSlug]` layout (see [overview](../page.md#access)). Every call returns 403 `FRANCHISE_INACTIVE` unless the franchise is active.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none.
- **Parent layout data used:** `franchise` and `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| `$effect` on `franchise.id` | `GET /franchise/:id/staff` (`getFranchiseStaff`) | `FranchiseUser[]`: `userId`, `role`, `status`, `joinedAt`, `user{id,name,email,image}` | Every status, including inactive. Newest first. Not paginated. 30s client cache, never cleared. |

## Client state
- `staff`, `loading`, `loadError`.
- Filters: `search` (name, email) and `roleFilter` (`all`, `franchise_owner`, `manager`, `viewer`). Derived `visibleStaff`.
- Invite: `showInvite`, `inviteEmail`, `inviteRole` (default `viewer`), `inviting`.
- Role change: `memberToEdit`, `roleDraft`, `roleDialogOpen`, `isSavingRole`.
- Remove: `memberToRemove`, `removeDialogOpen`, `isRemoving`.
- `isProtected(member)` is `member.role === 'franchise_owner'`. **Every owner row has no actions.**
- Role labels: franchise_owner → Owner, manager → Manager, viewer → Viewer.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Invite | owner; email non-empty | `POST /franchise/:id/staff` (`inviteFranchiseStaff`) with `{email, role}`. The role is `manager` or `viewer`; the UI never offers `franchise_owner`. | Prepend the member; close the form; toast "Staff member invited" | Toast. 404 means the user with that email wasn't found (the user must already have an account; no email is sent). 409 means they're already a member. |
| Change role | owner; target isn't an owner; the role changed | `PATCH /franchise/:id/staff/:userId` with `{role}` (`updateFranchiseStaff`) | Replace the row; toast | Toast |
| Remove | owner; target isn't an owner; confirm | `DELETE /franchise/:id/staff/:userId` (`removeFranchiseStaff`). This hard-deletes the membership. | Remove the row; toast | Toast |

## UI states
- **Loading:** table placeholders.
- **Error:** "Couldn't load team members".
- **Empty:** the invite action is shown to owners only.
- **No matches:** a filtered-empty state with clear filters.
- **Table:** avatar, name, email, role, status, joined date (`formatDate`). Actions are only on non-owner rows, for owners.

## Realtime
None.

## Validation rules
| Field | Client | Server (`InviteFranchiseUserDto` / `UpdateFranchiseUserDto`) |
|---|---|---|
| email | required (HTML `required`, plus a non-empty trim check) | `IsEmail`; the user must exist |
| role | manager or viewer | `franchise_owner`, `manager` or `viewer` |
| permissions | not sent | optional `string[]`; cleared whenever the role is `franchise_owner` |
| status | not editable | `active` or `inactive` |

Server ownership rules the UI must surface (from `franchise.service.ts`):

| Code | When |
|---|---|
| `FOUNDING_OWNER_PROTECTED` | Demoting, deactivating or removing the founding owner (`Franchise.ownerId`). Transfer goes through support or admin. |
| `FOUNDING_OWNER_REQUIRED` | A co-owner tries to demote, deactivate or remove another owner. Only the founder may. |
| `LAST_FRANCHISE_OWNER` | The action would leave no active owner. |
| `FRANCHISE_INACTIVE` | The franchise is suspended or deleted. |

## Navigation
- **Reached from:** the franchise section nav and the overview "Team members" link.
- **Links / goes to:** nothing.

## Known issues and rebuild notes
- **Co-owner removal is blocked in the UI but allowed by the backend.** The founding owner may demote or remove co-owners (FIX-LOG decision 2026-10-05), but `isProtected` hides actions on every owner. The rebuild should:
  - Show demote and remove on co-owner rows when the viewer is the founding owner (needs `franchise.ownerId` from the slug payload).
  - Never show them on the founding owner's row.
  - Handle the three codes above.
- There is no way to add a co-owner. The UI never offers `franchise_owner` in invite or role change, although the backend accepts it. Decide whether co-owner invites are a product feature.
- `manager` is presented as a distinct role but has exactly the same powers as `viewer` (read-only). Either merge the roles in the UI or explain the difference ("Manager (read-only)").
- There is no activate or deactivate control (`status`), although inactive members are listed. Inactive members lose access.
- Invite only works for existing accounts and sends no email. Say so in the UI, or build a real invite flow.
- The cached `GET /staff` isn't cleared after mutations, and the layout's `_count.staff` stays stale.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-TEAM-MF-01` | P1 | `isProtected` hides actions on every owner, so the founding owner can't demote or remove co-owners. | Show demote and remove on co-owner rows when `franchise.ownerId === user.id`; never on the founding owner's row. | `team/+page.svelte:80`, FIX-LOG decision 2026-10-05 |
| `FRANCHISE-FRANCHISESLUG-TEAM-MF-02` | P1 | `FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED`, `LAST_FRANCHISE_OWNER`, `FRANCHISE_INACTIVE` aren't handled. | Handle each by code. | Validation rules |
| `FRANCHISE-FRANCHISESLUG-TEAM-MF-03` | P1 | Manager is presented as its own role but is read-only here and a business `VIEWER` at locations. | Merge with viewer, or label it read-only. | `business-membership.util.ts#mapFranchiseRoleToBusinessRole` |
| `FRANCHISE-FRANCHISESLUG-TEAM-MF-04` | P2 | Invite works only for existing accounts and sends no email; lists and `_count.staff` go stale. | Say so; invalidate after mutations. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-TEAM-SA-01` | P1 | Co-owners: invite or promote as `franchise_owner`, and demote or remove them as the founding owner. | existing | `franchise.service.ts#updateStaff` |
| `FRANCHISE-FRANCHISESLUG-TEAM-SA-02` | P2 | Activate or deactivate a member (`PATCH …/staff/:userId {status}`). | existing | `UpdateFranchiseUserDto` |
