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
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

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
        toast.success(m.pay_guard_confirmed({ amount, gateway }), {
          description: r.refundRequired ? m.pay_guard_refund_extra() : m.pay_guard_on_order(),
        });
        onChanged();
      } else if (r.state === 'failed' || r.state === 'none') {
        toast.info(m.pay_guard_no_money(), { description: m.pay_guard_take_again() });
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
      toast.success(m.pay_guard_cleared(), { description: m.pay_guard_cleared_body() });
      onChanged();
    } catch (e) {
      clearError = toPresentedError(e).message;
    } finally {
      clearing = false;
    }
  }
</script>

<Alert tone="warning" title={m.pay_guard_title()}>
  <p>
    <RichText
      text={attempt.startedByName
        ? m.pay_guard_body_by({
            gateway,
            amount: slot('amount'),
            time: started,
            name: attempt.startedByName,
          })
        : m.pay_guard_body({ gateway, amount: slot('amount'), time: started })}
    >
      {#snippet part()}<span class="font-semibold text-foreground tabular-nums">{amount}</span
        >{/snippet}
    </RichText>
  </p>
  {#if note}<p class="mt-1 font-medium text-foreground" role="status">{note}</p>{/if}
  {#snippet actions()}
    <Button {size} variant="outline" disabled={checking} aria-busy={checking} onclick={check}>
      {checking ? m.common_checking() : m.pay_guard_check_again()}
    </Button>
    {#if canClear}
      <Button
        {size}
        variant="ghost"
        onclick={() => {
          reason = '';
          clearError = null;
          clearOpen = true;
        }}>{m.pay_guard_clear()}</Button
      >
    {/if}
  {/snippet}
</Alert>

{#if canClear}
  <ConfirmDialog
    bind:open={clearOpen}
    title={m.pay_guard_clear_title()}
    description={m.pay_guard_clear_body({ gateway, amount, time: started })}
    confirmLabel={m.pay_guard_clear_confirm()}
    tone="destructive"
    busy={clearing}
    confirmDisabled={!reason.trim()}
    onConfirm={clear}
  >
    <ReasonField
      bind:value={reason}
      label={m.common_reason()}
      chips={[
        m.pay_guard_chip_not_charged({ gateway }),
        m.pay_guard_chip_paid_other(),
        m.pay_guard_chip_test(),
      ]}
      max={GATEWAY_CLEAR_REASON_MAX}
      disabled={clearing}
    />
    <p class="text-[0.8125rem] text-muted-foreground">
      {m.pay_guard_reason_saved()}
    </p>
    {#if clearError}<p class="text-sm font-medium text-destructive" role="alert">
        {clearError}
      </p>{/if}
  </ConfirmDialog>
{/if}
