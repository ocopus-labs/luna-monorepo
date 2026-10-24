<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import type { LayoutProps } from './$types';
  import { noun } from '@ocopus/i18n/nouns';
  import { businessVertical } from '$lib/i18n/vertical';

  // The catalog's list pages share one title block and the section tabs, so
  // the h1 and the content edge line up on every tab.
  let { data, children }: LayoutProps = $props();
  const catalog = $derived(catalogPage(data));
  const vertical = $derived(businessVertical());
  const readOnly = $derived(catalog ? readOnlyReason(catalog.access, vertical) : null);
</script>

{#if catalog}
  <PageHeader title={noun('catalog', vertical)} class="pb-6 sm:pb-8" />
  {#if readOnly}
    <p
      class="-mt-3 mb-6 flex max-w-xl items-start gap-2 text-sm leading-5 text-muted-foreground sm:-mt-5"
      data-read-only
    >
      <Icon name="eye" class="mt-0.5 shrink-0" />
      <span>{readOnly}</span>
    </p>
  {/if}
  <CatalogTabs {catalog} />
  <div class="flex min-w-0 flex-1 flex-col pt-6">
    {@render children()}
  </div>
{/if}
