# Settings: API keys

- **Route:** `/[business]/[slug]/settings/api-keys` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/api-keys/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / platform (MCP access)

## Purpose
Create, rotate and revoke business-scoped API keys that AI agents use to call the MCP server (`${PUBLIC_API_BASE}/mcp`). Includes a connection guide for common MCP clients.

## Access
- **Who:** staff session. Backend rules (access batch, FIX-LOG; `mcp/api-key.controller.ts`, `api-key.service.ts`):
  - **Roles:** create, rotate, revoke and `grantable` are `@BusinessRoles(super_admin, franchise_owner, restaurant_owner, manager)`. `BusinessAccessGuard` rejects other roles **before** the service runs, so over HTTP they get a **codeless** 403 ("You do not have permission to perform this action"). `API_KEY_ROLE_REQUIRED` is thrown by `ApiKeyService#assertKeyRole`, which is reachable only if the guard is bypassed. The UI must treat both as "role required". The list (`GET`) has no role decorator: non-owners see only their own keys. Staff, viewers and accountants are excluded by design (`API_KEY_ROLES`, `api-key.service.ts:48`).
  - **Plan:** minting (create, rotate) requires the Enterprise plan feature `api`. Otherwise 403 `PLAN_FEATURE_REQUIRED` (`feature: 'api'`), checked against the business owner's subscription and cached for 60 s.
  - **Permission ceiling:** a key's permissions must be a subset of the caller's *effective* permissions (role defaults minus revocations). Otherwise 400 "You cannot grant these permissions: …".
  - **Scope ceiling:** scopes must be in `grantableScopes(role)`. The `destructive` scope is **owners-only**. Otherwise 400 "You cannot grant these scopes: …".
  - **Owners vs managers:** owners list **every** key in the business (the response includes the minting `user {id,name,email}`) and may revoke any of them. Managers list and revoke only their own. Rotation works only on the caller's own active keys.
  - **Suspended businesses:** revoke and list are `@AllowInactiveBusiness`, so they still work while the business is suspended.
  - **Revalidation:** every MCP call re-checks the key (membership, business status, plan `api`). Revoking closes the key's live MCP sessions.
- **Current UI:** no role or plan gating at all. Every member sees the page and the create control, and failures only show as toasts.
- **Redirects and guards:** `[slug]` layout only. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md) and [errors.md](../../../../../../global/errors.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.
- **Env:** `PUBLIC_API_BASE` (MCP endpoint shown in the guide).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:settings')`) | `GET /business/:businessId/api-keys` (`lib/api/api-keys.ts#getApiKeys`) | `ApiKey[]` | On error: `apiKeys: []` plus an `error` that is never displayed. |
| load, in parallel | `GET /business/:businessId/api-keys/grantable` (`#getGrantablePermissions`) | `{role, permissions[], scopes[]}` the caller may grant | Failure → `null`. The UI then falls back to the full hardcoded catalogue, and the server still enforces the ceiling. The UI **ignores the returned `scopes`**. |

`ApiKey` fields: `id, name, keyPrefix, scopes[], permissions[], rateLimit, lastUsedAt, expiresAt, isActive, createdAt`. The owner view also has `userId, user`, which the type and UI ignore.

## Client state
- `apiKeys`: a local copy that is mutated after each action, with no reload. `activeKeys` and `revokedKeys` are derived by `isActive`.
- Create form:
  - `newKeyName`
  - `selectedScopes[]`, `selectedPermissions[]`
  - `expiresIn`: one of `never`, `7`, `30`, `90`, `365` (days); converted to an ISO `expiresAt` at submit time
- Picker data:
  - `grantablePermissions`: `AVAILABLE_PERMISSIONS` (hardcoded in `lib/api/api-keys.ts`) filtered by `grantable.permissions`
  - `grantableScopes`: scopes with at least one grantable permission, **plus `destructive` always**
  - `filteredPermissions`: permissions of the selected scopes
- Dialogs: `showCreateDialog`; `showKeyDialog` and `showKeyValue` (the one-time key reveal); revoke and rotate confirms.
- `generatedKey` lives only in memory until the dialog closes.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open create | — | none | Dialog | — |
| "Select administrator" | — | none | Selects all grantable scopes **except `destructive`**, and all grantable permissions | — |
| Clear selection | — | none | Clears scopes and permissions | — |
| Toggle scope off | — | none | Also removes that scope's permissions | — |
| Create | name, at least 1 scope, at least 1 permission | `POST /business/:businessId/api-keys` `{name, scopes, permissions, expiresAt?}` (`#createApiKey`) | Prepends `apiKey`, shows the raw `key` once (masked by default, copy and reveal available), resets the form | Toast. Possible errors: `API_KEY_ROLE_REQUIRED`, `PLAN_FEATURE_REQUIRED`, permission or scope ceiling 400, "Maximum of 5 active API keys per business". |
| Rotate | active key; caller owns it | `POST …/api-keys/:keyId/rotate` (`#rotateApiKey`) | Old key marked inactive locally; new key prepended and revealed once | Toast. 404 if not the caller's own key. Ceiling or plan checks run **before** the old key is revoked, so a refused rotation leaves the old key working. |
| Revoke | confirm | `DELETE …/api-keys/:keyId` (`#revokeApiKey`) | Marked inactive locally | Toast (404 for another user's key when the caller is a manager) |
| Copy key, MCP config, or CLI command | — | clipboard | Toast | Toast "Failed to copy" |

## UI states
- **Keys tab:**
  - Usage counters: active, revoked, and `active / 5`.
  - Active table: name, prefix, up to 3 scopes plus overflow count, relative last-used, expiry ("Expired" when past), rotate and revoke actions.
  - Revoked table.
  - Empty state with a create CTA.
- **Setup guide tab:** JSON config snippets for Claude Desktop, VS Code, Cursor and Windsurf (server name `business-pos`, `Authorization: Bearer YOUR_API_KEY`), plus a `claude mcp add --transport streamable-http …` command.
- **Submitting:** create is disabled.
- **Forbidden or plan-locked:** not handled; it looks like a normal page.

## Realtime
None.

## Validation rules
- Client: name required (trimmed, `maxlength 100`), at least 1 scope, at least 1 permission.
- Server (`CreateApiKeyDto`):
  - `name` string ≤ 100
  - `scopes[]` with at least 1 entry, each in `VALID_SCOPES`
  - `permissions[]` each in `VALID_PERMISSIONS`
  - `expiresAt` an optional ISO date
  - Plus the role, plan and ceiling checks above, and the cap of 5 active keys per business

## Navigation
- **Reached from:** settings section nav ("API keys").
- **Links / goes to:** none (the guide is static).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Plan-gated (R13 "Upgrade plan" badge):** without the `api` plan feature, show the upgrade state instead of Create. Existing keys stay listable and revocable.
- **Limit with count (R13 "2/5"):** "n / 5 active keys", labelled "your keys" for managers (`SETTINGS-API-KEYS-MF-06`).
- **Create dialog:** the scope picker comes from `GET …/api-keys/grantable`, and `destructive` is offered only to owners (`SETTINGS-API-KEYS-SA-01`).
- **Key list:** shows who minted each key (owner view), with rotate for the caller's own keys and revoke.

## Known issues and rebuild notes
- **Gate the page (README requirement):**
  - Show it only to owners and managers, and only when the plan has `api`.
  - For anyone else, show an explanatory state: role-required, or an upgrade prompt for `PLAN_FEATURE_REQUIRED`.
  - Handle both error codes explicitly.
- **Use `grantable.scopes`:** today the UI always offers `destructive`, so a manager who ticks it gets a 400. Hide `destructive` for non-owners and keep it out of "select all".
- **Owner view:** show who minted each key (`user`), and hide rotate on keys the owner didn't mint (the server 404s).
- **Usage count:** `n / 5` counts only the keys the caller can see. For a manager that understates the business-wide total. Show the business-wide count or label it.
- **Catalogue source:** the permission catalogue is hardcoded on the client. Prefer server-provided labels so the two can't drift.
- **Errors:** load errors are dropped silently.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-API-KEYS-MF-01` | P0 | `destructive` is always offered. A manager who ticks it gets a 400, and the scope picker isn't driven by the server. | Offer exactly `grantable.scopes` and `grantable.permissions`. Never offer `destructive` to non-owners, and never include it in "select all". | `api-key.service.ts:94`, `:359`; README role-gated UI |
| `SETTINGS-API-KEYS-MF-02` | P1 | No role or plan gating. Staff and viewers see a create control that 403s. | Owners and managers only. Others see a role-required state (codeless 403 or `API_KEY_ROLE_REQUIRED`). | README; `api-key.controller.ts` |
| `SETTINGS-API-KEYS-MF-03` | P1 | Plans without `api` show the full page, and create fails with a toast. | Handle `PLAN_FEATURE_REQUIRED` (`feature:'api'`) with an upgrade prompt. Existing keys stay listable and revocable. | `api-key.service.ts:142` |
| `SETTINGS-API-KEYS-MF-04` | P1 | The owner view hides who minted each key and offers rotate on others' keys, which 404s. | Show `user {name, email}`. Allow rotate only on the caller's own keys. Owners may revoke any key. | FIX-LOG access batch |
| `SETTINGS-API-KEYS-MF-05` | P1 | Load errors are dropped, so the page shows an empty list. | Show an error state with retry. | this page |
| `SETTINGS-API-KEYS-MF-06` | P2 | `n / 5` counts only the keys the caller can see. | Label it "your keys", or show the business-wide count. | `api-key.service.ts:199` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-API-KEYS-SA-01` | P1 | Scope picker built from `grantable.scopes`, with permissions filtered to the selected scopes from `grantable.permissions` (effective permissions, so revoked defaults are excluded). | Existing: `GET …/api-keys/grantable` → `{role, permissions[], scopes[]}`. | `api-key.service.ts#getGrantablePermissions` |
| `SETTINGS-API-KEYS-SA-02` | P2 | Note that scopes for disabled features are dropped at call time, and that during the grace period the key's gated scopes are read-only. | Existing (`filterScopesByFeatures`, `graceReadOnlyScopes`). | `api-key.service.ts` |
| `SETTINGS-API-KEYS-SA-03` | P2 | Server-provided permission labels instead of the hardcoded `AVAILABLE_PERMISSIONS`. | Needs backend work (labels endpoint) or a shared contract package. | this page |
