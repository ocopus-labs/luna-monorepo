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
  import { Button, Icon, StatusBadge } from '@ocopus/ui';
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
    onChanged: () => void;
  }

  let { item, w, busy = false, frozen = false, onAssign, onReassign, onAdvance, onFail, onChanged }: Props =
    $props();

  const a = $derived(w.page.access);
  const tz = $derived(w.page.timezone);
  const cur = $derived(w.page.currency);
  const call = $derived(callNumber(item.order));
  const ended = $derived(item.stage === 'done');
  const next = $derived(ended ? null : nextDeliveryAction(item.status));
  const collect = $derived(Number(item.order.balanceDue) > 0 ? item.order.balanceDue : null);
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
  const showNext = $derived(next === 'assign' ? a.assign : next !== null && a.advance);
</script>

<div class="flex flex-col gap-5" data-testid="delivery-panel">
  <header class="flex flex-col gap-1.5 pr-10">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-[1.375rem] leading-7 font-semibold tracking-[-0.02em] text-foreground tabular-nums">
        <span class="text-muted-foreground">#</span>{call}
      </h2>
      <StatusBadge tone={statusTone(item.status)} label={statusLabel(item.status)} />
    </div>
    <a
      href="{w.page.tenant}/orders/{item.orderId}"
      class="w-fit text-[0.8125rem] text-primary underline-offset-4 hover:underline"
      >{m.dlv_open_order({ number: item.order.orderNumber })}</a
    >
  </header>

  {#if item.status === 'failed' && item.failedReason}
    <p class="rounded-xl bg-destructive-soft px-3.5 py-2.5 text-[0.875rem] text-destructive-soft-foreground">
      {m.dlv_failed_reason({ reason: item.failedReason })}
    </p>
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
    <ol class="flex flex-col gap-2">
      {#each timeline as step (step.label)}
        <li class="flex items-center gap-3 text-[0.875rem]">
          <span
            class={step.at
              ? 'size-2.5 shrink-0 rounded-full bg-primary-ink'
              : 'size-2.5 shrink-0 rounded-full border border-border'}
            aria-hidden="true"
          ></span>
          <span class={step.at ? 'text-foreground' : 'text-muted-foreground'}>{step.label}</span>
          <span class="ml-auto text-muted-foreground tabular-nums">{step.at ?? m.dlv_timeline_not_yet()}</span>
        </li>
      {/each}
    </ol>
  </section>

  {#if !ended && item.driver && a.riderLink}
    <div class="border-t pt-4">
      <RiderLinkShare {item} {w} disabled={frozen} onIssued={onChanged} />
    </div>
  {/if}

  {#if !ended && (showNext || (a.advance && canFailDelivery(item.status)))}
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
