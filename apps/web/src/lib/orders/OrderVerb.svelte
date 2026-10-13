<script lang="ts">
  import { setOrderStatus, type OrderView, type PolicyClient } from '@ocopus/client-core';
  import { nextOrderVerb, type SettableOrderStatus } from '@ocopus/domain/browser';
  import { Button, ConfirmDialog, toast } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { classifyWrite } from './errors';
  import { shortNumber } from './format';
  import { getWorkspace } from './workspace';

  /**
   * The one forward action for an order (orders-kds-brief §1.2, ORD-FR-01):
   * Start, Serve or Complete, from the domain verb map, so an illegal move is
   * never offered. Completing with money still due asks first and offers
   * Take payment instead (ORD-FR-02). A 409 refetches and says so (ORD-FR-03).
   */
  interface Props {
    order: OrderView;
    businessId: string;
    client: PolicyClient;
    /** Refetch after any outcome. */
    onChanged: () => void;
    /** Open the payment surface instead of completing unpaid. */
    onTakePayment?: (order: OrderView) => void;
    /** The business runs a kitchen display; defaults to the Orders workspace's answer. */
    kitchenDisplay?: boolean;
    size?: 'sm' | 'md' | 'touch';
    variant?: 'primary' | 'outline';
    class?: string;
  }

  const workspace = getWorkspace();
  let {
    order,
    businessId,
    client,
    onChanged,
    onTakePayment,
    kitchenDisplay = workspace?.page.access.kitchenDisplay ?? true,
    size = 'sm',
    variant = 'outline',
    class: className,
  }: Props = $props();

  const verb = $derived(
    nextOrderVerb({
      status: order.status,
      orderType: order.orderType,
      items: order.lines,
      kitchenDisplay,
    }),
  );
  const LABEL = { start: 'Start', serve: 'Serve', complete: 'Complete' } as const;
  let busy = $state(false);
  let confirmOpen = $state(false);

  async function move(to: SettableOrderStatus) {
    busy = true;
    try {
      await setOrderStatus(client, businessId, order.id, to);
      confirmOpen = false;
      toast.success(
        to === 'completed'
          ? `Order ${shortNumber(order)} completed`
          : to === 'serving'
            ? `Order ${shortNumber(order)} served`
            : `Order ${shortNumber(order)} started`,
      );
    } catch (failure) {
      const f = classifyWrite(failure);
      confirmOpen = false;
      if (f.kind === 'changed') toast.info(f.message);
      else toast.error(`Couldn't update ${shortNumber(order)}`, { description: f.message });
    } finally {
      busy = false;
      onChanged();
    }
  }

  function press() {
    if (!verb) return;
    if (verb.to === 'completed' && order.balanceDueMinor > 0n) {
      confirmOpen = true;
      return;
    }
    void move(verb.to as SettableOrderStatus);
  }
</script>

{#if verb}
  <Button {size} {variant} class={className} disabled={busy} aria-busy={busy} onclick={press}>
    {LABEL[verb.verb]}
  </Button>
  <ConfirmDialog
    bind:open={confirmOpen}
    title="{money(order.balanceDueMinor, order.currency)} is still due"
    description="Order {shortNumber(
      order,
    )} hasn't been paid in full. Take the payment first, or complete it unpaid."
    confirmLabel="Complete unpaid"
    secondaryLabel={onTakePayment ? 'Take payment' : undefined}
    onSecondary={onTakePayment ? () => onTakePayment?.(order) : undefined}
    {busy}
    onConfirm={() => move('completed')}
  />
{/if}
