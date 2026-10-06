# AI providers

- **Route:** `/admin/ai-providers` · **File:** `frontend/src/routes/(protected)/admin/ai-providers/+page.svelte` (no load file)
- **Area:** Platform admin / AI

## Purpose
Choose which AI providers and models the platform's assistant may use. Providers are reached through Cloudflare AI Gateway with platform API keys from the backend environment. The page also tests provider reachability and syncs the free OpenRouter model catalogue.

## Access
- **Who:** `super_admin` (admin layout guard, see [admin README](../README.md)). Backend: `ai/ai-admin.controller.ts` `@Controller('admin/ai')`, super-admin only.
- **Redirects and guards:** inherited from the admin layout. There is no page-level gate.

## Inputs
- **Route params:** none. **Query params:** none.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| `onMount` (client) | `GET /admin/ai/providers` (`lib/api/ai.ts#getAiProviders`) | `providers[]` + `gateway` info | Parallel with the next row. Goes through the 30 s client GET cache. |
| `onMount` (client) | `GET /admin/ai/models` (`#getAiModels`) | `models[]` | |
| after sync | both of the above again (`load()`) | refresh | **Served from the client cache when it runs within 30 s of the first load.** |

Shapes:
- **Provider:** `slug, label, enabled, hasKey, envVar, status (HEALTHY|ERROR|NO_KEY|DISABLED|UNTESTED|GATEWAY_UNCONFIGURED), lastError, lastCheckAt, notes`.
- **Gateway:** `configured, authenticated, gatewayEnv`.
- **Model:** `id, label, providerSlug, enabled, isDefault, supportsTools, isFree, context length, cost`.

## Client state
- `providers`, `models`, `gateway`, `loading`, `syncing` (bool), `testing` (slug or null).
- Derived:
  - `enabledCount` = providers with `enabled && hasKey`;
  - `modelsByProvider` = models grouped under each provider; groups with no models are hidden.
- Context length is formatted as K/M tokens.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle provider enabled | — | `PATCH /admin/ai/providers/:slug` `{enabled}` (`#setProviderEnabled`) | Optimistic flip, then merge the returned `provider`; toast | Revert, toast "Failed to update …" |
| Test provider | `hasKey`; no test running for it | `POST /admin/ai/providers/:slug/test` (`#testProvider`) | Set `status`, `lastError`, `lastCheckAt=now`; toast "reachable" when `ok`, else the error | toast |
| Toggle model enabled | `model.supportsTools` (the switch is disabled otherwise) | `PATCH /admin/ai/models/:id` `{enabled}` (`#setModelEnabled`) | Optimistic flip | Revert, toast |
| Sync models | not already syncing | `POST /admin/ai/models/sync` (`#syncAiModels`) | toast "Synced N free OpenRouter models (T total)", then `load()` | toast "Model sync failed" |

## UI states
- **Loading:** skeleton while `loading`.
- **Load error:** toast "Failed to load AI configuration"; the lists stay empty.
- **Warnings** (first match wins):
  1. Gateway not configured: tells the admin to set `gateway.gatewayEnv`.
  2. Gateway not authenticated: no auth token is set.
  3. `enabledCount === 0`: "No provider is active".
- **Per provider:**
  - `!hasKey`: shows "Set `<envVar>` in the backend environment".
  - `lastError`: shows the error text.
  - `lastCheckAt`: shows when the last check ran.
- **Per model:** default badge, tools-supported flag, free vs. paid cost.

## Realtime
None.

## Validation rules
- Models without tool support can't be enabled. The assistant requires tool calling.
- Testing is disabled for providers without a key.

## Navigation
- **Reached from:** admin sidebar "AI Providers".
- **Links / goes to:** external provider/gateway docs links only.

## Known issues and rebuild notes
- The post-sync `load()` returns cached GETs, so newly synced models may not appear until a reload after 30 s. Use an uncached fetch, or clear the cache after mutations (see [api-client.md](../../../../global/api-client.md) API client and caching).
- Provider/model toggles never re-fetch, so server-side side-effects (for example a default model changing) aren't reflected.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-AI-PROVIDERS-MF-01` | P1 | The post-sync reload is served from the 30 s cache; synced models don't appear. | Uncached reload after mutations. | Known issues |
| `ADMIN-AI-PROVIDERS-MF-02` | P2 | Toggles never re-fetch, so server side effects (default model) aren't shown. | Re-fetch after toggles. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing at launch beyond the fixes above. | — | — |
