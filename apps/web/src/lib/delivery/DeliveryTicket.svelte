<script lang="ts">
  import {
    callNumber,
    elapsedTone,
    formatTime,
    minutesSinceIso,
    nextDeliveryAction,
    type DeliveryBoardItem,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Button, Icon, cn } from '@ocopus/ui';
  import type { DeliveryAccess } from './access';
  import { money, statusLabel, statusTone, vehicleWord } from './workspace';

  /**
   * One delivery ticket (delivery-brief §3.1): the board's only card. Dense
   * and typographic: call number and elapsed time, the guest and (MANAGER+)
   * the fee, the address, the driver, and the one next step as a full-width
   * button. The whole ticket opens the details panel.
   */
  interface Props {
    item: DeliveryBoardItem;
    access: DeliveryAccess;
    currency: string;
    timezone: string;
    now: number;
    selected?: boolean;
    /** A write is in flight for this ticket. */
    busy?: boolean;
    /** Writes are paused (offline, grace). */
    frozen?: boolean;
    onOpen: (item: DeliveryBoardItem) => void;
    onAssign: (item: DeliveryBoardItem) => void;
    onAdvance: (item: DeliveryBoardItem, to: 'picked_up' | 'in_transit' | 'delivered') => void;
    onHover?: (id: string | null) => void;
  }

  let {
    item,
    access,
    currency,
    timezone,
    now,
    selected = false,
    busy = false,
    frozen = false,
    onOpen,
    onAssign,
    onAdvance,
    onHover,
  }: Props = $props();

  const ended = $derived(item.stage === 'done');
  // QA-5: a failed delivery waiting for staff; a delivery that can't go out yet.
  const needsAction = $derived(item.stage === 'needs_action');
  const block = $derived(item.dispatchBlock);
  const call = $derived(callNumber(item.order));
  const elapsed = $derived(ended || needsAction ? null : minutesSinceIso(item.order.createdAt || item.createdAt, now));
  const tone = $derived(elapsedTone(elapsed));
  const next = $derived(ended || needsAction ? null : nextDeliveryAction(item.status));
  const free = $derived(Number(item.deliveryFee) === 0);
  const awaitingApproval = $derived(item.order.status === 'pending_approval');
  const orderCancelled = $derived(item.order.status === 'cancelled' && !ended);
  const nextLabel = $derived(
    next === 'assign'
      ? m.dlv_action_assign()
      : next === 'picked_up'
        ? m.dlv_action_picked_up()
        : next === 'in_transit'
          ? m.dlv_action_on_the_way()
          : next === 'delivered'
            ? m.dlv_action_delivered()
            : '',
  );
  // Not before the order is accepted; an unpaid online order may still be
  // assigned (a manager then chooses to switch it to cash on delivery), but
  // nothing moves it on the board until then.
  const showNext = $derived(
    next === 'assign'
      ? access.assign && block !== 'not_accepted'
      : next !== null && access.advance && !orderCancelled && block === null,
  );
</script>

<article
  data-testid="delivery-ticket"
  data-delivery={item.id}
  data-status={item.status}
  class={cn(
    'group relative flex flex-col gap-1.5 rounded-2xl border bg-card p-3.5 text-left transition-shadow',
    'hover:shadow-sm',
    selected && 'border-primary ring-1 ring-primary',
    ended && 'bg-muted/40',
  )}
  onmouseenter={() => onHover?.(item.id)}
  onmouseleave={() => onHover?.(null)}
>
  <Button
    variant="ghost"
    data-open
    class="absolute inset-0 h-auto w-full rounded-2xl p-0 hover:bg-transparent"
    aria-label={m.dlv_ticket_open({
      call,
      name: item.customerName ?? m.dlv_guest(),
      status: statusLabel(item.status),
    })}
    aria-current={selected ? 'true' : undefined}
    onclick={() => onOpen(item)}
  ></Button>

  <div class="pointer-events-none flex items-baseline justify-between gap-3">
    <span class="text-[1.0625rem] leading-6 font-semibold tracking-[-0.01em] text-foreground tabular-nums">
      <span class="text-muted-foreground">#</span>{call}
    </span>
    {#if needsAction}
      <Badge tone="destructive">{m.dlv_stage_needs_action()}</Badge>
    {:else if ended}
      {#if item.resolution === 'pickup'}
        <Badge tone="neutral">{m.dlv_resolved_pickup()}</Badge>
      {:else}
        <Badge tone={statusTone(item.status)}>{statusLabel(item.status)}</Badge>
      {/if}
    {:else if elapsed !== null}
      <span
        class={cn(
          'text-[0.875rem] tabular-nums',
          tone === 'critical'
            ? 'font-semibold text-destructive'
            : tone === 'warning'
              ? 'font-medium text-warning-soft-foreground'
              : 'text-muted-foreground',
        )}>{m.dlv_minutes({ minutes: String(elapsed) })}</span
      >
    {/if}
  </div>

  <div class="pointer-events-none flex items-baseline justify-between gap-3">
    <span class="min-w-0 truncate text-[0.9375rem] font-medium text-foreground"
      >{item.customerName ?? m.dlv_guest()}</span
    >
    {#if access.money}
      <span class="shrink-0 text-[0.875rem] text-foreground tabular-nums"
        >{free ? m.dlv_fee_free() : money(item.deliveryFee, currency)}</span
      >
    {/if}
  </div>

  {#if item.customerAddress}
    <p class="pointer-events-none line-clamp-2 text-[0.8125rem] leading-5 text-muted-foreground">
      {item.customerAddress}
    </p>
  {/if}

  <div class="pointer-events-none flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem]">
    {#if item.driver}
      <span class="flex min-w-0 items-center gap-1.5 text-foreground">
        <Icon name="delivery" size={16} class="shrink-0 text-muted-foreground" />
        <span class="truncate"
          >{item.driver.name}{#if item.driver.vehicleType}<span class="text-muted-foreground"
              >{` · ${vehicleWord(item.driver.vehicleType)}`}</span
            >{/if}</span
        >
      </span>
    {:else if !ended}
      <span class="font-medium text-warning-soft-foreground">{m.dlv_unassigned()}</span>
    {/if}
    {#if awaitingApproval}<Badge tone="warning">{m.dlv_awaiting_approval()}</Badge>{/if}
    {#if block === 'awaiting_online_payment'}<Badge tone="warning">{m.dlv_awaiting_online_payment()}</Badge>{/if}
    {#if orderCancelled}<Badge tone="destructive">{m.dlv_order_cancelled()}</Badge>{/if}
    {#if ended && item.endedAt}
      <span class="text-muted-foreground tabular-nums">· {formatTime(item.endedAt, { timeZone: timezone })}</span>
    {/if}
  </div>

  {#if needsAction && item.failedReason}
    <p class="pointer-events-none line-clamp-2 text-[0.8125rem] leading-5 text-destructive">{item.failedReason}</p>
  {/if}

  {#if needsAction && access.reassign}
    <Button
      size="md"
      variant="primary"
      block
      class="relative z-10 mt-1.5"
      disabled={frozen}
      data-testid="delivery-decide"
      onclick={() => onOpen(item)}>{m.dlv_action_decide()}</Button
    >
  {:else if showNext}
    <Button
      size="md"
      variant={next === 'assign' ? 'primary' : 'outline'}
      block
      class="relative z-10 mt-1.5"
      loading={busy}
      disabled={frozen || busy}
      onclick={() => (next === 'assign' ? onAssign(item) : next && onAdvance(item, next))}
      >{nextLabel}</Button
    >
  {/if}
</article>
