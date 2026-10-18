<script lang="ts">
  import OrderHistoryList from '$lib/orders/OrderHistoryList.svelte';
  import { getWorkspace } from '$lib/orders/workspace';
  import { m } from '@ocopus/i18n/messages';

  // Order history (orders-kds-brief §7.1; ORD-FR-09..12).
  const w = getWorkspace();
</script>

<svelte:head
  ><title
    >{m.orders_page_title_history({
      label: m.orders_back_to_orders(),
      business: w.page.businessName,
    })}</title
  ></svelte:head
>

<OrderHistoryList {w} mode="history" />
