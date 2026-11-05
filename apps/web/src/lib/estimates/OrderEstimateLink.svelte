<script lang="ts">
  import { estimateKeys, fetchEstimates, type PolicyClient } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-70: on an order made from an estimate, the way back to it ("From
   * estimate EST2627/000004"). Nothing renders for any other order.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    orderId: string;
    tenant: string;
  }
  let { client, businessId, orderId, tenant }: Props = $props();
  const filters = $derived({ orderId, limit: 1 });
  const q = createQuery(() => ({
    queryKey: estimateKeys.list(businessId, filters),
    queryFn: () => fetchEstimates(client, businessId, filters),
    staleTime: 60_000,
  }));
  const source = $derived(q.data?.estimates[0] ?? null);
</script>

{#if source}
  <p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" data-order-estimate>
    <Icon name="receipts" size={16} />
    {m.orders_est_from_estimate()}
    <Button
      variant="link"
      class="h-auto min-h-11 p-0 tabular-nums"
      href={`${tenant}/orders/estimates/${source.id}`}>{source.number}</Button
    >
  </p>
{/if}
