<script lang="ts">
  import { invalidateCatalog } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { PageEmpty, PageHeader } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { catalogPage } from '$lib/catalog/access';
  import StarterLibraryPicker from '$lib/catalog/starter/StarterLibraryPicker.svelte';
  import { businessVertical } from '$lib/i18n/vertical';
  import type { PageProps } from './$types';

  /**
   * RX-71 (K6): Products › Add from starter library. Managers and owners pick
   * common items (HSN and GST filled in), price them or leave them for later,
   * and add them. India GST data: a business selling in another currency
   * gets the restricted state.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const queryClient = useQueryClient();
</script>

<svelte:head
  ><title>{m.catalog_starter_head({ business: catalog.businessName })}</title></svelte:head
>

<div class="flex flex-col gap-6">
  <PageHeader
    title={m.catalog_starter_title()}
    back={{ href: `${catalog.base}/items`, label: m.catalog_tab_items() }}
  />

  {#if !catalog.access.editItems}
    <PageEmpty
      kind="restricted"
      title={m.catalog_new_forbidden_title()}
      description={m.catalog_new_forbidden_body({ vertical })}
      action={{ label: m.catalog_back_to_items(), href: `${catalog.base}/items` }}
    />
  {:else if catalog.currency !== 'INR'}
    <PageEmpty
      kind="restricted"
      title={m.catalog_starter_title()}
      description={m.catalog_starter_india_only()}
      action={{ label: m.catalog_back_to_items(), href: `${catalog.base}/items` }}
    />
  {:else}
    <div class="max-w-3xl">
      <StarterLibraryPicker
        businessId={catalog.businessId}
        businessType={catalog.businessType}
        currency={catalog.currency}
        canWrite={catalog.access.editItems}
        links={{ items: `${catalog.base}/items`, needsPrice: `${catalog.base}/items?view=hidden` }}
        onAdded={() => void invalidateCatalog(queryClient, catalog.businessId)}
      />
    </div>
  {/if}
</div>
