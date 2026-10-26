<script lang="ts">
  import { page } from '$app/state';
  import BrandItemEditorPage from '$lib/hq/BrandItemEditorPage.svelte';
  import type { PageProps } from './$types';

  /** HQ › Catalog › one brand item (RX-40); read-only for HQ members who aren't owners. */
  let { data }: PageProps = $props();
</script>

{#if data.outcome === 'ok'}
  {#key page.params.itemId}
    <BrandItemEditorPage
      brand={data.brand}
      coverage={data.coverage}
      itemId={page.params.itemId ?? null}
    />
  {/key}
{/if}
