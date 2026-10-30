<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    minutesSince,
    reservationStartMs,
    type ReservationView,
    type WaitlistEntryView,
  } from '@ocopus/client-core';
  import { lateMinutes, waitTone } from '@ocopus/domain/browser';
  import { Button, ErrorState, Icon, IconButton, SegmentedControl, Skeleton, cn } from '@ocopus/ui';

  /**
   * The host rail (tables-brief §4.4; T06, T09): today's bookings still to
   * come and the live waitlist beside the plan, so the host seats from one
   * screen. Seat starts seating mode on the plan (the caller highlights the
   * tables that fit). Folds to a strip with the two counts.
   */
  export type RailParty =
    | { readonly kind: 'booking'; readonly booking: ReservationView }
    | { readonly kind: 'waitlist'; readonly entry: WaitlistEntryView };

  interface Props {
    folded: boolean;
    tab: 'bookings' | 'waitlist';
    timeZone: string;
    now: number;
    bookings: readonly ReservationView[] | undefined;
    bookingsLoading: boolean;
    bookingsError: unknown;
    queue: readonly WaitlistEntryView[] | undefined;
    queueLoading: boolean;
    queueError: unknown;
    showWaitlist: boolean;
    canSeat: boolean;
    canWaitlist: boolean;
    seatingId: string | null;
    onFold: (folded: boolean) => void;
    onTab: (tab: 'bookings' | 'waitlist') => void;
    onSeat: (party: RailParty) => void;
    onRetryBookings: () => void;
    onRetryQueue: () => void;
    onNewBooking: () => void;
    onAddParty: () => void;
  }

  let {
    folded,
    tab,
    timeZone,
    now,
    bookings,
    bookingsLoading,
    bookingsError,
    queue,
    queueLoading,
    queueError,
    showWaitlist,
    canSeat,
    canWaitlist,
    seatingId,
    onFold,
    onTab,
    onSeat,
    onRetryBookings,
    onRetryQueue,
    onNewBooking,
    onAddParty,
  }: Props = $props();

  const upcoming = $derived(
    (bookings ?? []).filter((b) => b.status === 'pending' || b.status === 'confirmed'),
  );
  const waiting = $derived(queue ?? []);
</script>

{#if folded}
  <aside
    class="flex w-14 shrink-0 flex-col items-center gap-3 border-r py-3"
    aria-label={m.tables_up_next()}
  >
    <IconButton label={m.tables_up_next_show()} icon="rail-fold" onclick={() => onFold(false)} />
    <Button
      variant="ghost"
      class="h-auto min-w-10 flex-col gap-0.5 px-1 py-2"
      onclick={() => {
        onFold(false);
        onTab('bookings');
      }}
      aria-label={m.tables_bookings_to_come({ count: String(upcoming.length) })}
    >
      <Icon name="reservations" size={20} />
      <span class="text-[0.75rem] font-semibold tabular-nums">{upcoming.length}</span>
    </Button>
    {#if showWaitlist}
      <Button
        variant="ghost"
        class="h-auto min-w-10 flex-col gap-0.5 px-1 py-2"
        onclick={() => {
          onFold(false);
          onTab('waitlist');
        }}
        aria-label={m.tables_waiting_count({ count: String(waiting.length) })}
      >
        <Icon name="waiting" size={20} />
        <span class="text-[0.75rem] font-semibold tabular-nums">{waiting.length}</span>
      </Button>
    {/if}
  </aside>
{:else}
  <aside class="flex w-[19rem] shrink-0 flex-col border-r" aria-label={m.tables_up_next()}>
    <div class="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
      <h2 class="text-[0.9375rem] font-semibold text-foreground">{m.tables_up_next()}</h2>
      <IconButton
        label={m.tables_up_next_fold()}
        icon="rail-fold"
        size="sm"
        class="size-10"
        onclick={() => onFold(true)}
      />
    </div>
    {#if showWaitlist}
      <div class="px-4 pb-3">
        <SegmentedControl
          aria-label={m.tables_up_next_list()}
          block
          value={tab}
          onValueChange={(v) => onTab(v as 'bookings' | 'waitlist')}
          options={[
            {
              value: 'bookings',
              label: m.tables_bookings(),
              count: bookings ? upcoming.length : null,
            },
            { value: 'waitlist', label: m.tables_waitlist(), count: queue ? waiting.length : null },
          ]}
        />
      </div>
    {/if}
    <div class="min-h-0 flex-1 overflow-y-auto border-t">
      {#if tab === 'bookings'}
        {#if bookingsLoading}
          <div class="flex flex-col gap-3 p-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-14 w-full" />{/each}
          </div>
        {:else if bookingsError}
          <ErrorState
            level={3}
            title={m.tables_load_bookings_failed()}
            message={m.tables_check_connection_short()}
            onRetry={onRetryBookings}
            class="items-start p-4 text-left"
          />
        {:else if upcoming.length === 0}
          <p class="px-4 py-5 text-[0.875rem] text-muted-foreground">
            {m.tables_no_more_bookings()}
          </p>
        {:else}
          <ul class="divide-y">
            {#each upcoming as b (b.id)}
              {@const late = lateMinutes(b.status, reservationStartMs(b, timeZone), now)}
              <li
                class={cn('flex items-center gap-3 px-4 py-3', seatingId === b.id && 'bg-accent')}
              >
                <span class="w-12 shrink-0 text-[1rem] font-semibold tabular-nums">{b.time}</span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-[0.9375rem] font-medium">{b.name}</span>
                  <span class="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
                    {m.tables_guests_count({ count: String(b.partySize) })} · {b.tableName ??
                      m.tables_no_table()}
                    {#if late !== null}<span class="font-medium text-warning-ink">
                        · {m.tables_late_min({ minutes: String(late) })}</span
                      >{/if}
                  </span>
                </span>
                {#if canSeat}
                  <Button
                    size="touch"
                    variant={seatingId === b.id ? 'secondary' : 'outline'}
                    class="shrink-0"
                    onclick={() => onSeat({ kind: 'booking', booking: b })}
                  >
                    {m.tables_seat()}
                  </Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if canSeat}
          <div class="border-t px-4 py-3">
            <Button variant="ghost" class="-ml-3 text-primary" onclick={onNewBooking}
              ><Icon name="calendar-add" size={16} /> {m.tables_new_booking()}</Button
            >
          </div>
        {/if}
      {:else}
        {#if queueLoading}
          <div class="flex flex-col gap-3 p-4">
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 w-full" />{/each}
          </div>
        {:else if queueError}
          <ErrorState
            level={3}
            title={m.tables_load_waitlist_failed()}
            message={m.tables_retrying_15()}
            onRetry={onRetryQueue}
            class="items-start p-4 text-left"
          />
        {:else if waiting.length === 0}
          <p class="px-4 py-5 text-[0.875rem] text-muted-foreground">{m.tables_no_one_waiting()}</p>
        {:else}
          <ul class="divide-y">
            {#each waiting as e (e.id)}
              {@const waited = minutesSince(e.joinedAt, now) ?? 0}
              {@const tone = waitTone(waited, e.quotedMin)}
              <li
                class={cn('flex items-center gap-3 px-4 py-3', seatingId === e.id && 'bg-accent')}
              >
                <span
                  class="w-7 shrink-0 text-[0.9375rem] font-semibold text-muted-foreground tabular-nums"
                  >#{e.position}</span
                >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-[0.9375rem] font-medium"
                    >{e.name}
                    <span class="font-normal text-muted-foreground">· {e.partySize}</span></span
                  >
                  <span
                    class={cn(
                      'truncate text-[0.8125rem] tabular-nums',
                      tone === 'critical'
                        ? 'font-medium text-destructive'
                        : tone === 'warning'
                          ? 'font-medium text-warning-ink'
                          : 'text-muted-foreground',
                    )}
                  >
                    {e.status === 'notified'
                      ? `${m.tables_wait_status_notified()} · `
                      : ''}{m.tables_minutes({ minutes: String(waited) })}{#if e.quotedMin !== null}
                      · {m.tables_quoted({ minutes: String(e.quotedMin) })}{/if}
                  </span>
                </span>
                {#if canWaitlist}
                  <Button
                    size="touch"
                    variant={seatingId === e.id ? 'secondary' : 'outline'}
                    class="shrink-0"
                    onclick={() => onSeat({ kind: 'waitlist', entry: e })}
                  >
                    {m.tables_seat()}
                  </Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if canWaitlist}
          <div class="border-t px-4 py-3">
            <Button variant="ghost" class="-ml-3 text-primary" onclick={onAddParty}
              ><Icon name="user-add" size={16} /> {m.tables_add_to_waitlist()}</Button
            >
          </div>
        {/if}
      {/if}
    </div>
  </aside>
{/if}
