<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, cn } from '@ocopus/ui';
  import { approvals } from './approvals.svelte';

  /**
   * CQ-12: "2 waiting", a persistent link to Orders › Approval while QR or
   * online orders wait for someone to accept them, for the POS header and
   * the Tables toolbar (the nav badge hides with the till's rail collapsed).
   * The count is the one `ApprovalAlerts` keeps (people who may accept);
   * renders nothing for anyone else, or while nothing waits. A count only,
   * never an amount, so it is the same for STAFF.
   */
  interface Props {
    /** The tenant base, e.g. `/restaurant/apla`. */
    tenant: string;
    /** Taller, for the touch till (48 px). */
    touch?: boolean;
    class?: string;
  }
  let { tenant, touch = false, class: className }: Props = $props();
  const count = $derived(approvals.count ?? 0);
</script>

{#if count > 0}
  <Button
    href={`${tenant}/orders/pending-approval`}
    variant="outline"
    size={touch ? 'touch' : 'sm'}
    data-waiting-orders
    aria-label={m.orders_waiting_chip_label({ count })}
    class={cn(
      'shrink-0 gap-1.5 rounded-full border-warning/40 bg-warning-soft text-warning-soft-foreground tabular-nums hover:bg-warning-soft/80',
      touch && 'text-sm',
      className,
    )}
  >
    <Icon name="open-orders" size={16} />
    {m.orders_waiting_chip({ count })}
  </Button>
{/if}
