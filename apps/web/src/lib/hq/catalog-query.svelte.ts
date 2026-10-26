import { brandCatalogKeys, fetchBrandCatalog } from '@ocopus/client-core';
import { createQuery } from '@ocopus/client-core/svelte';
import { browserStaffClient } from '$lib/session/staff';

/**
 * RX-40: the brand catalog query every HQ catalog page reads (one key, so
 * the layout and the page share one request). Class C, memory only.
 */
export function brandCatalogQuery(brandId: () => string | null) {
  const client = browserStaffClient();
  return createQuery(() => ({
    queryKey: brandCatalogKeys.all(brandId() ?? ''),
    queryFn: () => fetchBrandCatalog(client, brandId()!),
    enabled: !!brandId(),
    gcTime: 60_000,
    // An open editor is never overwritten by a background refetch (FND-FR-33).
    refetchOnWindowFocus: false,
  }));
}
