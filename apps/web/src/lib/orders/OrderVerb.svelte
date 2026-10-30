<script lang="ts">
  import { setOrderStatus, type OrderView, type PolicyClient } from '@ocopus/client-core';
  import { nextOrderVerb, type SettableOrderStatus } from '@ocopus/domain/browser';
  import { Button, ConfirmDialog, Dialog, toast } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { classifyWrite } from './errors';
  import { shortNumber } from './format';
  import { getWorkspace } from './workspace';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The one forward action for an order (orders-kds-brief §1.2, ORD-FR-01):
   * Start, Serve or Complete, from the domain verb map, so an illegal move is
   * never offered. Completing with money still due asks first (ORD-FR-02):
   * Take payment, and for a manager Close unpaid (QA P0-1: the server closes
   * an unpaid bill only for MANAGER+ with `closeUnpaid`). A 409 refetches
   * and says so (ORD-FR-03).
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
    /** May close a bill unpaid (MANAGER+); defaults to the Orders workspace's answer. */
    closeUnpaid?: boolean;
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
    closeUnpaid = workspace?.page.access.closeUnpaid ?? false,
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
  const LABEL = {
    start: m.orders_verb_start,
    serve: m.orders_verb_serve_short,
    complete: m.orders_verb_complete,
  } as const;
  let busy = $state(false);
  let confirmOpen = $state(false);

  async function move(to: SettableOrderStatus, unpaid = false) {
    busy = true;
    try {
      await setOrderStatus(client, businessId, order.id, to, undefined, { closeUnpaid: unpaid });
      confirmOpen = false;
      toast.success(
        to === 'completed'
          ? m.orders_detail_completed_toast({ number: shortNumber(order) })
          : to === 'serving'
            ? m.orders_verb_served_toast({ number: shortNumber(order) })
            : m.orders_verb_started_toast({ number: shortNumber(order) }),
      );
    } catch (failure) {
      const f = classifyWrite(failure);
      confirmOpen = false;
      if (f.kind === 'changed') toast.info(f.message);
      else
        toast.error(m.orders_verb_couldnt_update({ number: shortNumber(order) }), {
          description: f.message,
        });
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
    {LABEL[verb.verb]()}
  </Button>
  {#if closeUnpaid}
    <ConfirmDialog
      bind:open={confirmOpen}
      title={m.orders_complete_due_title({ amount: money(order.balanceDueMinor, order.currency) })}
      description={m.orders_verb_due_body({ number: shortNumber(order) })}
      confirmLabel={m.orders_complete_unpaid()}
      tone="destructive"
      secondaryLabel={onTakePayment ? m.orders_take_payment() : undefined}
      onSecondary={onTakePayment ? () => onTakePayment?.(order) : undefined}
      {busy}
      onConfirm={() => move('completed', true)}
    />
  {:else if onTakePayment}
    <!-- STAFF: the bill closes when it is paid (QA P0-1). -->
    <ConfirmDialog
      bind:open={confirmOpen}
      title={m.orders_complete_due_title({ amount: money(order.balanceDueMinor, order.currency) })}
      description={m.orders_due_staff_body({ number: shortNumber(order) })}
      confirmLabel={m.orders_take_payment()}
      onConfirm={() => {
        confirmOpen = false;
        onTakePayment(order);
      }}
    />
  {:else}
    <Dialog.Root bind:open={confirmOpen}>
      <Dialog.Content class="max-w-sm">
        <Dialog.Header>
          <Dialog.Title
            >{m.orders_complete_due_title({
              amount: money(order.balanceDueMinor, order.currency),
            })}</Dialog.Title
          >
          <Dialog.Description
            >{m.orders_due_staff_body({ number: shortNumber(order) })}</Dialog.Description
          >
        </Dialog.Header>
        <Dialog.Footer>
          <Button size="touch" onclick={() => (confirmOpen = false)}>{m.common_ok()}</Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/if}
{/if}
