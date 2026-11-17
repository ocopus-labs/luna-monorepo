<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    fetchOrder,
    formatSeated,
    minutesOfDay,
    ordersKeys,
    shortOrderNumber,
    type TableView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { RESERVATION_STATUS_META, isTableOut, statusTone } from '@ocopus/domain/browser';
  import { reservationStatusLabel, tableStatusLabel } from '$lib/i18n/labels';
  import {
    Button,
    DropdownMenu,
    ErrorState,
    Icon,
    IconButton,
    ItemStatusGlyph,
    Skeleton,
    StatusBadge,
    cn,
  } from '@ocopus/ui';
  import { itemStatus, paymentStatus } from '$lib/orders/format';
  import { money } from '$lib/pos/money';
  import type { TablesWorkspace } from './workspace';
  import { nowTime, tileFacts } from './format';
  import TableCalls from '$lib/service-calls/TableCalls.svelte';
  import { approvals } from '$lib/orders/approvals.svelte';

  /**
   * The table details panel (TBL-FR-44, -07, -08, -45; brief §4.3; R04):
   * the open order with each line's kitchen state and the server's totals
   * for a seated table, today's bookings at the table, and one primary
   * action per status. Renders inside the docked panel at ≥ 1280 and inside
   * a sheet below; the caller owns the frame.
   */
  interface Props {
    w: TablesWorkspace;
    table: TableView;
    now: number;
    busy: string | null;
    onClose: () => void;
    onStartOrder: (t: TableView) => void;
    onWalkIn: (t: TableView) => void;
    onSeatBooking: (t: TableView, reservationId: string) => void;
    onEnd: (t: TableView, due: bigint | null, orderLabel: string | null) => void;
    onSetAvailable: (t: TableView) => void;
    onStatus: (t: TableView) => void;
    onQr: (t: TableView) => void;
    onEdit: ((t: TableView) => void) | null;
    onMove: (orderId: string) => void;
    onPay: (orderId: string) => void;
    onAddItems: (orderId: string) => void;
    onOpenOrder: (orderId: string) => void;
  }

  let {
    w,
    table,
    now,
    busy,
    onClose,
    onStartOrder,
    onWalkIn,
    onSeatBooking,
    onEnd,
    onSetAvailable,
    onStatus,
    onQr,
    onEdit,
    onMove,
    onPay,
    onAddItems,
    onOpenOrder,
  }: Props = $props();

  const a = $derived(w.page.access);
  const facts = $derived(tileFacts(table, now, w.page.timezone));
  const orderId = $derived(table.session?.orderId ?? null);
  const order = createQuery(() => ({
    queryKey: ordersKeys.order(w.page.businessId, orderId ?? 'none'),
    queryFn: () => fetchOrder(w.client, w.page.businessId, orderId!),
    enabled: !!orderId,
    refetchOnWindowFocus: true,
  }));
  const o = $derived(orderId ? order.data : undefined);
  const missing = $derived(order.error instanceof ApiError && order.error.status === 404);
  const lines = $derived(o ? o.lines : []);
  const pay = $derived(o ? paymentStatus(o.paymentStatus) : null);
  const due = $derived(o ? o.balanceDueMinor : null);
  const todayBookings = $derived(table.bookings.slice(0, 3));
  const holding = $derived(
    table.bookings.filter((b) => b.status === 'pending' || b.status === 'confirmed'),
  );
  const turnWarn = $derived.by(() => {
    if (table.status !== 'available' || !facts.next) return null;
    const gap = minutesOfDay(facts.next.time) - minutesOfDay(nowTime(w.page.timezone, now));
    return gap >= 0 && gap < table.turnMin
      ? m.tables_details_turn_warn({ time: facts.next.time })
      : null;
  });
  const masked = (name: string | null) =>
    !name ? null : a.maskNames ? name.replace(/(\S)\S*/g, '$1•••') : name;

  /** CQ-23 (PD-14): the party paid; staff clear the table. */
  const paid = $derived(table.status === 'occupied' && table.session?.paid === true);
  const headline = $derived(
    paid
      ? m.tables_paid()
      : table.status === 'occupied'
      ? facts.minutes !== null
        ? m.tables_details_seated_for({ time: formatSeated(facts.minutes) })
        : m.tables_status_occupied()
      : tableStatusLabel(table.status),
  );
  const writes = $derived(!a.graceReadOnly);
</script>

<div class="flex h-full min-h-0 flex-col">
  <header class="flex items-start justify-between gap-3 border-b px-5 pt-5 pb-4">
    <div class="flex min-w-0 flex-col gap-0.5">
      <h2 class="flex items-baseline gap-2 text-[1.25rem] leading-7 font-semibold text-foreground">
        {table.name}
        <span class="truncate text-[0.8125rem] font-normal text-muted-foreground"
          >{table.section}</span
        >
      </h2>
      <p
        class={cn(
          'text-[0.8125rem] leading-5 tabular-nums',
          facts.over ? 'font-medium text-warning-ink' : 'text-muted-foreground',
        )}
      >
        {m.tables_desc_seats({ capacity: String(table.capacity) })} · {headline}{#if table.session?.guests}
          · {m.tables_guests_count({ count: String(table.session.guests) })}{/if}{#if facts.over}
          · {m.tables_details_past_turn({ minutes: String(table.turnMin) })}{/if}
      </p>
    </div>
    <div class="flex shrink-0 items-center gap-1">
      {#if (a.setStatus && writes) || a.qrView || onEdit || (orderId && a.transfer)}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <IconButton
                {...props}
                label={m.tables_details_more_for({ table: table.name })}
                icon="more"
              />
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            {#if orderId && a.transfer && writes}
              <DropdownMenu.Item onSelect={() => onMove(orderId)}>
                <Icon name="transfer" size={16} />
                {m.tables_details_move()}
              </DropdownMenu.Item>
            {/if}
            {#if a.setStatus && writes}
              <DropdownMenu.Item onSelect={() => onStatus(table)}
                ><Icon name="tune" size={16} /> {m.tables_details_set_status()}</DropdownMenu.Item
              >
            {/if}
            {#if a.qrView}
              <DropdownMenu.Item onSelect={() => onQr(table)}
                ><Icon name="qr" size={16} /> {m.tables_details_qr_code()}</DropdownMenu.Item
              >
            {/if}
            {#if onEdit}
              <DropdownMenu.Item onSelect={() => onEdit?.(table)}
                ><Icon name="edit" size={16} /> {m.tables_details_edit_table()}</DropdownMenu.Item
              >
            {/if}
            {#if orderId}
              <DropdownMenu.Item onSelect={() => onOpenOrder(orderId)}
                ><Icon name="open-orders" size={16} />
                {m.tables_details_open_order()}</DropdownMenu.Item
              >
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
      <IconButton label={m.common_close()} icon="close" onclick={onClose} />
    </div>
  </header>

  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <TableCalls tableId={table.id} tableName={table.name} timezone={w.page.timezone} />
    {#if table.awaitingApproval > 0}
      <!-- CQ-12: the table reads free until someone accepts the guest's order. -->
      <section
        class="flex items-start gap-3 border-b bg-warning-soft px-5 py-4 text-warning-soft-foreground"
        data-waiting-order
      >
        <Icon name="qr" size={20} class="mt-0.5 shrink-0" />
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <p class="text-[0.9375rem] font-medium">
            {m.tables_waiting_label({ count: table.awaitingApproval })}
          </p>
          <p class="text-[0.8125rem]">{m.tables_details_waiting()}</p>
          {#if approvals.count !== null}
            <Button
              href={`${w.page.tenant}/orders/pending-approval`}
              variant="outline"
              size="sm"
              class="mt-1 self-start">{m.tables_details_waiting_review()}</Button
            >
          {/if}
        </div>
      </section>
    {/if}
    {#if orderId}
      <section
        class="flex flex-col gap-3 border-b px-5 py-4"
        aria-label={m.tables_details_open_order()}
      >
        {#if order.isPending}
          <div class="flex flex-col gap-3" aria-busy="true">
            <Skeleton class="h-5 w-40" />
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-10 w-full" />{/each}
            <Skeleton class="h-16 w-full" />
          </div>
        {:else if missing}
          <p class="text-sm text-muted-foreground">{m.tables_details_order_moved()}</p>
        {:else if order.isError}
          <ErrorState
            level={3}
            title={m.tables_details_order_load_failed()}
            message={m.tables_details_actions_work()}
            onRetry={() => order.refetch()}
            class="items-start text-left"
          />
        {:else if o}
          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              class="-ml-2 px-2 text-[1rem] font-semibold"
              onclick={() => onOpenOrder(o.id)}
            >
              {m.tables_details_order_n({ number: shortOrderNumber(o.orderNumber) })}
            </Button>
            {#if pay}<StatusBadge tone={pay.tone} label={pay.label} />{/if}
          </div>
          {#if masked(o.customerName)}
            <p class="text-[0.8125rem] text-muted-foreground">{masked(o.customerName)}</p>
          {/if}
          <ul class="flex flex-col divide-y">
            {#each lines as line (line.id)}
              {@const st = itemStatus(line.status)}
              <li
                class={cn(
                  'flex min-h-12 items-start gap-3 py-2.5',
                  line.status === 'cancelled' && 'text-muted-foreground line-through',
                )}
              >
                <span class="w-6 shrink-0 text-[0.9375rem] font-semibold tabular-nums"
                  >{line.quantity}</span
                >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-[0.9375rem] leading-5">{line.name}</span>
                  {#if line.options.length}<span
                      class="truncate text-[0.8125rem] text-muted-foreground"
                      >{line.options.join(' · ')}</span
                    >{/if}
                </span>
                <span
                  class="flex shrink-0 items-center gap-1.5 text-[0.8125rem] text-muted-foreground"
                >
                  <ItemStatusGlyph status={line.status} class="size-4" />{st.label}
                </span>
              </li>
            {/each}
          </ul>
          {#if a.startOrder && writes && ['active', 'preparing', 'ready', 'serving'].includes(o.status)}
            <Button variant="outline" class="self-start" onclick={() => onAddItems(o.id)}>
              <Icon name="plus" size={16} />
              {m.tables_details_add_items()}
            </Button>
          {/if}
          <dl class="mt-1 flex flex-col gap-1.5 rounded-2xl bg-muted/50 px-4 py-3 text-[0.875rem]">
            <div class="flex justify-between">
              <dt class="text-muted-foreground">{m.tables_bill_subtotal()}</dt>
              <dd class="tabular-nums">{money(o.pricing.subtotalMinor, o.currency)}</dd>
            </div>
            {#if o.pricing.discountMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{m.tables_bill_discount()}</dt>
                <dd class="tabular-nums">−{money(o.pricing.discountMinor, o.currency)}</dd>
              </div>
            {/if}
            {#if o.pricing.serviceChargeMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{m.tables_bill_service_charge()}</dt>
                <dd class="tabular-nums">{money(o.pricing.serviceChargeMinor, o.currency)}</dd>
              </div>
            {/if}
            {#each o.pricing.taxLines as tax (tax.label)}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{tax.label}</dt>
                <dd class="tabular-nums">{money(tax.amountMinor, o.currency)}</dd>
              </div>
            {/each}
            <div class="mt-1 flex justify-between border-t border-dashed pt-2 font-semibold">
              <dt>{m.tables_bill_total()}</dt>
              <dd class="tabular-nums">{money(o.pricing.totalMinor, o.currency)}</dd>
            </div>
            {#if o.balanceDueMinor > 0n && o.balanceDueMinor !== o.pricing.totalMinor}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{m.tables_bill_due()}</dt>
                <dd class="font-medium tabular-nums">{money(o.balanceDueMinor, o.currency)}</dd>
              </div>
            {/if}
          </dl>
        {/if}
      </section>
    {:else if table.status === 'occupied'}
      <section class="flex flex-col gap-1 border-b px-5 py-4">
        <p class="text-[0.9375rem] font-medium text-foreground">{m.tables_details_no_order()}</p>
        <p class="text-[0.8125rem] text-muted-foreground">
          {table.session?.source === 'waitlist'
            ? m.tables_details_from_waitlist()
            : table.session?.source === 'reservation'
              ? m.tables_details_from_booking()
              : m.tables_details_from_walk_in()}
        </p>
      </section>
    {:else if table.status === 'reserved' && holding.length === 0}
      <section class="flex flex-col gap-1 border-b px-5 py-4">
        <p class="text-[0.9375rem] font-medium text-foreground">{m.tables_u4_details_held()}</p>
        <p class="text-[0.8125rem] text-muted-foreground">{m.tables_u4_details_held_hint()}</p>
      </section>
    {:else if isTableOut(table.status)}
      <section class="flex flex-col gap-1 border-b px-5 py-4">
        <p class="text-[0.9375rem] font-medium text-foreground">{headline}</p>
        {#if table.lastMaintenance}
          <p class="text-[0.8125rem] text-muted-foreground">
            {table.lastMaintenance.action}{#if table.lastMaintenance.notes}: {table.lastMaintenance
                .notes}{/if}
          </p>
        {:else}
          <p class="text-[0.8125rem] text-muted-foreground">
            {m.tables_details_out_hint()}
          </p>
        {/if}
      </section>
    {/if}

    {#if turnWarn}
      <p
        class="flex items-start gap-2 border-b px-5 py-3 text-[0.8125rem] font-medium text-warning-ink"
      >
        <Icon name="warning" size={16} class="mt-0.5 shrink-0" />{turnWarn}
      </p>
    {/if}

    <section
      class="flex flex-col gap-2 px-5 py-4"
      aria-label={m.tables_details_today_at({ table: table.name })}
    >
      <h3 class="text-[0.8125rem] font-medium text-muted-foreground">
        {m.tables_details_today_at({ table: table.name })}
      </h3>
      {#if todayBookings.length === 0}
        <p class="text-[0.875rem] text-muted-foreground">{m.tables_details_no_bookings()}</p>
      {:else}
        <ul class="flex flex-col divide-y">
          {#each todayBookings as b (b.id)}
            <li class="flex min-h-12 items-center gap-3 py-2">
              <span class="w-12 shrink-0 text-[0.9375rem] font-semibold tabular-nums">{b.time}</span
              >
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-[0.9375rem]">{masked(b.name)}</span>
                <span class="text-[0.8125rem] text-muted-foreground"
                  >{m.tables_guests_count({ count: String(b.partySize) })}{#if b.notes}
                    · {b.notes}{/if}</span
                >
              </span>
              <StatusBadge
                tone={statusTone(RESERVATION_STATUS_META, b.status)}
                label={reservationStatusLabel(b.status)}
              />
              {#if table.status === 'reserved' && (b.status === 'pending' || b.status === 'confirmed') && holding.length > 1 && a.reservations.write && writes}
                <Button
                  size="touch"
                  variant="outline"
                  disabled={busy !== null}
                  onclick={() => onSeatBooking(table, b.id)}>{m.tables_seat()}</Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>

  {#if !a.maskNames}
    <footer class="flex gap-2 border-t px-5 py-4">
      {#if table.status === 'available' && a.startOrder}
        <Button
          variant="outline"
          size="touch"
          class="flex-1"
          disabled={!writes || busy !== null}
          onclick={() => onWalkIn(table)}
        >
          <Icon name="walk-in" size={16} />
          {m.tables_details_seat_walk_in()}
        </Button>
        <Button size="touch" class="flex-1" disabled={!writes} onclick={() => onStartOrder(table)}
          >{m.tables_details_start_order()}</Button
        >
      {:else if table.status === 'occupied' && orderId}
        {#if due !== null && due > 0n && a.takePayment}
          <Button variant="outline" size="touch" class="flex-1" onclick={() => onOpenOrder(orderId)}
            >{m.tables_details_open_order()}</Button
          >
          <Button
            size="touch"
            class="flex-1 tabular-nums"
            disabled={!writes}
            onclick={() => onPay(orderId)}
          >
            <span class="sr-only">{m.tables_details_take_payment()}</span><span aria-hidden="true"
              >{m.tables_details_pay()}</span
            >
            {money(due, w.page.currency)}
          </Button>
        {:else}
          <Button variant="outline" size="touch" class="flex-1" onclick={() => onOpenOrder(orderId)}
            >{m.tables_details_open_order()}</Button
          >
          {#if a.endSession}
            <Button
              size="touch"
              class="flex-1"
              disabled={!writes || busy !== null}
              aria-busy={busy === table.id}
              onclick={() => onEnd(table, due, o ? shortOrderNumber(o.orderNumber) : null)}
            >
              {paid ? m.tables_clear_table() : m.tables_details_free_table()}
            </Button>
          {/if}
        {/if}
      {:else if table.status === 'occupied'}
        {#if a.endSession}
          <Button
            variant="outline"
            size="touch"
            class="flex-1"
            disabled={!writes || busy !== null}
            onclick={() => onEnd(table, null, null)}>{m.tables_details_free_table()}</Button
          >
        {/if}
        {#if a.startOrder}
          <Button size="touch" class="flex-1" disabled={!writes} onclick={() => onStartOrder(table)}
            >{m.tables_details_start_order()}</Button
          >
        {/if}
      {:else if table.status === 'reserved' && a.reservations.write}
        {#if holding.length <= 1 && holding[0]}
          {@const first = holding[0]}
          <Button
            size="touch"
            class="flex-1"
            disabled={!writes || busy !== null}
            aria-busy={busy === table.id}
            onclick={() => onSeatBooking(table, first.id)}
          >
            {m.tables_details_seat_party({
              name: first.name.split(' ')[0] ?? '',
              count: String(first.partySize),
            })}
          </Button>
        {:else if holding.length === 0 && a.setStatus}
          <Button
            size="touch"
            class="flex-1"
            disabled={!writes}
            onclick={() => onSetAvailable(table)}>{m.tables_details_set_free()}</Button
          >
        {/if}
      {:else if isTableOut(table.status) && a.setStatus}
        <Button
          size="touch"
          class="flex-1"
          disabled={!writes || busy !== null}
          onclick={() => onSetAvailable(table)}>{m.tables_details_set_available()}</Button
        >
      {/if}
    </footer>
  {/if}
</div>
