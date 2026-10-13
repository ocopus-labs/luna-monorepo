<script lang="ts">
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
  <aside class="flex w-14 shrink-0 flex-col items-center gap-3 border-r py-3" aria-label="Up next">
    <IconButton label="Show up next" icon="rail-fold" onclick={() => onFold(false)} />
    <Button
      variant="ghost"
      class="h-auto flex-col gap-0.5 px-1 py-2"
      onclick={() => {
        onFold(false);
        onTab('bookings');
      }}
      aria-label="{upcoming.length} bookings to come"
    >
      <Icon name="reservations" size={20} />
      <span class="text-[0.75rem] font-semibold tabular-nums">{upcoming.length}</span>
    </Button>
    {#if showWaitlist}
      <Button
        variant="ghost"
        class="h-auto flex-col gap-0.5 px-1 py-2"
        onclick={() => {
          onFold(false);
          onTab('waitlist');
        }}
        aria-label="{waiting.length} waiting"
      >
        <Icon name="waiting" size={20} />
        <span class="text-[0.75rem] font-semibold tabular-nums">{waiting.length}</span>
      </Button>
    {/if}
  </aside>
{:else}
  <aside class="flex w-[19rem] shrink-0 flex-col border-r" aria-label="Up next">
    <div class="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
      <h2 class="text-[0.9375rem] font-semibold text-foreground">Up next</h2>
      <IconButton label="Fold up next" icon="rail-fold" size="sm" onclick={() => onFold(true)} />
    </div>
    {#if showWaitlist}
      <div class="px-4 pb-3">
        <SegmentedControl
          aria-label="Up next list"
          block
          value={tab}
          onValueChange={(v) => onTab(v as 'bookings' | 'waitlist')}
          options={[
            { value: 'bookings', label: 'Bookings', count: bookings ? upcoming.length : null },
            { value: 'waitlist', label: 'Waitlist', count: queue ? waiting.length : null },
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
            title="Couldn't load bookings"
            message="Check the connection."
            onRetry={onRetryBookings}
            class="items-start p-4 text-left"
          />
        {:else if upcoming.length === 0}
          <p class="px-4 py-5 text-[0.875rem] text-muted-foreground">No more bookings today.</p>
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
                    {b.partySize} guests · {b.tableName ?? 'No table'}
                    {#if late !== null}<span class="font-medium text-warning-soft-foreground">
                        · Late {late} min</span
                      >{/if}
                  </span>
                </span>
                {#if canSeat}
                  <Button
                    size="sm"
                    variant={seatingId === b.id ? 'secondary' : 'outline'}
                    class="h-10"
                    onclick={() => onSeat({ kind: 'booking', booking: b })}
                  >
                    Seat
                  </Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if canSeat}
          <div class="border-t px-4 py-3">
            <Button variant="ghost" class="-ml-3 text-primary" onclick={onNewBooking}
              ><Icon name="calendar-add" size={16} /> New booking</Button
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
            title="Couldn't load the waitlist"
            message="Retrying every 15 s."
            onRetry={onRetryQueue}
            class="items-start p-4 text-left"
          />
        {:else if waiting.length === 0}
          <p class="px-4 py-5 text-[0.875rem] text-muted-foreground">No one waiting.</p>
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
                          ? 'font-medium text-warning-soft-foreground'
                          : 'text-muted-foreground',
                    )}
                  >
                    {e.status === 'notified' ? 'Notified · ' : ''}{waited} min{#if e.quotedMin !== null}
                      · quoted ~{e.quotedMin}{/if}
                  </span>
                </span>
                {#if canWaitlist}
                  <Button
                    size="sm"
                    variant={seatingId === e.id ? 'secondary' : 'outline'}
                    class="h-10"
                    onclick={() => onSeat({ kind: 'waitlist', entry: e })}
                  >
                    Seat
                  </Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if canWaitlist}
          <div class="border-t px-4 py-3">
            <Button variant="ghost" class="-ml-3 text-primary" onclick={onAddParty}
              ><Icon name="user-add" size={16} /> Add to waitlist</Button
            >
          </div>
        {/if}
      {/if}
    </div>
  </aside>
{/if}
