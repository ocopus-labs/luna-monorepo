<script lang="ts">
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import type { createQueryClient, OutletBrandItem } from '@ocopus/client-core';
  import type { CatalogPage } from '../access';
  import BrandItemPanel from '../BrandItemPanel.svelte';

  /**
   * Tests only: the brand item panel with an `item` the test can replace
   * (as a refetch of the outlet's brand item does), without re-creating it.
   */
  let {
    client,
    catalog,
    initial,
    expose,
  }: {
    client: ReturnType<typeof createQueryClient>;
    catalog: CatalogPage;
    initial: OutletBrandItem;
    expose: (set: (item: OutletBrandItem) => void) => void;
  } = $props();
  // svelte-ignore state_referenced_locally
  let item = $state.raw(initial);
  // svelte-ignore state_referenced_locally
  expose((next) => (item = next));
</script>

<QueryClientProvider {client}>
  <BrandItemPanel {catalog} {item} brandName="Kurta Co" canEdit={true} />
</QueryClientProvider>
