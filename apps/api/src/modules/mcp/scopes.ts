/**
 * The scope and permission vocabularies the tool layer gates on.
 *
 * Defined in `@ocopus/domain` (`packages/domain/src/mcp-scopes.ts`) so the web
 * app's API-key screen offers exactly these values. This module re-exports
 * them and imports nothing else, so the agent's scope derivation and its specs
 * can use it without dragging in the feature services (see
 * `interfaces/mcp-context.interface.ts`, which re-exports both lists).
 */
export {
  VALID_SCOPES,
  DESTRUCTIVE_SCOPE,
  FEATURE_SCOPES,
  VALID_PERMISSIONS,
  SCOPE_FEATURES,
  filterScopesByFeatures,
  graceReadOnlyScopes,
  type McpScope,
} from '@ocopus/domain';
