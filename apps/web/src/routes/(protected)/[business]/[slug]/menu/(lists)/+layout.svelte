<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import type { LayoutProps } from './$types';

  // The catalog's list pages share one title block and the section tabs, so
  // the h1 and the content edge line up on every tab.
  let { data, children }: LayoutProps = $props();
  const catalog = $derived(catalogPage(data));
  const readOnly = $derived(catalog ? readOnlyReason(catalog.access) : null);
</script>

{#if catalog}
  <PageHeader title="Menu" class="pb-6 sm:pb-8">
    {#snippet actions()}
      {#if readOnly}
        <p
          class="flex max-w-sm items-start gap-2 text-sm leading-5 text-muted-foreground"
          data-read-only
        >
          <Icon name="eye" class="mt-0.5 shrink-0" />
          <span>{readOnly}</span>
        </p>
      {/if}
    {/snippet}
  </PageHeader>
  <CatalogTabs {catalog} />
  <div class="flex min-w-0 flex-1 flex-col pt-6">
    {@render children()}
  </div>
{/if}
