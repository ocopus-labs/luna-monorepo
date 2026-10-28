<script lang="ts">
  import { catalogPage } from '$lib/catalog/access';
  import type { LayoutProps } from './$types';

  // UI-4b: each list page renders its own `PageHeader` (title, meta,
  // actions) with `CatalogTabs` in its `tabs` slot and the read-only reason
  // (`readOnlyReason`) as its description; this layout only gates on the
  // catalog page data.
  let { data, children }: LayoutProps = $props();
  const catalog = $derived(catalogPage(data));
</script>

{#if catalog}
  <div class="flex min-w-0 flex-1 flex-col">
    {@render children()}
  </div>
{/if}
