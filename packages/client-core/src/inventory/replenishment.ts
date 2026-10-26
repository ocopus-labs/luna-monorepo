import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';
import { invalidateInventory } from './api';

/**
 * Replenishment (RX-47): reorder rules per stock item (min/max or
 * velocity; a supplier or a warehouse as the source), the suggestions they
 * produce, and "create drafts" (a transfer request per warehouse, a draft PO
 * per supplier: nothing is sent). Quantities are display-unit decimal
 * strings (3 dp); there is no cost or value here. The HQ read lists what
 * each covered outlet needs.
 */

export type ReplenishmentRule = Schema<'ReplenishmentRuleDto'>;
export type ReplenishmentSuggestions = Schema<'ReplenishmentSuggestionsDto'>;
export type ReplenishmentSuggestion = Schema<'ReplenishmentSuggestionDto'>;
export type ReplenishmentSources = Schema<'ReplenishmentSourcesResponseDto'>;
export type ReplenishmentParty = Schema<'ReplenishmentPartyDto'>;
export type UpsertReplenishmentRulesInput = Schema<'UpsertReplenishmentRulesDto'>;
export type CreateReplenishmentDraftsInput = Schema<'CreateReplenishmentDraftsDto'>;
export type ReplenishmentDrafts = Schema<'ReplenishmentDraftsResponseDto'>;
export type HqReplenishment = Schema<'HqReplenishmentDto'>;
export type HqReplenishmentOutlet = Schema<'HqReplenishmentOutletDto'>;

/** Under `biz:<id>:inventory…`, so a stock movement or a PO invalidates them too. */
export const replenishmentKeys = {
  all: (businessId: string) => ['biz', businessId, 'inventory', 'replenishment'] as const,
  suggestions: (businessId: string, all: boolean) =>
    ['biz', businessId, 'inventory', 'replenishment', 'suggestions', all] as const,
  rules: (businessId: string) => ['biz', businessId, 'inventory', 'replenishment', 'rules'] as const,
  sources: (businessId: string) =>
    ['biz', businessId, 'inventory', 'replenishment', 'sources'] as const,
  hq: (franchiseId: string, businessId: string | null) =>
    ['franchise', franchiseId, 'hq', 'replenishment', businessId ?? ''] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

export async function fetchReplenishmentSuggestions(
  client: PolicyClient,
  businessId: string,
  all = false,
): Promise<ReplenishmentSuggestions> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/replenishment/suggestions', {
      params: { path: biz(businessId), query: all ? { all: true } : {} },
    }),
  );
  return r.suggestions;
}

export async function fetchReplenishmentRules(
  client: PolicyClient,
  businessId: string,
): Promise<ReplenishmentRule[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/replenishment/rules', {
      params: { path: biz(businessId) },
    }),
  );
  return r.rules;
}

export async function fetchReplenishmentSources(
  client: PolicyClient,
  businessId: string,
): Promise<ReplenishmentSources> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/replenishment/sources', {
      params: { path: biz(businessId) },
    }),
  );
}

export async function saveReplenishmentRules(
  client: PolicyClient,
  businessId: string,
  body: UpsertReplenishmentRulesInput,
): Promise<ReplenishmentRule[]> {
  const r = await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/replenishment/rules', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return r.rules;
}

export async function deleteReplenishmentRule(
  client: PolicyClient,
  businessId: string,
  inventoryItemId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/replenishment/rules/{inventoryItemId}', {
      params: { path: { businessId, inventoryItemId } },
    }),
  );
}

export async function createReplenishmentDrafts(
  client: PolicyClient,
  businessId: string,
  body: CreateReplenishmentDraftsInput,
): Promise<ReplenishmentDrafts> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/replenishment/drafts', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

export async function fetchHqReplenishment(
  client: PolicyClient,
  franchiseId: string,
  businessId?: string | null,
): Promise<HqReplenishment> {
  const r = await unwrap(
    client.api.GET('/api/v1/franchise/{id}/hq/replenishment', {
      params: {
        path: { id: franchiseId },
        query: businessId ? { businessId } : {},
      },
    }),
  );
  return r.replenishment;
}

/** After rules or drafts: suggestions, POs and transfers all move. */
export function invalidateReplenishment(queryClient: QueryClient, businessId: string): Promise<void> {
  return invalidateInventory(queryClient, businessId);
}
