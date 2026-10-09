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
      notice =
        'This payment changed or was already processed. It has been refreshed — check it again.';
    } else if (e instanceof ApiError && e.status === 429) {
      notice = `Too many tries. Try again in ${e.retryAfterSeconds ?? 2} s.`;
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
      toast.success(`${money(report.amountMinor, report.currency)} confirmed`, {
        description: 'The bill is updated.',
      });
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
      toast.success('Report rejected', { description: 'The bill still shows as due.' });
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
      <p class="text-[0.8125rem] font-medium">Payment reported by the customer</p>
      <p class="text-2xl leading-8 font-semibold tracking-tight text-foreground tabular-nums">
        {money(report.amountMinor, report.currency)}
      </p>
      <p class="text-[0.8125rem]">
        {tenderLabel(report.method)} · {report.reference
          ? `Ref ${report.reference}`
          : 'No reference given'} · Reported {timeLabel(report.createdAt, timezone)}
      </p>
    </div>
  </div>
  <p class="text-sm">Check your bank or UPI app before confirming.</p>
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
        }}>Reject</Button
      >
      <Button size="md" class="flex-1" disabled={busy !== null} onclick={() => (confirmOpen = true)}
        >Confirm received</Button
      >
    </div>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Did {money(report.amountMinor, report.currency)} arrive?"
  description="Only confirm once you see it in your bank or UPI app. This marks it as paid."
  confirmLabel="Yes, it arrived"
  busy={busy === 'confirm'}
  onConfirm={confirm}
/>
<ConfirmDialog
  bind:open={rejectOpen}
  title="Reject the customer's report?"
  description="Use this when the money didn't arrive. The bill stays due."
  confirmLabel="Reject report"
  tone="destructive"
  busy={busy === 'reject'}
  onConfirm={reject}
>
  <ReasonField
    bind:value={reason}
    chips={['Not received', 'Wrong amount', 'Wrong reference']}
    max={500}
  />
</ConfirmDialog>
