<script lang="ts">
  import BrandItemEditorPage from '$lib/hq/BrandItemEditorPage.svelte';
  import type { PageProps } from './$types';

  /** HQ › Catalog › New item (RX-40): owners add a brand item every outlet reads. */
  let { data }: PageProps = $props();
</script>

{#if data.outcome === 'ok'}
  <BrandItemEditorPage brand={data.brand} coverage={data.coverage} itemId={null} />
{/if}
