<script lang="ts">
  import {
    GATEWAY_CLEAR_REASON_MAX,
    checkGatewayAttempt,
    clearGatewayAttempt,
    gatewayLabel,
    toPresentedError,
    type GatewayAttempt,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, ConfirmDialog, toast } from '@ocopus/ui';
  import { timeLabel } from '$lib/orders/format';
  import ReasonField from '$lib/orders/ReasonField.svelte';
  import { money } from '$lib/pos/money';

  /**
   * "Don't charge the customer again" (PRD 03 POS-FR-44/45, PRD 04 ORD-FR-23,
   * -72). A card or online charge on this order may have taken the money and
   * hasn't settled, so no device offers payment until it does. The state is
   * the server's (BE-POS-06): every device sees the same guard, and it clears
   * itself on settlement or a definitive failure. "Check again" asks the
   * gateway now. A manager (and only a manager) can clear a stuck guard, with
   * a reason that is audited on the order.
   */
  interface Props {
    attempt: GatewayAttempt;
    businessId: string;
    client: PolicyClient;
    timezone: string;
    canClear: boolean;
    /** Something changed (settled, failed, cleared): refetch the order. */
    onChanged: () => void;
    size?: 'md' | 'touch';
  }
  let { attempt, businessId, client, timezone, canClear, onChanged, size = 'md' }: Props = $props();

  const gateway = $derived(gatewayLabel(attempt.gateway));
  const amount = $derived(money(attempt.amountMinor, attempt.currency));
  const started = $derived(timeLabel(attempt.armedAt ?? attempt.startedAt, timezone));

  let checking = $state(false);
  let note = $state<string | null>(null);
  async function check() {
    if (checking) return;
    checking = true;
    note = null;
    try {
      const r = await checkGatewayAttempt(client, businessId, attempt.orderId);
      if (r.state === 'settled') {
        toast.success(`${amount} ${gateway} payment confirmed`, {
          description: r.refundRequired
            ? 'More than the bill was taken. Refund the extra from Payments.'
            : 'It is on the order now.',
        });
        onChanged();
      } else if (r.state === 'failed' || r.state === 'none') {
        toast.info('No money was taken', { description: 'You can take payment again.' });
        onChanged();
      } else {
        note = r.message;
      }
    } catch (e) {
      note = toPresentedError(e).message;
    } finally {
      checking = false;
    }
  }

  let clearOpen = $state(false);
  let reason = $state('');
  let clearing = $state(false);
  let clearError = $state<string | null>(null);
  async function clear() {
    if (!reason.trim() || clearing) return;
    clearing = true;
    clearError = null;
    try {
      await clearGatewayAttempt(client, businessId, attempt.orderId, reason);
      clearOpen = false;
      toast.success('Payment guard cleared', {
        description: 'Payment can be taken on this order again.',
      });
      onChanged();
    } catch (e) {
      clearError = toPresentedError(e).message;
    } finally {
      clearing = false;
    }
  }
</script>

<Alert tone="warning" title="Don't charge the customer again">
  <p>
    A {gateway} payment of <span class="font-semibold text-foreground tabular-nums">{amount}</span>
    started at {started}{attempt.startedByName ? ` by ${attempt.startedByName}` : ''}
    may have gone through. It hasn't been confirmed yet, so this order can't take another payment.
  </p>
  {#if note}<p class="mt-1 font-medium text-foreground" role="status">{note}</p>{/if}
  {#snippet actions()}
    <Button {size} variant="outline" disabled={checking} aria-busy={checking} onclick={check}>
      {checking ? 'Checking…' : 'Check again'}
    </Button>
    {#if canClear}
      <Button
        {size}
        variant="ghost"
        onclick={() => {
          reason = '';
          clearError = null;
          clearOpen = true;
        }}>Clear payment guard</Button
      >
    {/if}
  {/snippet}
</Alert>

{#if canClear}
  <ConfirmDialog
    bind:open={clearOpen}
    title="Clear the payment guard?"
    description="Only clear it once you've checked {gateway}: the {amount} payment started at {started} didn't go through. Anyone can then take payment on this order again."
    confirmLabel="Clear guard"
    tone="destructive"
    busy={clearing}
    confirmDisabled={!reason.trim()}
    onConfirm={clear}
  >
    <ReasonField
      bind:value={reason}
      label="Reason"
      chips={[`Not charged in ${gateway}`, 'Customer paid another way', 'Test payment']}
      max={GATEWAY_CLEAR_REASON_MAX}
      disabled={clearing}
    />
    <p class="text-[0.8125rem] text-muted-foreground">
      The reason is saved in the order's activity.
    </p>
    {#if clearError}<p class="text-sm font-medium text-destructive" role="alert">
        {clearError}
      </p>{/if}
  </ConfirmDialog>
{/if}
