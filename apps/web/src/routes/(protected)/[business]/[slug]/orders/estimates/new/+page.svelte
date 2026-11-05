<script lang="ts">
  import { ordersPage } from '$lib/orders/access';
  import EditorPage from '$lib/estimates/EditorPage.svelte';
  import type { PageProps } from './$types';

  /** RX-70: a new estimate (Orders › Estimates › New estimate). */
  let { data }: PageProps = $props();
  const o = $derived(ordersPage(data));
</script>

{#if o}<EditorPage page={o} />{/if}
