<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    Alert,
    Button,
    EmptyState,
    Field,
    Icon,
    Input,
    QuantityStepper,
    Skeleton,
    Textarea,
    cn,
  } from '@ocopus/ui';
  import {
    ApiError,
    createBooking,
    dayKeyParts,
    fetchBookingSlots,
    groupSlotsByDayPart,
    nextOpenDate,
    saveBookingDraft,
    slotsProblem,
    takeBookingDraft,
    toPresentedError,
    type BookingSlots,
  } from '@ocopus/client-core';
  import {
    GUEST_LANGUAGES,
    ONLINE_BOOKING_LIMITS,
    type GuestLanguage,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';
  import { i18n } from '$lib/i18n/locale.svelte';
  import {
    bookingDay,
    bookingWhen,
    dayPartLabel,
    minutesWords,
    slotClock,
  } from '$lib/bookings/words';
  import { ownerText } from '$lib/store/announcement';
  import { businessPaths, guestBusiness } from '$lib/store/business.svelte';
  import { storeStatus } from '$lib/store/context.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';
  import { businessShare } from '$lib/store/share';
  import PhoneVerifySheet from '$lib/store/PhoneVerifySheet.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import StoreHead from '$lib/store/StoreHead.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import type { PageData } from './$types';

  /**
   * `/<slug>/book` (consumer-pages-plan v2 §8, CX12): party → day → time →
   * a name and a note → send. One calm page, no wizard: each choice is a
   * row of large targets, the summary and the one button sit in the thumb
   * zone (a bar on phones, a column beside the choices on wide screens).
   *
   * The server owns availability: the grid is what it offers now, and a
   * send is checked again under the date's lock; a time taken meanwhile
   * reloads the grid and says so. Booking needs a signed-in account with a
   * verified phone (Q5): signing in (the Google round trip keeps the
   * choices in this tab) and the phone code happen in place, never on
   * another page. Request mode says the business confirms; instant mode
   * books on the spot.
   */
  let { data }: { data: PageData } = $props();

  const business = guestBusiness();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));
  const status = $derived(storeStatus(home.store, home.business.timezone));
  const share = $derived(businessShare(home));
  const name = $derived(home.business.name);
  const phone = $derived(
    home.storefront.configured ? (home.storefront.contact?.phone ?? null) : null,
  );
  const telHref = (p: string) => `tel:${p.replace(/[^+\d]/g, '')}`;

  // svelte-ignore state_referenced_locally
  const config = data.booking;
  const today = config?.today ?? '';
  const instant = config?.mode === 'instant';
  const partyMin = config?.party.min ?? 1;
  const partyMax = config?.party.max ?? 1;
  /** Chips for the usual sizes; a stepper beyond them. */
  const CHIP_MAX = 8;
  const chipTop = Math.min(partyMax, CHIP_MAX);
  const chips = Array.from({ length: Math.max(0, chipTop - partyMin + 1) }, (_, i) => partyMin + i);

  // svelte-ignore state_referenced_locally
  let party = $state(data.slots?.partySize ?? Math.min(Math.max(2, partyMin), partyMax));
  // svelte-ignore state_referenced_locally
  let bigParty = $state(party > CHIP_MAX);
  // svelte-ignore state_referenced_locally
  let date = $state<string | null>(
    data.slots?.date ?? config?.dates.find((d) => d.open)?.date ?? null,
  );
  let time = $state<string | null>(null);
  let guestName = $state('');
  let note = $state('');

  // svelte-ignore state_referenced_locally
  let slots = $state<BookingSlots | null>(data.slots);
  let slotsLoading = $state(false);
  let slotsFailed = $state(false);
  let seq = 0;

  async function loadSlots(keepTime = false) {
    if (!config || !date) return;
    const mine = ++seq;
    slotsLoading = true;
    slotsFailed = false;
    try {
      const next = await fetchBookingSlots(storeClient(), business.slug, date, party);
      if (mine !== seq) return;
      slots = next;
      if (!keepTime || !next.slots.some((s) => s.time === time && s.available)) time = null;
    } catch {
      if (mine !== seq) return;
      slotsFailed = true;
    } finally {
      if (mine === seq) slotsLoading = false;
    }
  }

  function pickParty(n: number) {
    if (n === party) return;
    party = n;
    error = null;
    void loadSlots(true);
  }
  function pickDate(d: string) {
    if (d === date) return;
    date = d;
    time = null;
    error = null;
    void loadSlots();
  }
  let detailsEl = $state<HTMLElement | null>(null);
  async function pickTime(t: string) {
    time = t;
    error = null;
    // On phones the details are below the fold: bring them in, gently.
    await tick();
    if (window.matchMedia('(max-width: 1023px)').matches) {
      detailsEl?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'nearest',
      });
    }
  }

  const grid = $derived(slots && slots.date === date && slots.partySize === party ? slots : null);
  const problem = $derived(grid ? slotsProblem(grid.slots) : null);
  const groups = $derived(
    grid ? groupSlotsByDayPart(grid.slots.filter((s) => s.available || s.reason === 'full')) : [],
  );
  const nextDate = $derived(config && date ? nextOpenDate(config.dates, date) : null);
  const anyOpen = $derived(!!config?.dates.some((d) => d.open));
  const ownerNote = $derived(
    config?.note ? ownerText(config.note, config.noteTranslations, i18n.locale) : null,
  );

  // The account's name, once known, unless the guest typed one.
  let nameTouched = false;
  $effect(() => {
    const n = customer.user?.name ?? '';
    if (!nameTouched && n && !guestName) guestName = n;
  });

  onMount(() => {
    // Back from the sign-in round trip (this tab only): the choices come back.
    const draft = takeBookingDraft(sessionStorage, business.slug);
    if (draft && config) {
      party = Math.min(Math.max(draft.party, partyMin), partyMax);
      bigParty = party > CHIP_MAX;
      note = draft.note;
      if (draft.name) {
        guestName = draft.name;
        nameTouched = true;
      }
      if (draft.date && config.dates.some((d) => d.date === draft.date && d.open)) {
        date = draft.date;
        time = draft.time;
      }
      void loadSlots(true);
    } else if (config && date && !grid) {
      void loadSlots();
    }
  });

  // ── Send ─────────────────────────────────────────────────────────────
  let phoneOpen = $state(false);
  let sending = $state(false);
  let error = $state<string | null>(null);
  const signedIn = $derived(!!customer.user);
  const verified = $derived(!!customer.user?.phoneVerified);
  const ready = $derived(!!date && !!time);
  const action = $derived(
    !customer.resolved
      ? null
      : !signedIn
        ? m.store_book_sign_in_to_book()
        : !verified
          ? m.store_book_verify_to_book()
          : instant
            ? m.store_book_confirm_instant()
            : m.store_book_confirm_request(),
  );

  // The draft is for the sign-in round trip only: a sheet closed without
  // signing in forgets it (a shared phone keeps no name or note).
  let signInWasOpen = false;
  $effect(() => {
    const open = customer.signInOpen;
    if (signInWasOpen && !open && !customer.user) takeBookingDraft(sessionStorage, business.slug);
    signInWasOpen = open;
  });

  function keepDraft() {
    saveBookingDraft(sessionStorage, business.slug, {
      party,
      date,
      time,
      note,
      name: nameTouched ? guestName : '',
    });
  }

  async function send() {
    if (!config || !date || !time || sending) return;
    error = null;
    if (!customer.user) {
      keepDraft();
      customer.signInReason = m.store_book_signin_reason({ name });
      customer.signInOpen = true;
      return;
    }
    if (!customer.user.phoneVerified) {
      phoneOpen = true;
      return;
    }
    if (customer.noticeRequired) {
      customer.noticeOpen = true;
      return;
    }
    sending = true;
    try {
      const locale = (GUEST_LANGUAGES as readonly string[]).includes(i18n.locale)
        ? (i18n.locale as GuestLanguage)
        : undefined;
      const created = await createBooking(storeClient(), business.slug, {
        date,
        time,
        partySize: party,
        name: guestName,
        note,
        locale,
      });
      await goto(storePath(`/booking/${encodeURIComponent(created.token)}?new=1`));
    } catch (err) {
      sending = false;
      if (!(err instanceof ApiError)) {
        error = m.store_book_failed();
        return;
      }
      if (err.code === 'BOOKING_SLOT_UNAVAILABLE') {
        error = m.store_book_err_taken({ time: slotClock(time) });
        void loadSlots();
      } else if (err.code === 'PHONE_VERIFICATION_REQUIRED') {
        phoneOpen = true;
      } else if (err.code === 'AGE_CONFIRMATION_REQUIRED') {
        customer.noticeRequired = true;
        customer.noticeOpen = true;
      } else if (err.status === 401) {
        keepDraft();
      } else if (err.status > 0 && err.status < 500) {
        error = toPresentedError(err).message;
      } else {
        error = m.store_book_failed();
      }
    }
  }

  const summary = $derived(
    date && time
      ? `${bookingWhen(date, time, today)} · ${m.store_book_people({ count: party })}`
      : date
        ? `${bookingDay(date, today)} · ${m.store_book_people({ count: party })}`
        : m.store_book_people({ count: party }),
  );
  const sectionTitle = 'font-heading text-lg font-semibold';
</script>

<StoreHead
  title={m.store_book_title({ name })}
  description={m.store_book_description({ name })}
  canonical={`/order-online/${business.slug}/book`}
  indexable={data.bookingState === 'ok'}
  image={share.image}
  largeImage={share.largeImage}
/>

{#snippet header()}
  <StoreHeader
    {name}
    logo={home.business.logo}
    nameIsHeading={false}
    status={status.text}
    tone={home.store.hoursConfigured || !home.store.isOpen ? status.tone : 'none'}
    back={{ href: paths.landing, label: m.store_back_to({ name }) }}
    account={{
      name: customer.user ? customer.user.name || customer.user.email || '' : null,
      href: paths.account,
      onSignIn: () => (customer.signInOpen = true),
    }}
  />
{/snippet}

{#snippet callButton()}
  {#if phone}
    <Button variant="outline" class="rounded-full" href={telHref(phone)}>
      <Icon name="phone" size={16} />
      {m.store_book_call({ name })}
    </Button>
  {/if}
{/snippet}

{#if data.bookingState === 'unreachable' || (data.bookingState === 'ok' && !config)}
  <StoreUnavailable
    reason="unreachable"
    mode="online"
    home={{ href: paths.landing, label: m.store_back_to({ name }) }}
  />
{:else if data.bookingState === 'off' || !config}
  <div class="min-h-dvh bg-background">
    {@render header()}
    <main class="mx-auto w-full max-w-[40rem] px-5 pt-10 pb-24" data-testid="booking-off">
      <EmptyState
        icon="reservations"
        align="start"
        title={m.store_book_off_title({ name })}
        description={phone ? m.store_book_off_body_call({ name }) : m.store_book_off_body({ name })}
      >
        {#snippet actions()}
          {@render callButton()}
          <Button variant="outline" class="rounded-full" href={paths.landing}
            >{m.store_back_to({ name })}</Button
          >
        {/snippet}
      </EmptyState>
    </main>
  </div>
{:else}
  <div class="min-h-dvh bg-background" data-testid="booking-page">
    {@render header()}

    <div
      class="mx-auto grid w-full max-w-[64rem] gap-x-14 px-5 pt-6 pb-44 lg:grid-cols-[minmax(0,1fr)_21rem] lg:pb-24"
    >
      <main class="min-w-0">
        <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
          {m.store_book_heading()}
        </h1>
        <p
          class="mt-2 max-w-[34rem] text-[0.9375rem] leading-6 text-muted-foreground"
          data-testid="booking-mode"
        >
          {instant ? m.store_book_mode_instant({ name }) : m.store_book_mode_request({ name })}
        </p>

        {#if ownerNote}
          <p
            class="mt-5 max-w-[34rem] border-l-2 border-border pl-4 text-[0.9375rem] leading-6 whitespace-pre-line text-foreground"
            data-testid="booking-owner-note"
          >
            {ownerNote}
          </p>
        {/if}

        {#if !anyOpen}
          <div class="mt-8 border-t border-border pt-6" data-testid="booking-no-days">
            <p class="text-[0.9375rem]">{m.store_book_no_days({ name })}</p>
            <div class="mt-4 flex flex-wrap gap-2">
              {@render callButton()}
              <Button variant="outline" class="rounded-full" href={paths.landing}
                >{m.store_back_to({ name })}</Button
              >
            </div>
          </div>
        {:else}
          <!-- 1. Party size -->
          <section class="mt-8" aria-labelledby="party-title">
            <h2 id="party-title" class={sectionTitle}>{m.store_book_party_title()}</h2>
            <div
              class="mt-3 flex flex-wrap gap-2"
              role="group"
              aria-labelledby="party-title"
              data-testid="booking-party"
            >
              {#each chips as n (n)}
                {@const on = !bigParty && party === n}
                <Button
                  variant={on ? 'primary' : 'outline'}
                  aria-pressed={on}
                  class="size-12 rounded-full p-0 text-base tabular-nums"
                  aria-label={m.store_book_people({ count: n })}
                  onclick={() => {
                    bigParty = false;
                    pickParty(n);
                  }}>{n}</Button
                >
              {/each}
              {#if partyMax > CHIP_MAX}
                <Button
                  variant={bigParty ? 'primary' : 'outline'}
                  aria-pressed={bigParty}
                  class="h-12 rounded-full px-5 text-base tabular-nums"
                  aria-label={m.store_book_more_people({ count: CHIP_MAX })}
                  onclick={() => {
                    bigParty = true;
                    pickParty(Math.max(party, CHIP_MAX + 1));
                  }}>{CHIP_MAX + 1}+</Button
                >
              {/if}
            </div>
            {#if bigParty}
              <div class="mt-3 flex items-center gap-3">
                <QuantityStepper
                  value={party}
                  label={m.store_book_party_title()}
                  min={CHIP_MAX + 1}
                  max={partyMax}
                  size="touch"
                  onValueChange={(v) => pickParty(v)}
                />
                <span class="text-sm text-muted-foreground"
                  >{m.store_book_people({ count: party })}</span
                >
              </div>
            {/if}
            <p class="mt-3 text-sm text-muted-foreground">
              {#if phone}
                {m.store_book_bigger_call({ max: partyMax })}
                <a
                  class="font-medium text-foreground underline underline-offset-2"
                  href={telHref(phone)}>{m.store_book_call_short()}</a
                >
              {:else}
                {m.store_book_bigger({ max: partyMax, name })}
              {/if}
            </p>
          </section>

          <!-- 2. Day -->
          <section class="mt-9" aria-labelledby="day-title">
            <h2 id="day-title" class={sectionTitle}>{m.store_book_day_title()}</h2>
            <ul
              class="-mx-5 mt-3 flex snap-x scroll-px-5 [scrollbar-width:none] gap-2 overflow-x-auto overscroll-x-contain px-5 pb-1 [&::-webkit-scrollbar]:hidden"
              aria-labelledby="day-title"
              data-testid="booking-days"
            >
              {#each config.dates as d (d.date)}
                {@const on = d.date === date}
                {@const p = dayKeyParts(d.date)}
                <li class="shrink-0 snap-start">
                  <Button
                    variant={on ? 'primary' : 'outline'}
                    aria-pressed={on}
                    disabled={!d.open}
                    class="h-auto min-h-[4.75rem] w-[4.25rem] flex-col gap-0.5 rounded-2xl px-1 py-2 whitespace-normal"
                    aria-label={d.open
                      ? bookingDay(d.date, today)
                      : m.store_book_day_closed_label({ day: bookingDay(d.date, today) })}
                    onclick={() => pickDate(d.date)}
                    data-date={d.date}
                  >
                    <span class="text-xs leading-4 font-medium">
                      {d.date === today ? m.store_book_today() : p.weekday}
                    </span>
                    <span class="text-xl leading-7 font-semibold tabular-nums">{p.day}</span>
                    <span
                      class={cn('text-[0.6875rem] leading-4', on ? '' : 'text-muted-foreground')}
                    >
                      {d.open ? p.month : m.store_book_closed()}
                    </span>
                  </Button>
                </li>
              {/each}
            </ul>
          </section>

          <!-- 3. Time -->
          <section class="mt-9" aria-labelledby="time-title" aria-busy={slotsLoading}>
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 id="time-title" class={sectionTitle}>{m.store_book_time_title()}</h2>
              <p class="text-sm text-muted-foreground">
                {m.store_book_table_for({ duration: minutesWords(config.durationMinutes) })}
              </p>
            </div>

            {#if slotsLoading && !grid}
              <div class="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4" aria-hidden="true">
                {#each [0, 1, 2, 3, 4, 5, 6, 7] as i (i)}<Skeleton
                    class="h-12 rounded-full"
                  />{/each}
              </div>
              <span class="sr-only">{m.store_book_loading_times()}</span>
            {:else if slotsFailed}
              <div
                class="mt-4 flex items-center justify-between gap-3 border-t border-border py-4 text-sm"
                role="alert"
              >
                <p class="text-muted-foreground">{m.store_book_times_failed()}</p>
                <Button variant="outline" size="sm" onclick={() => loadSlots(true)}
                  >{m.common_retry()}</Button
                >
              </div>
            {:else if !date}
              <p class="mt-4 text-sm text-muted-foreground">{m.store_book_pick_day()}</p>
            {:else if grid && problem}
              <div
                class="mt-4 border-t border-border pt-5"
                data-testid="booking-problem"
                data-problem={problem}
              >
                <p class="text-[0.9375rem] font-medium">
                  {problem === 'closed'
                    ? m.store_book_problem_closed({ day: bookingDay(date, today) })
                    : problem === 'full'
                      ? m.store_book_problem_full({ day: bookingDay(date, today), count: party })
                      : m.store_book_problem_too_soon({ day: bookingDay(date, today) })}
                </p>
                <p class="mt-1 text-sm text-muted-foreground">
                  {problem === 'full'
                    ? m.store_book_problem_full_hint()
                    : m.store_book_problem_other_hint()}
                </p>
                <div class="mt-4 flex flex-wrap gap-2">
                  {#if nextDate}
                    <Button
                      variant="outline"
                      class="rounded-full"
                      onclick={() => pickDate(nextDate!)}
                    >
                      {m.store_book_try_day({ day: bookingDay(nextDate, today) })}
                      <Icon name="arrow-right" size={16} />
                    </Button>
                  {/if}
                  {@render callButton()}
                </div>
              </div>
            {:else if grid}
              <div
                class={cn('mt-2 flex flex-col', slotsLoading && 'opacity-60')}
                data-testid="booking-slots"
              >
                {#each groups as g (g.part)}
                  <div class="mt-3" role="group" aria-label={dayPartLabel(g.part)}>
                    <h3 class="text-sm font-medium text-muted-foreground">
                      {dayPartLabel(g.part)}
                    </h3>
                    <div
                      class="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-4"
                    >
                      {#each g.slots as s (s.time)}
                        {@const on = s.time === time}
                        <Button
                          variant={on ? 'primary' : 'outline'}
                          aria-pressed={on}
                          disabled={!s.available || slotsLoading}
                          class="h-12 flex-col gap-0 rounded-full px-2 text-[0.9375rem] leading-5 tabular-nums"
                          onclick={() => pickTime(s.time)}
                          data-time={s.time}
                        >
                          {slotClock(s.time)}
                          {#if !s.available}<span class="text-[0.6875rem] leading-3 font-normal"
                              >{m.store_book_slot_full()}</span
                            >{/if}
                        </Button>
                      {/each}
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </section>

          <!-- 4. Details -->
          <section class="mt-10 scroll-mt-28" aria-labelledby="details-title" bind:this={detailsEl}>
            <h2 id="details-title" class={sectionTitle}>{m.store_book_details_title()}</h2>
            <div class="mt-4 flex max-w-[34rem] flex-col gap-5">
              <Field.Root>
                <Field.Label>{m.store_book_name_label()}</Field.Label>
                <Input
                  bind:value={guestName}
                  oninput={() => (nameTouched = true)}
                  maxlength={ONLINE_BOOKING_LIMITS.guestNameMax}
                  autocomplete="name"
                  class="h-12 text-base"
                />
                <Field.Description>{m.store_book_name_hint()}</Field.Description>
              </Field.Root>
              <Field.Root>
                <Field.Label>{m.store_book_note_label()}</Field.Label>
                <Textarea
                  bind:value={note}
                  maxlength={ONLINE_BOOKING_LIMITS.guestNoteMax}
                  rows={3}
                  placeholder={m.store_book_note_placeholder()}
                  class="text-base"
                />
                <Field.Description>{m.store_book_note_hint({ name })}</Field.Description>
              </Field.Root>
              {#if customer.resolved}
                <p
                  class="flex items-start gap-2.5 text-sm leading-6 text-muted-foreground"
                  data-testid="booking-account-line"
                >
                  <Icon
                    name={verified ? 'check-circle' : 'phone'}
                    size={20}
                    class={cn('mt-0.5 shrink-0', verified && 'text-success')}
                  />
                  <span>
                    {!signedIn
                      ? m.store_book_needs_account()
                      : !verified
                        ? m.store_book_needs_phone()
                        : m.store_book_phone_ok({ name })}
                  </span>
                </p>
              {/if}
            </div>
          </section>
        {/if}

        <StoreFooter {name} storefront={home.storefront} details={false} />
      </main>

      {#if anyOpen}
        <!-- The summary and the one button: a column on wide screens, a bar on phones. -->
        <aside class="hidden lg:block" aria-labelledby="summary-title-wide">
          <div class="sticky top-24 flex flex-col gap-4 border-t border-border pt-5">
            <h2 id="summary-title-wide" class="text-sm font-medium text-muted-foreground">
              {m.store_book_your_booking()}
            </h2>
            <p
              class="font-heading text-xl leading-7 font-semibold text-pretty tabular-nums"
              data-testid="booking-summary-wide"
            >
              {summary}
            </p>
            {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
            <Button
              size="touch"
              class="h-14 w-full rounded-full text-base font-semibold"
              disabled={!ready || sending || !action}
              onclick={send}
              data-testid="booking-send-wide"
            >
              {sending
                ? m.store_book_sending()
                : ready
                  ? (action ?? m.store_book_pick_time())
                  : m.store_book_pick_time()}
            </Button>
            <p class="text-xs leading-5 text-muted-foreground">
              {instant ? m.store_book_after_instant() : m.store_book_after_request({ name })}
            </p>
          </div>
        </aside>
      {/if}
    </div>

    {#if anyOpen}
      <div
        class="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden"
        data-testid="booking-bar"
      >
        <div class="mx-auto flex max-w-[40rem] flex-col gap-2">
          {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
          <p
            class="truncate text-sm font-medium tabular-nums"
            aria-live="polite"
            data-testid="booking-summary"
          >
            {summary}
          </p>
          <Button
            size="touch"
            class="h-14 w-full rounded-full text-base font-semibold"
            disabled={!ready || sending || !action}
            onclick={send}
            data-testid="booking-send"
          >
            {sending
              ? m.store_book_sending()
              : ready
                ? (action ?? m.store_book_pick_time())
                : m.store_book_pick_time()}
          </Button>
        </div>
      </div>
    {/if}
  </div>

  <PhoneVerifySheet bind:open={phoneOpen} onVerified={() => void send()} />
{/if}
