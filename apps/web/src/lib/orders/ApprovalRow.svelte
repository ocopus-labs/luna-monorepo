<script lang="ts">
  import { acceptOrder, rejectOrder, type OrderView, type PolicyClient } from '@ocopus/client-core';
  import { APPROVAL_THRESHOLDS } from '@ocopus/domain/browser';
  import { Badge, Button, Checkbox, ConfirmDialog, Field, Icon, IconButton, cn, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { money } from '$lib/pos/money';
  import AgeText from './AgeText.svelte';
  import { classifyWrite } from './errors';
  import {
    itemsSummary,
    paymentStatus,
    placeLabel,
    riskFlagLabels,
    shortNumber,
    sourceLabel,
  } from './format';
  import ReasonField from './ReasonField.svelte';

  /**
   * A customer order waiting to be accepted (orders-kds-brief §6; ORD-FR-46..48;
   * qr-ordering-simple-brief S1/S2). The row expands inline to show every
   * line, its picks and notes, and the server's total before Accept, so
   * nothing is accepted unseen. A table-QR order is decided by STAFF and up,
   * an online one by MANAGER and up (BE-29, BE-QR-04; `canDecide` is worked
   * out per order by the caller). A table-QR order shows no payment label:
   * it's paid at the end, so "unpaid" is normal. Reject can mark a QR order
   * as spam (BE-OO-29). Someone deciding first returns 409
   * `ORDER_ALREADY_DECIDED`: the row leaves and says so.
   */
  interface Props {
    order: OrderView;
    href: string;
    now: number;
    businessId: string;
    client: PolicyClient;
    canDecide: boolean;
    expanded: boolean;
    compact?: boolean;
    onToggle: () => void;
    onDecided: (orderId: string) => void;
    onChanged: () => void;
  }

  let {
    order,
    href,
    now,
    businessId,
    client,
    canDecide,
    expanded,
    compact = false,
    onToggle,
    onDecided,
    onChanged,
  }: Props = $props();

  const name = $derived(order.customerName);
  const source = $derived(sourceLabel(order));
  const risks = $derived(riskFlagLabels(order));
  const pay = $derived(paymentStatus(order.paymentStatus));
  const prepaid = $derived(order.paymentStatus === 'paid' || order.paymentStatus === 'partial');
  /** A table-QR order: pay at the end, spam reject, decided on the floor. */
  const tableQr = $derived(order.orderSource === 'customer_qr');
  let busy = $state<'accept' | 'reject' | null>(null);
  let rejectOpen = $state(false);
  let reason = $state('');
  let spam = $state(false);

  async function accept() {
    busy = 'accept';
    try {
      await acceptOrder(client, businessId, order.id);
      onDecided(order.id);
      toast.success(`Accepted ${shortNumber(order)}`, { description: 'Sent to the kitchen.' });
    } catch (failure) {
      const f = classifyWrite(failure);
      if (f.kind === 'decided') {
        onDecided(order.id);
        toast.info(f.message);
      } else toast.error(`Couldn't accept ${shortNumber(order)}`, { description: f.message });
    } finally {
      busy = null;
      onChanged();
    }
  }

  async function reject() {
    busy = 'reject';
    try {
      // BE-OO-29: the reason "spam" blocks the phone and device for 30 days.
      const { refunded } = await rejectOrder(
        client,
        businessId,
        order.id,
        tableQr && spam ? 'spam' : reason.trim() || undefined,
      );
      rejectOpen = false;
      onDecided(order.id);
      toast.success(`Rejected ${shortNumber(order)}`, {
        description:
          refunded > 0
            ? `${money(order.pricing.totalMinor, order.currency)} is on its way back to the customer.`
            : undefined,
      });
    } catch (failure) {
      const f = classifyWrite(failure);
      rejectOpen = false;
      if (f.kind === 'decided') {
        onDecided(order.id);
        toast.info(f.message);
      } else if (f.kind === 'refund-required') {
        // ORD-FR-48: money held outside the gateway (a confirmed UPI report,
        // cash) is refunded by hand on the order page, then rejected.
        toast.warning(`Refund ${shortNumber(order)} first`, {
          description: f.message,
          action: { label: 'Open order', onClick: () => void goto(href) },
        });
      } else if (f.kind === 'refund-pending') {
        toast.warning(`Refund for ${shortNumber(order)} is still pending`, {
          description: f.message,
          action: { label: 'Open order', onClick: () => void goto(href) },
        });
      } else if (f.kind === 'refund-failed') {
        toast.error(`Nothing was refunded for ${shortNumber(order)}`, {
          description: f.message,
          action: { label: 'Open order', onClick: () => void goto(href) },
        });
      } else toast.error(`Couldn't reject ${shortNumber(order)}`, { description: f.message });
    } finally {
      busy = null;
      onChanged();
    }
  }
</script>

<div class="flex flex-col py-3">
  <div class={cn('flex flex-wrap items-center gap-x-4 gap-y-2', compact && 'gap-x-3')}>
    <IconButton
      label={expanded ? `Hide ${shortNumber(order)} items` : `Show ${shortNumber(order)} items`}
      icon={expanded ? 'chevron-down' : 'chevron-right'}
      aria-expanded={expanded}
      variant="ghost"
      onclick={onToggle}
    />
    <a
      {href}
      class="flex min-w-0 flex-1 flex-col rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span class="flex min-w-0 items-baseline gap-2">
        <span
          class="text-[1.0625rem] leading-6 font-semibold tracking-tight text-foreground tabular-nums"
          >{shortNumber(order)}</span
        >
        {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
        <span class="truncate text-sm text-muted-foreground">{placeLabel(order)}</span>
      </span>
      <span class="truncate text-[0.8125rem] text-muted-foreground">
        {name ? `${name} · ` : ''}{itemsSummary(order, compact ? 2 : 3)}
      </span>
      {#if risks.length > 0}
        <span class="mt-1 flex flex-wrap gap-1.5">
          {#each risks as risk (risk)}
            <Badge tone="warning" class="h-5 gap-1 px-1.5"
              ><Icon name="warning" size={16} />{risk}</Badge
            >
          {/each}
        </span>
      {/if}
    </a>
    <span class={cn('flex flex-col items-end', compact && 'self-start')}>
      <span class="text-sm font-semibold text-foreground tabular-nums"
        >{money(order.pricing.totalMinor, order.currency)}</span
      >
      {#if !tableQr}<span class="text-[0.8125rem] text-muted-foreground">{pay.label}</span>{/if}
    </span>
    {#if !compact}
      <AgeText from={order.createdAt} {now} thresholds={APPROVAL_THRESHOLDS} suffix=" waiting" />
    {/if}
    {#if canDecide}
      <span
        class={cn('flex w-full items-center gap-2', !compact && 'sm:w-auto', compact && 'pl-14')}
      >
        {#if compact}
          <AgeText
            from={order.createdAt}
            {now}
            thresholds={APPROVAL_THRESHOLDS}
            suffix=" waiting"
            class="mr-auto"
          />
        {/if}
        <Button
          variant="outline"
          size="md"
          class={cn(!compact && 'flex-1 sm:flex-none')}
          disabled={busy !== null}
          onclick={() => {
            reason = '';
            spam = false;
            rejectOpen = true;
          }}>Reject</Button
        >
        <Button
          size="md"
          class={cn(!compact && 'flex-1 sm:flex-none')}
          disabled={busy !== null}
          aria-busy={busy === 'accept'}
          onclick={accept}
        >
          {busy === 'accept' ? 'Accepting…' : 'Accept'}
        </Button>
      </span>
    {:else}
      <span
        class={cn(
          'flex w-full items-center justify-between gap-2 text-[0.8125rem] text-muted-foreground',
          !compact && 'sm:w-auto',
        )}
      >
        {#if compact}<AgeText
            from={order.createdAt}
            {now}
            thresholds={APPROVAL_THRESHOLDS}
            suffix=" waiting"
          />{/if}
        {tableQr ? 'Waiting for staff to accept' : 'Waiting for a manager'}
      </span>
    {/if}
  </div>

  {#if expanded}
    <div class="mt-3 ml-14 flex max-w-2xl flex-col gap-2 border-l pl-4">
      <ul class="flex flex-col gap-2">
        {#each order.lines as line (line.id)}
          <li class="flex items-start justify-between gap-4 text-sm">
            <span class="flex min-w-0 gap-3">
              <span class="w-6 shrink-0 font-semibold tabular-nums">{line.quantity}</span>
              <span class="flex min-w-0 flex-col">
                <span class="font-medium text-foreground">{line.name}</span>
                {#if line.options.length > 0}<span class="text-[0.8125rem] text-muted-foreground"
                    >{line.options.join(' · ')}</span
                  >{/if}
                {#if line.notes}
                  <span class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-warning">
                    <Icon name="note" class="size-3.5" />{line.notes}
                  </span>
                {/if}
              </span>
            </span>
            <span class="text-muted-foreground tabular-nums"
              >{money(line.totalMinor, order.currency)}</span
            >
          </li>
        {/each}
      </ul>
      {#if order.notes}
        <p class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-warning">
          <Icon name="note" class="size-3.5" />{order.notes}
        </p>
      {/if}
      <p
        class="flex flex-wrap gap-x-4 border-t pt-2 text-[0.8125rem] text-muted-foreground tabular-nums"
      >
        {#each order.pricing.taxLines as t (t.label)}<span
            >{t.label} {money(t.amountMinor, order.currency)}</span
          >{/each}
        <span class="font-semibold text-foreground"
          >Total {money(order.pricing.totalMinor, order.currency)}</span
        >
      </p>
    </div>
  {/if}
</div>

<ConfirmDialog
  bind:open={rejectOpen}
  title="Reject order {shortNumber(order)}?"
  description={prepaid
    ? `${money(order.pricing.totalMinor, order.currency)} was paid online. Rejecting refunds it to the customer through the same gateway, then tells them the order wasn't accepted.`
    : 'The guest is told the restaurant couldn’t take this order.'}
  confirmLabel="Reject order"
  cancelLabel="Keep order"
  tone="destructive"
  busy={busy === 'reject'}
  onConfirm={reject}
>
  {#if !spam}
    <ReasonField
      bind:value={reason}
      chips={['Item unavailable', 'Kitchen closing', 'Too busy right now']}
      max={500}
      disabled={busy === 'reject'}
    />
  {/if}
  {#if tableQr}
    <Field.Root orientation="horizontal" disabled={busy === 'reject'}>
      <Checkbox bind:checked={spam} />
      <Field.Label>This is spam: block this phone and device for 30 days</Field.Label>
    </Field.Root>
  {/if}
</ConfirmDialog>
