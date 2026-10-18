<script lang="ts">
  import OrderHistoryList from '$lib/orders/OrderHistoryList.svelte';
  import { getWorkspace } from '$lib/orders/workspace';
  import { m } from '@ocopus/i18n/messages';

  // Completed orders by completion time (orders-kds-brief §7.2; ORD-FR-13).
  const w = getWorkspace();
</script>

<svelte:head
  ><title
    >{m.orders_page_title_completed({
      label: m.orders_back_to_orders(),
      business: w.page.businessName,
    })}</title
  ></svelte:head
>

<OrderHistoryList {w} mode="completed" />
