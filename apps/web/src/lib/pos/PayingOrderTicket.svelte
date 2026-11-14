<script lang="ts">
  import {
    formatPoints,
    shortOrderNumber,
    type PosCustomer,
    type PosOrder,
  } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import { money } from './money';

  /**
   * CQ-26 (CE-2): the right-hand panel while an existing order is being
   * paid (an online or QR order, a ticket sent to the kitchen earlier). It
   * shows that order's own lines, read only, and its customer, instead of
   * the empty cart. Amounts are the server's, never summed here; they are
   * the bill being paid, so STAFF see them as they do today.
   */
  interface Props {
    order: PosOrder;
    customer: PosCustomer | null;
    customerLoading: boolean;
    /** The customer's points, when loyalty is on for this business. */
    points: { balance: number | null; tierName: string | null } | null;
    /** Customers are on for this person (the chip and Attach show). */
    showCustomer: boolean;
    /** Attach is offered: online, unpaid, no customer yet. */
    canAttach: boolean;
    /** Offline: say attaching waits for the connection. */
    offline: boolean;
    attaching: boolean;
    payingLabel: string;
    paid: boolean;
    onAttach: () => void;
  }

  let {
    order,
    customer,
    customerLoading,
    points,
    showCustomer,
    canAttach,
    offline,
    attaching,
    payingLabel,
    paid,
    onAttach,
  }: Props = $props();

  const fmt = (minor: bigint) => money(minor, order.currency);
  const lines = $derived(order.lines.filter((l) => !l.cancelled));
  const p = $derived(order.pricing);
  const masked = (phone: string | null) => (phone ? `••${phone.slice(-4)}` : '');
  const typeLabel = $derived(orderTypeLabel(order.orderType));
</script>

<section
  class="flex h-full min-h-0 flex-col bg-card dark:bg-popover"
  aria-label={m.pos_order_short({ number: shortOrderNumber(order.orderNumber) })}
  data-paying-order
>
  <header class="flex flex-col gap-3 border-b border-border/70 px-4 pt-4 pb-3">
    <div class="flex items-baseline justify-between gap-3">
      <h2 class="text-lg font-semibold text-foreground">
        {m.pos_order_short({ number: shortOrderNumber(order.orderNumber) })}
      </h2>
      <span class="text-sm text-muted-foreground">{typeLabel}</span>
    </div>
    {#if showCustomer}
      <div class="flex min-h-12 items-center gap-3" data-paying-customer>
        <Icon name="customer" size={20} class="shrink-0 text-muted-foreground" />
        {#if customer}
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-[0.9375rem] font-medium text-foreground">
              {`${customer.name} ${masked(customer.phone)}`.trim()}
            </span>
            {#if points && points.balance !== null}
              <span
                class="flex items-center gap-1.5 text-sm text-muted-foreground"
                data-paying-points
              >
                <Icon name="loyalty" size={16} class="shrink-0 text-primary" />
                <span class="text-foreground tabular-nums">{formatPoints(points.balance)}</span
                >{#if points.tierName}&nbsp;· {points.tierName}{/if}
              </span>
            {/if}
          </div>
        {:else if customerLoading}
          <span class="text-sm text-muted-foreground">{m.pos_loading()}</span>
        {:else}
          <span class="min-w-0 flex-1 text-sm text-muted-foreground">
            {offline && !paid ? m.pos_paying_attach_offline() : m.pos_paying_no_customer()}
          </span>
          {#if canAttach && !paid}
            <Button
              variant="outline"
              class="h-12 shrink-0 rounded-xl"
              loading={attaching}
              onclick={onAttach}
              data-paying-attach
            >
              <Icon name="customer" size={20} />{m.pos_paying_attach()}
            </Button>
          {/if}
        {/if}
      </div>
    {/if}
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    <ul class="divide-y" aria-label={m.pos_ticket_lines()} data-paying-lines>
      {#each lines as line, i (line.id ?? i)}
        <li class="flex items-start gap-3 px-4 py-3">
          <span class="w-8 shrink-0 text-[0.9375rem] font-semibold text-foreground tabular-nums"
            >{line.quantity}×</span
          >
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="text-[0.9375rem] text-foreground">{line.name}</span>
            {#if line.options.length > 0}
              <span class="text-sm text-muted-foreground">{line.options.join(', ')}</span>
            {/if}
            {#if line.notes}
              <span class="text-sm text-muted-foreground italic">{line.notes}</span>
            {/if}
          </div>
          <span class="shrink-0 text-[0.9375rem] text-foreground tabular-nums"
            >{fmt(line.totalMinor)}</span
          >
        </li>
      {/each}
    </ul>
  </div>

  <footer
    class="flex flex-col gap-3 border-t border-border/70 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]"
  >
    <dl class="flex flex-col gap-1.5 text-sm" data-paying-totals>
      <div class="flex justify-between">
        <dt class="text-muted-foreground">{m.pos_paying_subtotal()}</dt>
        <dd class="tabular-nums">{fmt(p.subtotalMinor)}</dd>
      </div>
      {#if p.discountMinor > 0n}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{m.pos_paying_discount()}</dt>
          <dd class="tabular-nums">−{fmt(p.discountMinor)}</dd>
        </div>
      {/if}
      {#if p.pointsDiscountMinor > 0n}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{m.pos_ticket_points()}</dt>
          <dd class="tabular-nums">−{fmt(p.pointsDiscountMinor)}</dd>
        </div>
      {/if}
      {#if p.serviceChargeMinor > 0n}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{m.pos_ticket_service_charge()}</dt>
          <dd class="tabular-nums">{fmt(p.serviceChargeMinor)}</dd>
        </div>
      {/if}
      {#if p.deliveryFeeMinor > 0n}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{m.pos_paying_delivery_fee()}</dt>
          <dd class="tabular-nums">{fmt(p.deliveryFeeMinor)}</dd>
        </div>
      {/if}
      {#each p.taxLines as t (t.label)}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{t.label}</dt>
          <dd class="tabular-nums">{fmt(t.amountMinor)}</dd>
        </div>
      {/each}
      <div class="flex justify-between pt-1 text-base font-semibold text-foreground">
        <dt>{m.pos_ticket_total()}</dt>
        <dd class="tabular-nums">{fmt(p.totalMinor)}</dd>
      </div>
    </dl>
    {#if !paid}
      <p class="flex h-14 items-center gap-2 text-sm font-medium text-foreground" role="status">
        <Icon name="lock" size={16} class="text-muted-foreground" />{payingLabel}
      </p>
    {/if}
  </footer>
</section>
