<script lang="ts">
  import { trackerPath, type GuestCalls } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, cn } from '@ocopus/ui';
  import { storePath } from '$lib/guest-host';
  import { money } from './customer.svelte';

  /**
   * CQ-22 (R-18): a guest who scans the table QR again after ordering lands
   * on the menu; this links back to their order and the running bill. Only
   * this phone's own order (the API matches the device), never another
   * guest's at the table.
   */
  interface Props {
    order: NonNullable<GuestCalls['yourOrder']> | null | undefined;
    class?: string;
  }
  let { order, class: className }: Props = $props();
</script>

{#if order}
  <section
    aria-label={m.store_your_order_label()}
    data-your-order
    class={cn(
      'mb-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-muted/70 px-4 py-3 dark:bg-muted/50',
      className,
    )}
  >
    <p class="min-w-0 flex-1 text-[0.9375rem]">
      <span class="block font-semibold">
        {order.awaitingApproval ? m.store_your_order_waiting() : m.store_your_bill()}
      </span>
      {#if !order.awaitingApproval && order.balanceDue > 0}
        <span class="block text-muted-foreground tabular-nums">
          {m.store_your_bill_due({ amount: money(order.balanceDue, order.currency) })}
        </span>
      {/if}
    </p>
    <Button
      href={storePath(trackerPath(order.trackingToken))}
      size="sm"
      variant="outline"
      class="shrink-0"
    >
      {order.awaitingApproval ? m.store_your_order_view() : m.store_your_bill_view()}
      <Icon name="arrow-right" size={16} />
    </Button>
  </section>
{/if}
