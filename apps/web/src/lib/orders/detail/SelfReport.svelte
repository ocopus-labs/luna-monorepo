<script lang="ts">
  import {
    ApiError,
    confirmSelfReport,
    rejectSelfReport,
    toPresentedError,
    type PaymentView,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Button, ConfirmDialog, toast } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { tenderLabel } from '$lib/pos/tenders';
  import { timeLabel } from '../format';
  import ReasonField from '../ReasonField.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * A payment the customer says they made (ORD-FR-26..30). The one boxed
   * block on the order page: it's a decision. Confirm asks first, then sends
   * the loaded row's `updatedAt`; Reject takes an optional reason. Both lock
   * while either is in flight. A 409 means the report changed: refetch and
   * say so here, not in a toast.
   */
  interface Props {
    report: PaymentView;
    businessId: string;
    client: PolicyClient;
    timezone: string;
    canDecide: boolean;
    onChanged: () => void;
  }
  let { report, businessId, client, timezone, canDecide, onChanged }: Props = $props();
  let busy = $state<'confirm' | 'reject' | null>(null);
  let confirmOpen = $state(false);
  let rejectOpen = $state(false);
  let reason = $state('');
  let notice = $state<string | null>(null);

  function fail(e: unknown) {
    if (e instanceof ApiError && e.status === 409) {
      notice = m.orders_self_changed();
    } else if (e instanceof ApiError && e.status === 429) {
      notice = m.orders_too_many_tries({ seconds: e.retryAfterSeconds ?? 2 });
    } else {
      notice = toPresentedError(e).message;
    }
  }

  async function confirm() {
    busy = 'confirm';
    notice = null;
    try {
      await confirmSelfReport(client, businessId, report.id, report.updatedAt);
      confirmOpen = false;
      toast.success(
        m.orders_self_confirmed({ amount: money(report.amountMinor, report.currency) }),
        {
          description: m.orders_self_bill_updated(),
        },
      );
    } catch (e) {
      confirmOpen = false;
      fail(e);
    } finally {
      busy = null;
      onChanged();
    }
  }

  async function reject() {
    busy = 'reject';
    notice = null;
    try {
      await rejectSelfReport(
        client,
        businessId,
        report.id,
        report.updatedAt,
        reason.trim() || undefined,
      );
      rejectOpen = false;
      toast.success(m.orders_self_rejected(), { description: m.orders_self_still_due() });
    } catch (e) {
      rejectOpen = false;
      fail(e);
    } finally {
      busy = null;
      onChanged();
    }
  }
</script>

<div
  class="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-warning-soft-foreground"
  data-self-report
>
  <div class="flex items-start justify-between gap-3">
    <div class="flex flex-col gap-0.5">
      <p class="text-[0.8125rem] font-medium">{m.orders_self_title()}</p>
      <p class="text-2xl leading-8 font-semibold tracking-tight text-foreground tabular-nums">
        {money(report.amountMinor, report.currency)}
      </p>
      <p class="text-[0.8125rem]">
        {tenderLabel(report.method)} · {report.reference
          ? m.orders_ref({ reference: report.reference })
          : m.orders_self_no_reference()} · {m.orders_self_reported_at({
          time: timeLabel(report.createdAt, timezone),
        })}
      </p>
    </div>
  </div>
  <p class="text-sm">{m.orders_self_check_bank()}</p>
  {#if notice}<p class="text-sm font-medium text-foreground" role="alert">{notice}</p>{/if}
  {#if canDecide}
    <div class="flex gap-2">
      <Button
        variant="outline"
        size="md"
        class="flex-1"
        disabled={busy !== null}
        onclick={() => {
          reason = '';
          rejectOpen = true;
        }}>{m.orders_self_reject()}</Button
      >
      <Button size="md" class="flex-1" disabled={busy !== null} onclick={() => (confirmOpen = true)}
        >{m.orders_self_confirm_received()}</Button
      >
    </div>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmOpen}
  title={m.orders_self_arrived_title({ amount: money(report.amountMinor, report.currency) })}
  description={m.orders_self_arrived_body()}
  confirmLabel={m.orders_self_yes_arrived()}
  busy={busy === 'confirm'}
  onConfirm={confirm}
/>
<ConfirmDialog
  bind:open={rejectOpen}
  title={m.orders_self_reject_title()}
  description={m.orders_self_reject_body()}
  confirmLabel={m.orders_self_reject_report()}
  tone="destructive"
  busy={busy === 'reject'}
  onConfirm={reject}
>
  <ReasonField
    bind:value={reason}
    chips={[
      m.orders_self_chip_not_received(),
      m.orders_self_chip_wrong_amount(),
      m.orders_self_chip_wrong_reference(),
    ]}
    max={500}
  />
</ConfirmDialog>
