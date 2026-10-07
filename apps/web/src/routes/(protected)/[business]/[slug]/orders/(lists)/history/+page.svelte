<script lang="ts">
  import OrderHistoryList from '$lib/orders/OrderHistoryList.svelte';
  import { getWorkspace } from '$lib/orders/workspace';

  // Order history (orders-kds-brief §7.1; ORD-FR-09..12).
  const w = getWorkspace();
</script>

<svelte:head><title>History · Orders · {w.page.businessName}</title></svelte:head>

<OrderHistoryList {w} mode="history" />
