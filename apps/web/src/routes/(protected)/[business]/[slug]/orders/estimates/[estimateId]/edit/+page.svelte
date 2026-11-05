<script lang="ts">
  import { ordersPage } from '$lib/orders/access';
  import EditorPage from '$lib/estimates/EditorPage.svelte';
  import type { PageProps } from './$types';

  /** RX-70: change an estimate's lines and terms (draft, sent or expired). */
  let { data, params }: PageProps = $props();
  const o = $derived(ordersPage(data));
</script>

{#if o}
  {#key params.estimateId}<EditorPage page={o} estimateId={params.estimateId} />{/key}
{/if}
