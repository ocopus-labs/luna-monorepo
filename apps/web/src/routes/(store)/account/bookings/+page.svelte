<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon, Skeleton, cn } from '@ocopus/ui';
  import {
    dateKey,
    fetchMyBookings,
    splitMyBookings,
    type MyBookingRow,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import { bookingDay, guestBookingStatus, slotClock } from '$lib/bookings/words';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import { storeClient } from '$lib/store/customer.svelte';

  /**
   * Your table bookings (consumer-pages-plan v2 §5.1, CX12): every online
   * booking you made while signed in, at every Luna business. Upcoming
   * first (soonest on top), then past (newest on top), each opening its
   * tracker. Statuses are words, never a colour alone. A booking whose link
   * was cleared by retention (60 days after the date) stays listed, without
   * a link.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  type Load = { state: 'loading' } | { state: 'ready'; value: MyBookingRow[] } | { state: 'error' };
  let list = $state<Load>({ state: 'loading' });

  async function load() {
    list = { state: 'loading' };
    try {
      list = { state: 'ready', value: await fetchMyBookings(storeClient()) };
    } catch {
      list = { state: 'error' };
    }
  }
  onMount(() => void load());

  const split = $derived(list.state === 'ready' ? splitMyBookings(list.value) : null);
  // Days are the guest's own; each row's date is already the outlet's.
  const today = dateKey(Date.now());
</script>

<svelte:head
  ><title>{m.store_acct_title({ section: m.store_acct_bookings(), name: appName })}</title
  ></svelte:head
>

<h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
  {m.store_acct_bookings()}
</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_bookings_intro()}</p>

{#snippet rows(items: MyBookingRow[], testid: string)}
  <ul class="divide-y divide-border border-y border-border" data-testid={testid}>
    {#each items as r (r.id)}
      {@const href = r.token ? storePath(`/booking/${encodeURIComponent(r.token)}`) : null}
      <li data-testid="my-booking" data-status={r.status}>
        <svelte:element
          this={href ? 'a' : 'div'}
          {href}
          class={cn(
            'flex items-center gap-4 rounded-sm py-4 outline-none',
            href && 'focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          <PlaceTile name={r.business.name} logo={r.business.logo} />
          <span class="min-w-0 flex-1">
            <span class="block truncate font-medium">{r.business.name}</span>
            <span class="mt-0.5 block text-sm text-muted-foreground tabular-nums">
              {m.store_acct_booking_line({
                day: bookingDay(r.date, today),
                time: slotClock(r.time),
                people: m.store_book_people({ count: r.partySize }),
              })}
            </span>
          </span>
          <span
            class="shrink-0 text-sm font-medium {r.status === 'cancelled' || r.status === 'no_show'
              ? 'text-muted-foreground'
              : ''}"
          >
            {guestBookingStatus(r.status)}
          </span>
          {#if href}<Icon
              name="chevron-right"
              size={16}
              class="shrink-0 text-muted-foreground"
            />{/if}
        </svelte:element>
      </li>
    {/each}
  </ul>
{/snippet}

<div class="mt-6">
  {#if list.state === 'loading'}
    <ul class="divide-y divide-border" aria-hidden="true">
      {#each [0, 1, 2] as i (i)}
        <li class="flex items-center gap-4 py-4">
          <Skeleton class="size-12 rounded-2xl" />
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-56 max-w-full" />
          </div>
          <Skeleton class="h-4 w-20" />
        </li>
      {/each}
    </ul>
  {:else if list.state === 'error'}
    <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else if list.value.length === 0}
    <div class="border-t border-border py-6" data-testid="my-bookings-empty">
      <p class="text-[0.9375rem]">{m.store_acct_bookings_empty()}</p>
      <Button variant="outline" class="mt-4 rounded-full" href={storePath('/hub')}
        >{m.store_acct_bookings_to_places()}</Button
      >
    </div>
  {:else if split}
    <section aria-labelledby="bookings-upcoming">
      <h2 id="bookings-upcoming" class="mb-2 text-sm font-medium text-muted-foreground">
        {m.store_acct_bookings_upcoming()}
      </h2>
      {#if split.upcoming.length > 0}
        {@render rows(split.upcoming, 'my-bookings-upcoming')}
      {:else}
        <p class="border-y border-border py-4 text-[0.9375rem] text-muted-foreground">
          {m.store_acct_bookings_none_upcoming()}
        </p>
      {/if}
    </section>
    {#if split.past.length > 0}
      <section class="mt-10" aria-labelledby="bookings-past">
        <h2 id="bookings-past" class="mb-2 text-sm font-medium text-muted-foreground">
          {m.store_acct_bookings_past()}
        </h2>
        {@render rows(split.past, 'my-bookings-past')}
      </section>
    {/if}
  {/if}
</div>
