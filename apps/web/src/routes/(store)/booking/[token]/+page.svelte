<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import {
    Alert,
    Button,
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Icon,
    Img,
    Skeleton,
    StarRating,
    Stars,
    cn,
  } from '@ocopus/ui';
  import {
    ApiError,
    bookingIcsUrl,
    cancelBooking,
    dateKey,
    deleteBookingReview,
    fetchBookingReview,
    fetchBookingTracker,
    formatClockTime,
    formatDayKey,
    toPresentedError,
    submitBookingReview,
    type BookingReviewSheet,
    type BookingTracker,
  } from '@ocopus/client-core';
  import { suggestedReviewName } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { guestApiBase, storePath } from '$lib/guest-host';
  import { cloudImage } from '$lib/media/image';
  import { bookingDay, guestBookingStatus, minutesWords, slotClock } from '$lib/bookings/words';
  import { customer, loadCustomer, storeClient } from '$lib/store/customer.svelte';
  import { EXTERNAL_REL } from '$lib/store/social';
  import HubLink from '$lib/store/HubLink.svelte';
  import ReviewSheet, {
    type ReviewSheetStart,
    type ReviewSheetValue,
  } from '$lib/store/reviews/ReviewSheet.svelte';
  import type { PageProps } from './$types';

  /**
   * The booking tracker (`/b/<token>`, consumer-pages-plan v2 §8, CX12): the
   * guest's own booking behind its link. The dark status sheet says what is
   * happening in words (requested, confirmed, seated, finished, cancelled),
   * with the day, time and party large; below it, plain rows: add to
   * calendar (`.ics`), directions, cancel (until the owner's cut-off, said
   * up front; after it, call), the guest's note, and a review once seated
   * (CX8 rules: private by default, the same for every rating).
   *
   * Re-read every 30 s while the booking is still to come (request →
   * confirmed is the moment the guest waits for), and when the tab returns.
   */
  let { data }: PageProps = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let booking = $state<BookingTracker | null>(data.booking);
  // svelte-ignore state_referenced_locally
  let missing = $state(data.missing);
  let failed = $state(false);
  // svelte-ignore state_referenced_locally
  let retrying = $state(!data.booking && !data.missing);
  let online = $state(true);
  let announce = $state('');
  let updatedAt = $state<number | null>(null);
  const justMade = page.url.searchParams.get('new') === '1';

  const b = $derived(booking);
  const zone = $derived(booking?.timezone ?? 'Asia/Kolkata');
  const name = $derived(booking?.business.name ?? m.store_booking_the_restaurant());
  const live = $derived(!!b && (b.status === 'pending' || b.status === 'confirmed'));
  const today = $derived(dateKey(Date.now(), { timeZone: zone }));
  const when = (iso: string) =>
    `${formatDayKey(dateKey(iso, { timeZone: zone }))}, ${formatClockTime(iso, { timeZone: zone })}`;

  const headline = $derived.by(() => {
    if (!b) return '';
    switch (b.status) {
      case 'pending':
        return m.store_booking_head_pending({ name });
      case 'confirmed':
        return m.store_booking_head_confirmed();
      case 'seated':
        return m.store_booking_head_seated();
      case 'completed':
        return m.store_booking_head_completed({ name });
      case 'no_show':
        return m.store_booking_head_no_show();
      case 'cancelled':
        return b.cancelledBy === 'guest'
          ? m.store_booking_head_cancelled_you()
          : m.store_booking_head_cancelled_them({ name });
      default:
        return guestBookingStatus(b.status);
    }
  });
  const detail = $derived.by(() => {
    if (!b) return '';
    if (b.status === 'pending') return m.store_booking_detail_pending();
    if (b.status === 'confirmed') return m.store_booking_detail_confirmed({ name });
    if (b.status === 'cancelled' && b.cancelledBy !== 'guest' && b.cancellationReason)
      return m.store_booking_detail_reason({ reason: b.cancellationReason });
    return '';
  });
  const title = $derived(b ? `${guestBookingStatus(b.status)} · ${name}` : m.store_booking_title());

  async function refresh() {
    try {
      const next = await fetchBookingTracker(storeClient(), token);
      if (booking && next.status !== booking.status) announce = guestBookingStatus(next.status);
      booking = next;
      missing = false;
      failed = false;
      updatedAt = Date.now();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        booking = null;
        missing = true;
      } else {
        failed = true;
      }
    }
  }

  onMount(() => {
    if (!customer.resolved) void loadCustomer();
    online = navigator.onLine;
    if (booking) updatedAt = Date.now();
    else if (!missing) void refresh().finally(() => (retrying = false));
    const every = setInterval(() => {
      if (live && !document.hidden && navigator.onLine) void refresh();
    }, 30_000);
    const onVisible = () => {
      if (!document.hidden && live) void refresh();
    };
    const up = () => {
      online = true;
      void refresh();
    };
    const down = () => (online = false);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  // ── Cancel ───────────────────────────────────────────────────────────
  let cancelOpen = $state(false);
  let cancelling = $state(false);
  let cancelError = $state<string | null>(null);
  async function doCancel() {
    cancelling = true;
    cancelError = null;
    try {
      booking = await cancelBooking(storeClient(), token);
      cancelOpen = false;
      announce = guestBookingStatus('cancelled');
    } catch (err) {
      cancelError =
        err instanceof ApiError && err.status > 0 && err.status < 500
          ? toPresentedError(err).message
          : m.store_booking_cancel_failed();
      if (err instanceof ApiError && err.code === 'BOOKING_CANCEL_CLOSED') void refresh();
    } finally {
      cancelling = false;
    }
  }

  // ── Review (CX8 rules) ───────────────────────────────────────────────
  let review = $state<BookingReviewSheet | null>(null);
  let reviewLoading = false;
  let sheetOpen = $state(false);
  let pickedStars = $state(0);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let reviewError = $state<string | null>(null);
  let sheetStart = $state<ReviewSheetStart>({
    rating: 0,
    text: '',
    visibility: 'private',
    displayName: '',
  });
  async function loadReview() {
    if (reviewLoading) return;
    reviewLoading = true;
    try {
      review = await fetchBookingReview(storeClient(), token);
    } catch {
      review = null;
    } finally {
      reviewLoading = false;
    }
  }
  $effect(() => {
    if (b && (b.review.canReview || b.review.reviewed) && !review) void loadReview();
  });
  $effect(() => {
    if (!sheetOpen) pickedStars = 0;
  });
  function openSheet(stars: number) {
    const own = review?.review ?? null;
    sheetStart = own
      ? {
          rating: stars || own.rating,
          text: own.text ?? '',
          visibility: own.visibility,
          displayName: own.displayName ?? '',
        }
      : {
          rating: stars,
          text: '',
          visibility: 'private',
          displayName: suggestedReviewName(customer.user?.name ?? null),
        };
    sheetOpen = true;
  }
  async function sendReview(v: ReviewSheetValue): Promise<{ googleReviewUrl: string | null }> {
    const r = await submitBookingReview(storeClient(), token, {
      rating: v.rating,
      text: v.text,
      visibility: v.visibility,
      displayName: v.displayName,
    });
    review = review ? { ...review, review: r.review } : review;
    void loadReview();
    return { googleReviewUrl: r.googleReviewUrl };
  }
  async function removeReview() {
    deleting = true;
    reviewError = null;
    try {
      await deleteBookingReview(storeClient(), token);
      deleteOpen = false;
      review = null;
      await loadReview();
    } catch (err) {
      reviewError =
        err instanceof ApiError ? toPresentedError(err).message : m.store_review_delete_failed();
    } finally {
      deleting = false;
    }
  }
  const reviewErrorOf = (err: unknown) =>
    err instanceof ApiError && err.status > 0 && err.status < 500
      ? toPresentedError(err).message
      : m.store_review_send_failed();

  const directions = $derived(
    b?.business.location
      ? `https://www.google.com/maps/dir/?api=1&destination=${b.business.location.lat},${b.business.location.lng}`
      : null,
  );
  const icsHref = $derived(bookingIcsUrl(guestApiBase(), token));
  const row =
    'flex min-h-14 w-full items-center gap-3.5 py-2 text-left text-[0.9375rem] text-foreground rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<p class="sr-only" aria-live="polite">{announce}</p>

{#if missing}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm" data-testid="booking-missing">
      <EmptyState
        icon="not-found"
        title={m.store_booking_missing_title()}
        description={m.store_booking_missing_body()}
        level={2}
      >
        {#snippet actions()}
          <Button variant="outline" class="rounded-full" href={storePath('/account/bookings')}
            >{m.store_booking_your_bookings()}</Button
          >
          <HubLink />
        {/snippet}
      </EmptyState>
    </div>
  </main>
{:else if !b && retrying}
  <div class="min-h-dvh bg-background lg:py-12" aria-busy="true">
    <div class="mx-auto w-full max-w-[30rem]">
      <Skeleton class="h-72 w-full rounded-t-none rounded-b-[2rem] lg:rounded-[2rem]" />
      <div class="flex flex-col gap-3 px-6 py-6">
        <Skeleton class="h-14 w-full" /><Skeleton class="h-14 w-full" />
      </div>
    </div>
  </div>
{:else if !b}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      <ErrorState
        title={m.store_booking_load_failed()}
        message={m.store_check_connection()}
        onRetry={refresh}
        level={2}
      />
    </div>
  </main>
{:else}
  <div
    class="min-h-dvh bg-background lg:py-12"
    data-testid="booking-tracker"
    data-status={b.status}
  >
    <main class="mx-auto flex w-full max-w-[30rem] flex-col">
      <section
        class="rounded-b-[2rem] bg-foreground px-6 pt-[max(1.75rem,env(safe-area-inset-top))] pb-8 text-background lg:rounded-[2rem] lg:pt-7 dark:bg-muted dark:text-foreground"
        aria-labelledby="booking-status-title"
      >
        <div class="flex items-center justify-between gap-3">
          <a
            href={storePath(`/order-online/${b.business.slug}`)}
            class="inline-flex min-h-11 min-w-0 items-center truncate rounded-sm text-sm text-background/70 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring dark:text-muted-foreground"
          >
            {b.business.name}
          </a>
          {#if b.business.logo}
            <Img
              image={cloudImage(b.business.logo, 'logo')}
              loading="eager"
              class="size-9 shrink-0 rounded-xl object-cover"
            />
          {/if}
        </div>

        <p
          class="mt-5 inline-flex items-center gap-2 text-sm font-medium"
          data-testid="booking-status"
        >
          <span
            class={cn(
              'size-2 rounded-full',
              b.status === 'confirmed' || b.status === 'seated'
                ? 'bg-success'
                : b.status === 'pending'
                  ? 'bg-warning'
                  : 'bg-background/40 dark:bg-muted-foreground',
            )}
            aria-hidden="true"
          ></span>
          {guestBookingStatus(b.status)}
        </p>
        <h1
          id="booking-status-title"
          class="mt-2 font-heading text-[1.625rem] leading-8 font-semibold tracking-[-0.01em] text-pretty"
        >
          {headline}
        </h1>
        {#if detail}
          <p
            class="mt-1 text-sm text-pretty text-background/70 dark:text-muted-foreground"
            data-testid="booking-detail"
          >
            {detail}
          </p>
        {/if}

        <dl
          class="mt-6 grid grid-cols-3 gap-3 border-t border-background/15 pt-5 dark:border-border"
        >
          <div class="min-w-0">
            <dt class="text-xs text-background/60 dark:text-muted-foreground">
              {m.store_booking_day()}
            </dt>
            <dd class="mt-0.5 truncate text-base font-semibold">{bookingDay(b.date, today)}</dd>
          </div>
          <div class="min-w-0">
            <dt class="text-xs text-background/60 dark:text-muted-foreground">
              {m.store_booking_time()}
            </dt>
            <dd class="mt-0.5 text-base font-semibold tabular-nums">{slotClock(b.time)}</dd>
          </div>
          <div class="min-w-0">
            <dt class="text-xs text-background/60 dark:text-muted-foreground">
              {m.store_booking_party()}
            </dt>
            <dd class="mt-0.5 text-base font-semibold tabular-nums">
              {m.store_book_people({ count: b.partySize })}
            </dd>
          </div>
        </dl>
        {#if updatedAt !== null && live}
          <p class="mt-5 text-xs text-background/60 tabular-nums dark:text-muted-foreground">
            {m.store_track_updated({ time: formatClockTime(updatedAt, { timeZone: zone }) })}
          </p>
        {/if}
      </section>

      <div class="flex flex-1 flex-col divide-y divide-border px-6 pb-16">
        {#if !online}
          <div class="py-5">
            <Alert tone="warning" title={m.store_track_offline()}
              >{m.store_booking_offline_body()}</Alert
            >
          </div>
        {:else if failed}
          <p class="py-3 text-sm text-muted-foreground" role="status">{m.store_track_stale()}</p>
        {/if}

        {#if justMade && (b.status === 'pending' || b.status === 'confirmed')}
          <div class="py-5" data-testid="booking-sent">
            <Alert
              tone="success"
              title={b.status === 'pending'
                ? m.store_booking_sent_title()
                : m.store_booking_booked_title()}
            >
              {b.status === 'pending'
                ? m.store_booking_sent_body({ name })
                : m.store_booking_booked_body()}
            </Alert>
          </div>
        {/if}

        {#if b.calendar || directions}
          <ul class="py-1" aria-label={m.store_booking_plan()}>
            {#if b.calendar}
              <li>
                <a class={row} href={icsHref} download data-testid="booking-ics">
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"
                    ><Icon name="calendar-add" size={20} /></span
                  >
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium">{m.store_booking_add_calendar()}</span>
                    <span class="block text-sm text-muted-foreground"
                      >{m.store_booking_add_calendar_hint()}</span
                    >
                  </span>
                  <Icon name="download" size={16} class="text-muted-foreground" />
                </a>
              </li>
            {/if}
            {#if directions}
              <li class={b.calendar ? 'border-t border-border' : ''}>
                <a
                  class={row}
                  href={directions}
                  target="_blank"
                  rel={EXTERNAL_REL}
                  data-testid="booking-directions"
                >
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"
                    ><Icon name="map-point" size={20} /></span
                  >
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium">{m.store_info_directions()}</span>
                    <span class="block truncate text-sm text-muted-foreground"
                      >{b.business.name}</span
                    >
                  </span>
                  <Icon name="arrow-up-right" size={16} class="text-muted-foreground" />
                  <span class="sr-only">{m.store_link_new_tab()}</span>
                </a>
              </li>
            {/if}
          </ul>
        {/if}

        {#if b.note}
          <section class="py-5" aria-labelledby="booking-note-title">
            <h2 id="booking-note-title" class="text-sm font-medium text-muted-foreground">
              {m.store_booking_your_note()}
            </h2>
            <p class="mt-1 text-[0.9375rem] leading-6 break-words whitespace-pre-line">{b.note}</p>
          </section>
        {/if}

        {#if review?.review}
          {@const own = review.review}
          <section class="py-5" aria-labelledby="booking-rv-title" data-testid="booking-review">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2 id="booking-rv-title" class="text-base font-semibold">
                {m.store_review_yours()}
              </h2>
              <span class="text-xs text-muted-foreground">
                {own.visibility === 'public'
                  ? m.store_review_is_public()
                  : m.store_review_is_private({ business: name })}
              </span>
            </div>
            <Stars rating={own.rating} class="mt-2" />
            {#if own.text}<p
                class="mt-2 text-[0.9375rem] leading-6 break-words whitespace-pre-line"
              >
                {own.text}
              </p>{/if}
            {#if own.held}<p class="mt-2 text-sm text-muted-foreground" data-testid="review-held">
                {m.store_review_held_note({ business: name })}
              </p>{:else if own.hidden}<p class="mt-2 text-sm text-muted-foreground">
                {m.store_review_hidden_note({ business: name })}
              </p>{/if}
            {#if own.reply}
              <div class="mt-3 border-l-2 border-border pl-3">
                <p class="text-xs font-medium text-muted-foreground">
                  {m.store_reviews_reply_from({ business: name })}
                </p>
                <p class="mt-1 text-sm leading-6 break-words whitespace-pre-line">{own.reply}</p>
              </div>
            {/if}
            {#if review.canReview}
              <div class="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  class="rounded-full"
                  disabled={!online}
                  onclick={() => openSheet(0)}>{m.store_review_edit()}</Button
                >
                <Button
                  variant="destructive-ghost"
                  class="rounded-full"
                  disabled={!online}
                  onclick={() => {
                    reviewError = null;
                    deleteOpen = true;
                  }}>{m.store_review_delete()}</Button
                >
              </div>
            {/if}
          </section>
        {:else if review?.canReview}
          <section class="py-5" aria-labelledby="booking-fb-title" data-testid="booking-rate">
            <h2 id="booking-fb-title" class="text-base font-semibold">
              {m.store_booking_how_was_it({ name })}
            </h2>
            <p class="mt-1 text-sm text-muted-foreground">{m.store_review_tap_stars()}</p>
            <StarRating
              class="mt-2 -ml-1.5"
              aria-labelledby="booking-fb-title"
              bind:value={pickedStars}
              disabled={!online}
              onCommit={(n) => openSheet(n)}
            />
          </section>
        {/if}

        {#if b.status === 'pending' || b.status === 'confirmed'}
          <section class="py-5" aria-labelledby="booking-cancel-title" data-testid="booking-cancel">
            <h2 id="booking-cancel-title" class="text-base font-semibold">
              {m.store_booking_change_plans()}
            </h2>
            {#if b.cancel.allowed && b.cancel.until}
              <p class="mt-1 text-sm text-muted-foreground" data-testid="booking-cancel-until">
                {m.store_booking_cancel_until({ when: when(b.cancel.until) })}
              </p>
              <Button
                variant="outline"
                class="mt-3 rounded-full"
                disabled={!online}
                onclick={() => {
                  cancelError = null;
                  cancelOpen = true;
                }}
                data-testid="booking-cancel-open">{m.store_booking_cancel()}</Button
              >
            {:else}
              <p class="mt-1 text-sm text-muted-foreground" data-testid="booking-cancel-closed">
                {m.store_booking_cancel_closed({ name })}
              </p>
            {/if}
          </section>
        {/if}

        <section class="flex flex-col items-start gap-1 py-5 text-sm">
          {#if b.status === 'completed' || b.status === 'cancelled' || b.status === 'no_show'}
            <Button
              variant="outline"
              class="mb-3 rounded-full"
              href={storePath(`/order-online/${b.business.slug}/book`)}
              data-testid="booking-again">{m.store_booking_book_again()}</Button
            >
          {/if}
          <p class="text-muted-foreground">
            {m.store_booking_held_for({ duration: minutesWords(b.durationMinutes) })}
          </p>
          <a
            href={storePath('/account/bookings')}
            class="inline-flex min-h-11 items-center font-medium text-foreground underline-offset-4 hover:underline"
            >{m.store_booking_your_bookings()}</a
          >
        </section>
      </div>
    </main>
  </div>

  <ConfirmDialog
    bind:open={cancelOpen}
    title={m.store_booking_cancel_title()}
    description={m.store_booking_cancel_body({
      name,
      when: `${bookingDay(b.date, today)}, ${slotClock(b.time)}`,
    })}
    confirmLabel={m.store_booking_cancel_confirm()}
    cancelLabel={m.store_booking_keep()}
    tone="destructive"
    busy={cancelling}
    onConfirm={doCancel}
  >
    {#if cancelError}<Alert tone="destructive" class="mt-3">{cancelError}</Alert>{/if}
  </ConfirmDialog>

  <ReviewSheet
    bind:open={sheetOpen}
    business={name}
    start={sheetStart}
    steps="visit"
    editing={!!review?.review}
    noticeHref={storePath(`/privacy/${b.business.slug}#reviews`)}
    onSubmit={sendReview}
    errorOf={reviewErrorOf}
    {online}
  />

  <ConfirmDialog
    bind:open={deleteOpen}
    title={m.store_review_delete_title()}
    description={m.store_review_delete_body()}
    confirmLabel={m.store_review_delete()}
    tone="destructive"
    busy={deleting}
    onConfirm={removeReview}
  >
    {#if reviewError}<Alert tone="destructive" class="mt-3">{reviewError}</Alert>{/if}
  </ConfirmDialog>
{/if}
