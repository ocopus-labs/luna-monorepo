<script lang="ts">
  import OrderHistoryList from '$lib/orders/OrderHistoryList.svelte';
  import { getWorkspace } from '$lib/orders/workspace';

  // Completed orders by completion time (orders-kds-brief §7.2; ORD-FR-13).
  const w = getWorkspace();
</script>

<svelte:head><title>Completed · Orders · {w.page.businessName}</title></svelte:head>

<OrderHistoryList {w} mode="completed" />
