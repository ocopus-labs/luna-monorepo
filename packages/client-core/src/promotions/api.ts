import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-21: Settings › Promotions (the outlet's schemes, plus its brand's,
 * read-only). Windows are local times in the business's zone. The till
 * never reads these: its quote prices schemes on the server.
 */

export type SchemeView = Schema<'SchemeDto'>;
export type SchemeInput = Schema<'CreateSchemeDto'>;
export type SchemePatch = Schema<'UpdateSchemeDto'>;

export const schemeKeys = {
  all: (businessId: string) => ['biz', businessId, 'promotions'] as const,
  list: (businessId: string) => ['biz', businessId, 'promotions', 'list'] as const,
} as const;

/** A scheme write → the list (and the till's next quote prices it). */
export async function invalidateSchemes(queryClient: QueryClient, businessId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: schemeKeys.all(businessId) });
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });

export async function fetchSchemes(client: PolicyClient, businessId: string): Promise<SchemeView[]> {
  const r = await unwrap(client.api.GET('/api/v1/business/{businessId}/promotions', biz(businessId)));
  return r.promotions;
}

export async function createScheme(
  client: PolicyClient,
  businessId: string,
  body: SchemeInput,
): Promise<SchemeView> {
  const r = await unwrap(client.api.POST('/api/v1/business/{businessId}/promotions', { ...biz(businessId), body }));
  return r.promotion;
}

export async function updateScheme(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: SchemePatch,
): Promise<SchemeView> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/promotions/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.promotion;
}

/** Archive: gone for good; past bills keep what they were charged. */
export async function archiveScheme(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/promotions/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}
