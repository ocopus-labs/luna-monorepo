<script lang="ts">
  import {
    callNumber,
    canFailDelivery,
    canReassignDelivery,
    formatDriverPhone,
    formatTime,
    nextDeliveryAction,
    type DeliveryBoardItem,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Icon, StatusBadge, StatusTimeline } from '@ocopus/ui';
  import RiderLinkShare from './RiderLinkShare.svelte';
  import type { DeliveryWorkspace } from './workspace';
  import { etaWindow, mapsLink, money, statusLabel, statusTone, vehicleWord } from './workspace';

  /**
   * The delivery details (delivery-brief §3.1): order number and status in
   * words, the guest (call, address, "Open in maps" to the exact pin), what
   * to collect at the door, the fee (MANAGER+), zone/band and the arrival
   * window, the driver with Reassign (MANAGER+), a timeline, the rider link,
   * and the actions: the next step and Mark failed. Rows and dividers, no
   * cards: it lives in a sheet or the docked panel.
   */
  interface Props {
    item: DeliveryBoardItem;
    w: DeliveryWorkspace;
    busy?: boolean;
    frozen?: boolean;
    onAssign: (item: DeliveryBoardItem) => void;
    onReassign: (item: DeliveryBoardItem) => void;
    onAdvance: (item: DeliveryBoardItem, to: 'picked_up' | 'in_transit' | 'delivered') => void;
    onFail: (item: DeliveryBoardItem) => void;
    /** QA-5: a failed delivery: send it again with a driver. */
    onRetry: (item: DeliveryBoardItem) => void;
    /** QA-5: a failed delivery: the customer collects it. */
    onPickup: (item: DeliveryBoardItem) => void;
    onChanged: () => void;
  }

  let {
    item,
    w,
    busy = false,
    frozen = false,
    onAssign,
    onReassign,
    onAdvance,
    onFail,
    onRetry,
    onPickup,
    onChanged,
  }: Props = $props();

  const a = $derived(w.page.access);
  const tz = $derived(w.page.timezone);
  const cur = $derived(w.page.currency);
  const call = $derived(callNumber(item.order));
  const ended = $derived(item.stage === 'done');
  const needsAction = $derived(item.stage === 'needs_action');
  const block = $derived(item.dispatchBlock);
  const next = $derived(ended || needsAction ? null : nextDeliveryAction(item.status));
  // Cash to collect only on an order paid at the door (never an online one).
  const collect = $derived(
    !ended && !needsAction && block === null && Number(item.order.balanceDue) > 0 ? item.order.balanceDue : null,
  );
  const eta = $derived(etaWindow(item.etaFrom, item.etaTo, tz));
  const t = (iso: string | null) => (iso ? formatTime(iso, { timeZone: tz }) : null);
  const timeline = $derived(
    [
      { label: m.dlv_timeline_created(), at: t(item.createdAt) },
      { label: m.dlv_timeline_assigned(), at: t(item.assignedAt) },
      { label: m.dlv_timeline_picked_up(), at: t(item.pickedUpAt) },
      item.status === 'failed'
        ? { label: m.dlv_timeline_failed(), at: t(item.endedAt) }
        : item.status === 'cancelled'
          ? { label: m.dlv_timeline_cancelled(), at: t(item.endedAt) }
          : { label: m.dlv_timeline_delivered(), at: t(item.deliveredAt) },
    ],
  );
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
  const showNext = $derived(
    next === 'assign' ? a.assign && block !== 'not_accepted' : next !== null && a.advance && block === null,
  );
</script>

<div class="flex flex-col gap-5" data-testid="delivery-panel">
  <header class="flex flex-col gap-1.5 pr-10">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-[1.375rem] leading-7 font-semibold tracking-[-0.02em] text-foreground tabular-nums">
        <span class="text-muted-foreground">#</span>{call}
      </h2>
      {#if item.resolution === 'pickup'}
        <StatusBadge tone="neutral" label={m.dlv_resolved_pickup()} />
      {:else}
        <StatusBadge tone={statusTone(item.status)} label={statusLabel(item.status)} />
      {/if}
    </div>
    <a
      href="{w.page.tenant}/orders/{item.orderId}"
      class="w-fit text-[0.8125rem] text-primary underline-offset-4 hover:underline"
      >{m.dlv_open_order({ number: item.order.orderNumber })}</a
    >
  </header>

  {#if item.status === 'failed' && item.failedReason}
    <Alert tone="destructive" role="none">{m.dlv_failed_reason({ reason: item.failedReason })}</Alert>
  {/if}

  {#if needsAction}
    <section class="flex flex-col gap-3" aria-labelledby="decide-{item.id}" data-testid="delivery-needs-action">
      <div class="flex flex-col gap-1">
        <h3 id="decide-{item.id}" class="text-[0.9375rem] font-semibold text-foreground">{m.dlv_needs_action_title()}</h3>
        <p class="text-[0.875rem] text-muted-foreground">{m.dlv_needs_action_body()}</p>
      </div>
      {#if a.reassign}
        <div class="flex flex-col gap-2">
          <Button block disabled={frozen || busy} onclick={() => onRetry(item)} data-testid="delivery-send-again"
            >{m.dlv_action_send_again()}</Button
          >
          <Button variant="outline" block disabled={frozen || busy} onclick={() => onPickup(item)} data-testid="delivery-pickup"
            >{m.dlv_action_pickup()}</Button
          >
          <Button
            variant="destructive-ghost"
            block
            disabled={frozen || busy}
            href="{w.page.tenant}/orders/{item.orderId}?cancel=1"
            data-testid="delivery-cancel-order">{m.dlv_action_cancel_order()}</Button
          >
        </div>
      {/if}
    </section>
  {:else if !ended && block === 'not_accepted'}
    <Alert tone="warning" role="none">{m.dlv_not_accepted_body()}</Alert>
  {:else if !ended && block === 'awaiting_online_payment'}
    <Alert tone="warning" role="none" title={m.dlv_awaiting_online_payment()}>{m.dlv_awaiting_online_payment_body()}</Alert>
  {/if}

  <dl class="flex flex-col divide-y border-y text-[0.9375rem]">
    <div class="flex flex-col gap-1 py-3">
      <dt class="text-[0.8125rem] text-muted-foreground">{m.dlv_panel_customer()}</dt>
      <dd class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-medium text-foreground">{item.customerName ?? m.dlv_guest()}</span>
        {#if item.customerPhone}
          <Button variant="outline" size="sm" href="tel:{item.customerPhone}">
            <Icon name="phone" size={16} />
            {formatDriverPhone(item.customerPhone)}
          </Button>
        {:else if item.customerPhoneMasked}
          <!-- QA-6: STAFF see the last four only (the rider link has the number). -->
          <span class="text-sm text-muted-foreground tabular-nums" data-testid="delivery-phone-masked">
            <span aria-hidden="true">{item.customerPhoneMasked}</span>
            <span class="sr-only">{m.dlv_phone_ending({ last4: item.customerPhoneMasked.slice(-4) })}</span>
          </span>
        {/if}
      </dd>
    </div>
    <div class="flex flex-col gap-1 py-3">
      <dt class="text-[0.8125rem] text-muted-foreground">{m.dlv_panel_address()}</dt>
      <dd class="flex flex-col gap-2">
        <span class="text-foreground">{item.customerAddress || '—'}</span>
        {#if item.notes}<span class="text-[0.8125rem] text-muted-foreground">“{item.notes}”</span>{/if}
        {#if item.location}
          <Button
            variant="outline"
            size="sm"
            class="w-fit"
            href={mapsLink(item.location)}
            target="_blank"
            rel="noopener"
          >
            <Icon name="map-point" size={16} />
            {m.dlv_open_in_maps()} <span class="sr-only">{m.settings_new_tab()}</span>
          </Button>
        {:else if item.pinHidden}
          <span class="text-[0.8125rem] text-muted-foreground">{m.dlv_pin_in_rider_link()}</span>
        {:else}
          <span class="text-[0.8125rem] text-muted-foreground">{m.dlv_no_pin()}</span>
        {/if}
      </dd>
    </div>
    {#if collect}
      <div class="flex items-baseline justify-between gap-3 py-3">
        <dt class="text-muted-foreground">{m.dlv_panel_collect()}</dt>
        <dd class="font-semibold text-foreground tabular-nums">{money(collect, cur)}</dd>
      </div>
    {/if}
    {#if a.money}
      <div class="flex items-baseline justify-between gap-3 py-3">
        <dt class="text-muted-foreground">{m.dlv_panel_fee()}</dt>
        <dd class="text-right text-foreground tabular-nums">
          {Number(item.deliveryFee) === 0 ? m.dlv_fee_free() : money(item.deliveryFee, cur)}
          {#if Number(item.feeTax) > 0}
            <span class="block text-[0.75rem] text-muted-foreground"
              >{m.dlv_fee_gst({ amount: money(item.feeTax, cur) })}</span
            >
          {/if}
        </dd>
      </div>
    {/if}
    {#if item.zone || item.band || eta}
      <div class="flex items-baseline justify-between gap-3 py-3">
        <dt class="text-muted-foreground">
          {item.zone
            ? m.dlv_panel_zone({ name: item.zone.name })
            : item.band
              ? m.dlv_panel_band({ km: String(item.band.maxKm) })
              : m.dlv_panel_arrival()}
        </dt>
        <dd class="text-foreground tabular-nums">{eta ?? '—'}</dd>
      </div>
    {/if}
    <div class="flex flex-col gap-1 py-3">
      <dt class="text-[0.8125rem] text-muted-foreground">{m.dlv_panel_driver()}</dt>
      <dd class="flex flex-wrap items-center justify-between gap-2">
        {#if item.driver}
          <span class="flex flex-col">
            <span class="font-medium text-foreground">{item.driver.name}</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >{[vehicleWord(item.driver.vehicleType), formatDriverPhone(item.driver.phone)]
                .filter(Boolean)
                .join(' · ')}</span
            >
          </span>
          {#if a.reassign && canReassignDelivery(item.status)}
            <Button variant="outline" size="sm" disabled={frozen} onclick={() => onReassign(item)}
              >{m.dlv_action_reassign()}</Button
            >
          {/if}
        {:else}
          <span class="font-medium text-warning-soft-foreground">{m.dlv_unassigned()}</span>
        {/if}
      </dd>
    </div>
  </dl>

  <section aria-labelledby="timeline-{item.id}" class="flex flex-col gap-2">
    <h3 id="timeline-{item.id}" class="text-[0.9375rem] font-semibold text-foreground">
      {m.dlv_timeline()}
    </h3>
    <StatusTimeline
      label={m.dlv_timeline()}
      steps={timeline.map((s, i) => ({
        id: String(i),
        label: s.label,
        detail: s.at ?? m.dlv_timeline_not_yet(),
        tone: !s.at
          ? 'waiting'
          : i === 3 && item.status === 'failed'
            ? 'destructive'
            : i === 3 && item.status === 'delivered'
              ? 'success'
              : 'done',
      }))}
    />
  </section>

  {#if !ended && !needsAction && block === null && item.driver && a.riderLink}
    <div class="border-t pt-4">
      <RiderLinkShare {item} {w} disabled={frozen} onIssued={onChanged} />
    </div>
  {/if}

  {#if !ended && !needsAction && (showNext || (a.advance && canFailDelivery(item.status)))}
    <div class="flex flex-col gap-2 border-t pt-4">
      {#if showNext}
        <Button
          size="touch"
          block
          loading={busy}
          disabled={frozen || busy}
          onclick={() => (next === 'assign' ? onAssign(item) : next && onAdvance(item, next))}
          >{nextLabel}</Button
        >
      {/if}
      {#if a.advance && canFailDelivery(item.status)}
        <Button variant="destructive-ghost" block disabled={frozen || busy} onclick={() => onFail(item)}
          >{m.dlv_action_fail()}</Button
        >
      {/if}
    </div>
  {/if}
</div>
