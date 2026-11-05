<script lang="ts">
  import { liveOrders } from '$lib/store/live-orders.svelte';
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { storePath } from '$lib/guest-host';
  import {
    Alert,
    Button,
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Img,
    Input,
    RadioGroup,
    Sheet,
    StarRating,
    Stars,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import {
    ApiError,
    TRACKER_STALE_MS,
    cancelTrackedOrder,
    createAlertSounds,
    browserStorage,
    fetchTrackedOrder,
    fetchUpiQr,
    isCounterOrder,
    isTableQrOrder,
    paymentLine,
    pollIntervalMs,
    receiptPath,
    qrPayOpen,
    qrTrackerSteps,
    readyToCollect,
    receiptInvoiceDates,
    rememberGuestPlace,
    reportPayment,
    startDodoCheckout,
    statusDetail,
    statusHeadline,
    tableBillLine,
    stillConfirming,
    trackerClock,
    trackerPath,
    trackerSteps,
    trackerTitle,
    trackerWindow,
    trackingExpiredOf,
    formatDate,
    deleteTrackerReview,
    markReviewAskedFor,
    reviewAskedFor,
    fetchTrackerReview,
    submitTrackerReview,
    type TrackerReviewState,
    toPresentedError,
    type ExpiredTracker,
    type QrStepId,
    type SoundState,
    type TrackedOrder,
  } from '@ocopus/client-core';
  import { selfReportSchema } from '@ocopus/validation';
  import TrackerMap from '$lib/store/TrackerMap.svelte';
  import { DeliveryTracking } from '$lib/store/delivery-tracking.svelte';
  import { trackingView } from '$lib/store/delivery-tracking';
  import { mapboxSetup } from '$lib/maps/provider';
  import CallStaffButton from '$lib/store/CallStaffButton.svelte';
  import { guestAnalytics } from '$lib/store/guest-analytics.svelte';
  import CallStrip from '$lib/store/CallStrip.svelte';
  import HubLink from '$lib/store/HubLink.svelte';
  import StoreSocialLinks from '$lib/store/StoreSocialLinks.svelte';
  import GuestPushPrompt from '$lib/store/GuestPushPrompt.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { deliverySteps, localizedMenuName, suggestedReviewName, type DeliveryStepId } from '@ocopus/domain/browser';
  import ReviewSheet, { type ReviewSheetStart, type ReviewSheetValue } from '$lib/store/reviews/ReviewSheet.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { GuestCallsState } from '$lib/store/guest-calls.svelte';
  import { customer, loadCustomer, money, storeClient } from '$lib/store/customer.svelte';
  import type { PageData } from './$types';

  /**
   * The order tracker (PRD 06 §5.9, design U01; public-display-tracking-brief
   * §5.1): delivery orders get a map of the drop area on top; everyone gets
   * the dark status sheet with the call number (the same one as the board
   * and the receipt, D7) and the four icon steps, then payment (Pay now,
   * I've already paid), the order, cancel while it's allowed, and feedback
   * once it's done.
   *
   * A table-QR order (qr-ordering-simple-brief G5/G6) has its own four steps
   * (Sent, Accepted, Preparing, Served) and copy, and is paid at the end:
   * from Accepted on, a pay section offers Pay by UPI (the business's UPI QR
   * for the server-side balance), Pay online when a gateway is set up, and
   * the counter. No "I've already paid" and no expiry on table QR.
   *
   * A counter order that becomes ready while the page is open gets its ready
   * moment (D13): the number large on a primary disc, a vibration, the tab
   * title and the live region; the chime only after "Alert me". Polls
   * uncached every 10 s (3 s for 2 min after a gateway return); in a hidden
   * tab every 30 s until ready (D12); stops at a terminal state. A link for
   * an order that ended over 30 days ago shows "This order is closed" and
   * nothing else (D10).
   */
  let { data }: { data: PageData } = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let order = $state<TrackedOrder | null>(data.order);
  // svelte-ignore state_referenced_locally
  let expired = $state<ExpiredTracker | null>(data.expired ?? null);
  /** The last fetch failed; the line also shows after 30 s without a good one. */
  let failed = $state(false);
  // svelte-ignore state_referenced_locally
  let updatedAt = $state<number | null>(data.order ? Date.now() : null);
  let now = $state(Date.now());
  let online = $state(true);
  const stale = $derived(failed || (updatedAt !== null && now - updatedAt > TRACKER_STALE_MS));
  let confirmingSince = $state<number | null>(null);
  // svelte-ignore state_referenced_locally
  let lastStatus = $state<string>(data.order?.status ?? '');
  let announce = $state('');

  const returned = page.url.searchParams.get('return');
  const justPlaced = page.url.searchParams.has('placed') || page.url.searchParams.has('paid');
  // Asked once per device, right after an order (latched after hydration:
  // the choice is in localStorage, so the answer line stays in place).
  let askAnalytics = $state(false);
  $effect(() => {
    if (justPlaced && guestAnalytics.asking) askAnalytics = true;
  });
  const paymentFailed = page.url.searchParams.get('payment') === 'failed';
  if (returned) confirmingSince = Date.now();

  // The hub and the live-order pill (CX3): this browser follows the order
  // until it closes (or a day passes); its business joins "Your places".
  $effect(() => {
    const o = order;
    if (!o?.business) return;
    liveOrders.track(o, token);
    rememberGuestPlace(browserStorage(), {
      slug: o.business.slug,
      name: o.business.name,
      logo: o.business.logo,
    });
  });

  const currency = $derived(order?.currency ?? 'INR');
  const fmt = (n: number) => money(n, currency);
  const zone = $derived(order?.business?.timezone ?? 'Asia/Kolkata');
  const collect = $derived(!!order && readyToCollect(order));
  // Delivery orders put the drop-area map beside the sheet on desktop; every
  // other order is one centred column (brief §5.1, as the waitlist tracker).
  const hasMap = $derived(order?.orderType === 'delivery' && !!order.deliveryArea);
  // MAP-5: the rider's live part (route, ETA summary, a polite live region),
  // fed by this page's poll; paused while the tab is hidden.
  const tracking = new DeliveryTracking({ token: mapboxSetup()?.token ?? null });
  $effect(() => {
    const view = order ? trackingView(order) : null;
    // The update reads and writes the tracker's own state: only `order` drives this.
    untrack(() => tracking.update(view));
  });
  onMount(() => tracking.watchVisibility());
  /** A table-QR order: paid at the end, its own steps and pay section. */
  const tableQr = $derived(!!order && isTableQrOrder(order));
  // Call staff from a table-QR order's tracker (restroiq-gaps-brief §2.5):
  // the tracking token says which table. Built once the order is known.
  let calls = $state<GuestCallsState | null>(null);
  $effect(() => {
    const o = order;
    if (calls || !o || !isTableQrOrder(o) || o.isTerminal || !o.business?.slug) return;
    const next = new GuestCallsState(o.business.slug, { trackingToken: token }, null);
    calls = next;
    void next.refresh();
  });
  $effect(() => {
    if (calls && calls.live.length > 0) return calls.watch();
  });

  /** The menu this QR order came from (set by checkout), for "Order more". */
  let menuHref = $state<string | null>(null);

  // ── The ready alert (D13): vibrate, title and live region always; the
  // chime only once the guest tapped "Alert me" (the tap unlocks audio).
  let alertOn = $state(false);
  let soundState = $state<SoundState>('blocked');
  const sounds = createAlertSounds({ isMuted: () => !alertOn });

  async function toggleAlert() {
    if (alertOn) {
      alertOn = false;
      return;
    }
    soundState = await sounds.unlock();
    alertOn = soundState === 'ready';
  }

  function readyMoment(next: TrackedOrder) {
    announce = m.store_track_ready_announce();
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {
      // Not allowed here (iOS, a hidden tab): the title and live region still say it.
    }
    sounds.play('hallReady', `ready:${next.id}:${next.readyAt ?? ''}`);
  }

  async function refresh() {
    try {
      const next = await fetchTrackedOrder(storeClient(), token);
      if (next.status !== lastStatus) {
        const wasReady = readyToCollect({
          status: lastStatus,
          orderType: next.orderType,
          balanceDue: next.balanceDue,
        });
        lastStatus = next.status;
        announce = statusHeadline(next);
        if (readyToCollect(next) && !wasReady) readyMoment(next);
      }
      order = next;
      failed = false;
      updatedAt = Date.now();
    } catch (err) {
      const closed = trackingExpiredOf(err);
      if (closed) {
        expired = closed;
        order = null;
        return;
      }
      failed = true;
    }
  }

  onMount(() => {
    online = navigator.onLine;
    try {
      menuHref = sessionStorage.getItem(`qr-menu:${token}`);
    } catch {
      // Storage blocked (private mode): no "Order more" link, nothing else changes.
    }
    soundState = sounds.state;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      clearTimeout(timer);
      if (expired || (!order && data.missing)) return;
      const ms = pollIntervalMs(order, confirmingSince, Date.now(), document.hidden);
      if (ms === null) return;
      timer = setTimeout(async () => {
        await refresh();
        tick();
      }, ms);
    };
    // Back in view: fetch now. Hidden: keep a slow poll until ready (D12).
    const onVisible = () => {
      if (!document.hidden) void refresh().then(tick);
      else tick();
    };
    const onOnline = () => {
      online = true;
      void refresh().then(tick);
    };
    const onOffline = () => {
      online = false;
    };
    const clock = setInterval(() => (now = Date.now()), 5_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (!data.order && !data.missing && !data.expired) void refresh();
    tick();
    return () => {
      clearTimeout(timer);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  });

  // Steps for the dark sheet (U01): placed → cooking → on the way → done.
  type Step = { id: string; label: string; icon: IconName; state: 'done' | 'current' | 'upcoming' };
  const QR_STEP_ICONS: Record<QrStepId, IconName> = {
    sent: 'order-placed',
    accepted: 'approval',
    preparing: 'cooking',
    served: 'served',
  };
  const steps = $derived.by((): Step[] => {
    if (!order) return [];
    if (isTableQrOrder(order)) {
      return qrTrackerSteps(order).map((s) => ({ ...s, icon: QR_STEP_ICONS[s.id] }));
    }
    if (order.orderType === 'delivery' && order.status !== 'cancelled') {
      const words: Record<DeliveryStepId, { label: string; icon: IconName }> = {
        placed: { label: m.store_track_step_placed(), icon: 'order-placed' },
        preparing: { label: m.store_track_step_cooking(), icon: 'cooking' },
        picked_up: { label: m.store_track_step_rider_picked(), icon: 'delivery' },
        on_the_way: { label: m.store_track_step_on_the_way(), icon: 'on-the-way' },
        delivered: { label: m.store_track_step_delivered(), icon: 'check-circle' },
      };
      return deliverySteps({ orderStatus: order.status, deliveryStatus: order.deliveryStatus }).map((s) => ({
        id: s.id,
        state: s.state,
        ...words[s.id],
      }));
    }
    const flow = trackerSteps(order);
    const at = (ids: string[]) => {
      const s = flow.filter((f) => ids.includes(f.id));
      if (s.some((x) => x.state === 'current')) return 'current' as const;
      if (s.length && s.every((x) => x.state === 'done')) return 'done' as const;
      return 'upcoming' as const;
    };
    const third: { label: string; icon: IconName } =
      order.orderType === 'delivery'
        ? { label: m.store_track_step_on_the_way(), icon: 'on-the-way' }
        : order.orderType === 'dine_in'
          ? { label: m.store_track_step_served(), icon: 'served' }
          : { label: m.store_track_step_ready(), icon: 'takeaway' };
    return [
      {
        id: 'placed',
        label: m.store_track_step_placed(),
        icon: 'order-placed',
        state: at(['pending_approval', 'active']),
      },
      {
        id: 'cooking',
        label: m.store_track_step_cooking(),
        icon: 'cooking',
        state: at(['preparing']),
      },
      { id: 'third', ...third, state: at(['ready', 'serving']) },
      {
        id: 'done',
        label: m.store_track_step_done(),
        icon: 'check-circle',
        state: at(['completed']),
      },
    ];
  });

  const confirming = $derived(confirmingSince !== null && stillConfirming(order));
  const pay = $derived(order ? paymentLine(order, fmt) : null);
  const billTotal = $derived(order ? fmt(order.pricing.total) : '');
  // CX4 (plan §4.11): a delivery's arrival as the server's window
  // ("Arriving 8:10–8:25 pm"); counter and dine-in orders keep "Ready by …"
  // from `estimatedReadyAt` (statusDetail).
  const eta = $derived.by(() => {
    if (!order || order.isTerminal || order.orderType !== 'delivery' || !order.deliveryEta) return null;
    return trackerWindow(order.deliveryEta, zone);
  });
  const expiresIn = $derived.by(() => {
    if (!order?.expiresAt || order.isTerminal || isTableQrOrder(order)) return null;
    const mins = Math.max(0, Math.round((Date.parse(order.expiresAt) - Date.now()) / 60_000));
    return mins;
  });
  // "Alert me" is offered while a counter order is still being made.
  const cooking = $derived(
    !!order &&
      isCounterOrder(order) &&
      ['pending_approval', 'active', 'preparing'].includes(order.status),
  );
  // Asked when it's relevant: for a collected order, before the bill.
  const feedbackFirst = $derived(!!order && isCounterOrder(order) && order.status === 'completed');

  // ── Actions ──
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  let cancelOpen = $state(false);
  let reportOpen = $state(false);
  let reportMethod = $state('upi');
  let reportRef = $state('');

  // Table QR: Pay by UPI (WEB-QR-02). The QR and the intent link are drawn
  // for the order's balance on the server; nothing changes here until staff
  // record the payment ("The restaurant will mark it paid").
  const payOpen = $derived(!!order && qrPayOpen(order));
  let upi = $state<{ dataUrl: string; upiUrl: string | null; amount: number } | null>(null);
  let upiBusy = $state(false);
  let upiError = $state<string | null>(null);
  async function showUpi() {
    if (!order?.business) return;
    upiBusy = true;
    upiError = null;
    try {
      // The server draws it for the balance due now; remember which one.
      const balance = order.balanceDue;
      const r = await fetchUpiQr(storeClient(), order.business.slug, token);
      upi = { ...r, amount: r.amount > 0 ? r.amount : balance };
      if (!upi.dataUrl && !upi.upiUrl) upiError = m.store_track_upi_unavailable();
    } catch (err) {
      upi = null;
      upiError =
        err instanceof ApiError && err.status > 0 && err.status < 500
          ? toPresentedError(err).message
          : m.store_track_upi_unavailable();
    } finally {
      upiBusy = false;
    }
  }
  // A QR drawn for an older balance is never left on screen.
  $effect(() => {
    if (upi && order && (!payOpen || Math.abs(upi.amount - order.balanceDue) > 0.005)) upi = null;
  });

  async function payNow() {
    if (!order) return;
    busy = true;
    actionError = null;
    try {
      const url = await startDodoCheckout(
        storeClient(),
        token,
        `${window.location.origin}${storePath(`${trackerPath(token)}?return=dodo`)}`,
      );
      if (url) window.location.assign(url);
      else actionError = m.store_track_online_unavailable();
    } catch (err) {
      actionError =
        err instanceof ApiError && err.code === 'PAYMENTS_UNAVAILABLE'
          ? m.store_track_online_off()
          : m.store_track_pay_not_started();
    } finally {
      busy = false;
    }
  }

  async function cancel() {
    busy = true;
    actionError = null;
    try {
      order = await cancelTrackedOrder(storeClient(), token);
      announce = statusHeadline(order);
    } catch (err) {
      actionError =
        err instanceof ApiError ? toPresentedError(err).message : m.store_track_cancel_failed();
      await refresh();
    } finally {
      busy = false;
      cancelOpen = false;
    }
  }

  async function report() {
    if (!order) return;
    const parsed = selfReportSchema.safeParse({
      method: reportMethod,
      transactionReference: reportRef || undefined,
    });
    if (!parsed.success) return;
    busy = true;
    actionError = null;
    try {
      await reportPayment(storeClient(), token, { amount: order.balanceDue, ...parsed.data });
      reportOpen = false;
      await refresh();
    } catch (err) {
      const closed = trackingExpiredOf(err);
      if (closed) {
        reportOpen = false;
        expired = closed;
        order = null;
        return;
      }
      actionError =
        err instanceof ApiError ? toPresentedError(err).message : m.store_track_send_failed();
    } finally {
      busy = false;
    }
  }

  // ── Review (CX9, consumer-pages-plan v2 §7.1) ──
  // The post-order sheet behind the tracking token: stars → dishes → the
  // delivery (delivery orders) → who sees it → thanks + the Google link.
  // It opens by itself once per order on this device when the order is
  // done; the stars on the page open it any time. No gating: nothing here
  // depends on the rating.
  let review = $state<TrackerReviewState | null>(null);
  let reviewLoading = false;
  let sheetOpen = $state(false);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let reviewError = $state<string | null>(null);
  let pickedStars = $state(0);
  let sheetStart = $state<ReviewSheetStart>({ rating: 0, text: '', visibility: 'private', displayName: '' });
  const wantsReview = page.url.searchParams.get('review') === '1';
  /** The sheet opened by itself on this visit (never twice). */
  let autoAsked = false;

  async function loadReview() {
    if (reviewLoading) return;
    reviewLoading = true;
    try {
      review = await fetchTrackerReview(storeClient(), token);
    } catch {
      review = null;
    } finally {
      reviewLoading = false;
    }
  }
  // Read once the order can be (or was) reviewed, and again when it becomes reviewable.
  $effect(() => {
    if (order && (order.canReview || order.feedbackSubmitted) && !review) void loadReview();
  });
  // The order is done: ask once (dismissible), or when the link says so (`?review=1`).
  $effect(() => {
    if (!review || review.review || !review.canReview || sheetOpen || autoAsked) return;
    const done = order?.status === 'completed' || order?.deliveryStatus === 'delivered';
    if (!order) return;
    if (wantsReview || (done && !reviewAskedFor(browserStorage(), order.id))) {
      markReviewAskedFor(browserStorage(), order.id);
      autoAsked = true;
      openSheet(0);
    }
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
  // The sheet closed without sending: the page's stars go back to empty.
  $effect(() => {
    if (!sheetOpen) pickedStars = 0;
  });

  async function sendReview(v: ReviewSheetValue): Promise<{ googleReviewUrl: string | null }> {
    try {
      const r = await submitTrackerReview(storeClient(), token, {
        rating: v.rating,
        text: v.text,
        visibility: v.visibility,
        displayName: v.displayName,
        dishes: v.dishes,
        ...(v.delivery && { delivery: v.delivery }),
      });
      if (order) markReviewAskedFor(browserStorage(), order.id);
      review = review ? { ...review, review: r.review } : review;
      void loadReview();
      return { googleReviewUrl: r.googleReviewUrl };
    } catch (err) {
      const closed = trackingExpiredOf(err);
      if (closed) {
        sheetOpen = false;
        expired = closed;
        order = null;
      }
      throw err;
    }
  }

  async function removeReview() {
    deleting = true;
    reviewError = null;
    try {
      await deleteTrackerReview(storeClient(), token);
      deleteOpen = false;
      review = null;
      await loadReview();
    } catch (err) {
      reviewError = err instanceof ApiError ? toPresentedError(err).message : m.store_review_delete_failed();
    } finally {
      deleting = false;
    }
  }
  const reviewErrorOf = (err: unknown) =>
    err instanceof ApiError && err.status > 0 && err.status < 500
      ? toPresentedError(err).message
      : m.store_review_send_failed();

  // The tracker is the order's detail page (CX4): "Order again" needs to
  // know whether the guest is signed in (their order comes back with a diff).
  onMount(() => {
    if (!customer.resolved) void loadCustomer();
  });

  /**
   * "Order again" (CX4): signed in, this order's lines come back on the
   * ordering page (`?reorder=`, re-priced, with a diff when anything
   * changed; the API checks the order is the account's); signed out, the
   * ordering page.
   */
  const orderAgainHref = $derived.by(() => {
    if (!order?.business) return null;
    const base = `/order-online/${order.business.slug}`;
    return storePath(customer.user ? `${base}/order?reorder=${encodeURIComponent(order.id)}` : base);
  });

  /** The printable receipt / tax invoice (CX4). Not before the restaurant accepted it. */
  const receiptHref = $derived(
    order && order.status !== 'pending_approval' ? storePath(receiptPath(token)) : null,
  );
</script>

<svelte:head>
  <title
    >{expired
      ? expired.name
        ? m.store_track_closed_title_named({ name: expired.name })
        : m.store_track_closed_title()
      : trackerTitle(order)}</title
  >
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<p class="sr-only" aria-live="polite">{announce}</p>

{#snippet feedbackSection()}
  {#if review?.review}
    {@const own = review.review}
    {@const bizName = order?.business?.name ?? ''}
    <section class="py-5" aria-labelledby="rv-title" data-testid="tracker-review">
      <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="rv-title" class="text-base font-semibold">{m.store_review_yours()}</h2>
        <span class="text-xs text-muted-foreground" data-testid="tracker-review-visibility">
          {own.visibility === 'public' ? m.store_review_is_public() : m.store_review_is_private({ business: bizName })}
        </span>
      </div>
      <Stars rating={own.rating} class="mt-2" />
      {#if own.text}<p class="mt-2 text-[0.9375rem] leading-6 break-words whitespace-pre-line">{own.text}</p>{/if}
      {#if own.held}
        <p class="mt-2 text-sm text-muted-foreground" data-testid="review-held">
          {m.store_review_held_note({ business: bizName })}
        </p>
      {:else if own.hidden}
        <p class="mt-2 text-sm text-muted-foreground">{m.store_review_hidden_note({ business: bizName })}</p>
      {/if}
      {#if own.reply}
        <div class="mt-3 border-l-2 border-border pl-3">
          <p class="text-xs font-medium text-muted-foreground">{m.store_reviews_reply_from({ business: bizName })}</p>
          <p class="mt-1 text-sm leading-6 break-words whitespace-pre-line">{own.reply}</p>
        </div>
      {/if}
      {#if review.canReview}
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outline"
            class="rounded-full"
            disabled={!online}
            onclick={() => openSheet(0)}
            data-testid="tracker-review-edit">{m.store_review_edit()}</Button
          >
          <Button
            variant="destructive-ghost"
            class="rounded-full"
            disabled={!online}
            onclick={() => {
              reviewError = null;
              deleteOpen = true;
            }}
            data-testid="tracker-review-delete">{m.store_review_delete()}</Button
          >
        </div>
      {/if}
    </section>
  {:else if review?.canReview}
    <section class="py-5" aria-labelledby="fb-title" data-testid="tracker-rate">
      <h2 id="fb-title" class="text-base font-semibold">{m.store_track_how_was_it()}</h2>
      <p class="mt-1 text-sm text-muted-foreground">{m.store_review_tap_stars()}</p>
      <StarRating
        class="mt-2 -ml-1.5"
        aria-labelledby="fb-title"
        bind:value={pickedStars}
        disabled={!online}
        onCommit={(n) => openSheet(n)}
      />
    </section>
  {/if}
{/snippet}

{#if expired}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      <EmptyState
        icon="history"
        title={m.store_track_closed()}
        description={m.store_track_closed_body({
          name: expired.name || m.store_track_the_restaurant(),
        })}
        level={2}
      >
        {#snippet actions()}
          {#if expired?.slug}
            <Button
              variant="outline"
              class="rounded-full"
              href={storePath(`/order-online/${expired.slug}`)}
              >{m.store_account_order_again()}</Button
            >
          {/if}
        {/snippet}
      </EmptyState>
    </div>
  </main>
{:else if !order}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      {#if data.missing}
        <EmptyState
          icon="not-found"
          title={m.store_track_not_found()}
          description={m.store_track_not_found_body()}
          level={2}
        >
          {#snippet actions()}<HubLink />{/snippet}
        </EmptyState>
      {:else if data.unavailable}
        <EmptyState
          icon="suspend"
          title={m.store_track_unavailable()}
          description={m.store_track_unavailable_body()}
          level={2}
        />
      {:else}
        <ErrorState
          title={m.store_track_load_failed()}
          message={m.store_check_connection()}
          onRetry={refresh}
          level={2}
        />
      {/if}
    </div>
  </main>
{:else}
  <div
    class={cn(
      'min-h-dvh bg-background',
      hasMap ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_28rem]' : 'lg:py-12',
    )}
  >
    {#if hasMap && order.deliveryArea}
      <!-- CX7 (plan §6.1, U01): drop area, outlet, and the rider only while the API shares it. -->
      <div class="relative h-[44dvh] lg:sticky lg:top-0 lg:order-1 lg:h-dvh" data-testid="tracker-map">
        <TrackerMap
          area={order.deliveryArea}
          outlet={order.outlet}
          rider={tracking.view?.rider ?? null}
          path={tracking.path}
          summary={tracking.summary}
          class="h-[44dvh] lg:h-dvh"
        />
        <p class="sr-only" role="status" aria-live="polite" data-testid="tracker-live-region">{tracking.announcement}</p>
        {#if tracking.view?.phase === 'on_the_way' && tracking.view.rider}
          <!-- MAP-5: the ETA line ("Arriving in about 8 minutes · rider 1.2 km away"); the live region below says it politely. -->
          <p
            class="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-16 left-3 z-[600] flex w-fit max-w-[calc(100%-5rem)] items-center gap-2 rounded-2xl bg-background/95 px-3 py-1.5 text-sm font-medium text-pretty shadow-md"
            data-testid="rider-live"
          >
            <span class="size-2 shrink-0 rounded-full bg-success motion-safe:animate-pulse" aria-hidden="true"></span>
            {tracking.summary ?? m.store_track_rider_live()}
          </p>
        {:else if tracking.view?.phase === 'arriving'}
          <!-- CX8: near the drop pin the API stops sending the rider's point. -->
          <p
            class="absolute top-[max(0.75rem,env(safe-area-inset-top))] left-3 z-[600] flex items-center gap-2 rounded-full bg-background/95 px-3 py-1.5 text-sm font-medium shadow-md"
            data-testid="rider-arriving"
          >
            <span class="size-2 rounded-full bg-success" aria-hidden="true"></span>
            {m.store_track_rider_arriving()}
          </p>
        {/if}
      </div>
    {/if}

    <main
      class={cn(
        'relative z-10 flex flex-col',
        hasMap
          ? '-mt-8 lg:order-2 lg:mt-0 lg:min-h-dvh lg:border-l lg:border-border'
          : 'lg:mx-auto lg:w-full lg:max-w-[30rem]',
      )}
    >
      <section
        class={cn(
          'rounded-t-[2rem] bg-foreground px-6 pt-7 pb-7 text-background dark:bg-muted dark:text-foreground',
          hasMap ? 'lg:rounded-none' : 'lg:rounded-[2rem]',
        )}
        aria-labelledby="status-title"
      >
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm text-background/70 dark:text-muted-foreground">
            {order.tableNumber
              ? m.store_track_business_table({
                  name: order.business?.name ?? m.store_track_your_order(),
                  table: order.tableNumber,
                })
              : (order.business?.name ?? m.store_track_your_order())}
          </p>
          <span class="flex shrink-0 items-center gap-2">
            {#if calls && tableQr && !order.isTerminal}
              <CallStaffButton
                {calls}
                where={order.tableNumber
                  ? m.store_track_table({ table: order.tableNumber })
                  : m.store_track_your_table()}
              />
            {/if}
            {#if order.business?.logo}
              <Img
                image={cloudImage(order.business.logo, 'logo')}
                loading="eager"
                class="size-9 rounded-xl object-cover"
              />
            {/if}
          </span>
        </div>

        {#if collect && !confirming}
          <!-- The ready moment (brief §5.1.2): the number the counter calls, large. -->
          <div class="mt-5 flex flex-col items-center text-center" data-ready-moment>
            <p class="text-sm text-background/70 dark:text-muted-foreground">
              {m.store_track_your_number()}
            </p>
            <p
              class="ready-disc mt-3 inline-flex h-40 min-w-40 items-center justify-center rounded-full bg-primary px-8 text-[6rem] leading-none font-bold tracking-[-0.03em] text-primary-foreground tabular-nums ring-4 ring-background/70 dark:ring-0"
            >
              <span class="sr-only">{m.store_track_order_word()}&nbsp;</span>{order.callNumber}
            </p>
            <h1
              id="status-title"
              class="mt-6 font-heading text-[1.5rem] leading-8 font-semibold tracking-[-0.01em] text-balance"
            >
              {statusHeadline(order)}
            </h1>
            <p
              class="mt-1 max-w-[22rem] text-sm text-pretty text-background/70 dark:text-muted-foreground"
            >
              {statusDetail(order)}
            </p>
          </div>
        {:else}
          <p class="mt-3 flex items-baseline gap-2">
            <span class="text-sm text-background/70 dark:text-muted-foreground"
              >{m.store_track_order_word()}</span
            >
            <span class="text-[2rem] leading-9 font-bold tracking-[-0.02em] tabular-nums"
              >{order.callNumber}</span
            >
          </p>
          <h1
            id="status-title"
            class="mt-1 font-heading text-[1.5rem] leading-8 font-semibold tracking-[-0.01em] text-pretty"
          >
            {confirming ? m.store_track_confirming() : statusHeadline(order)}
          </h1>
          <p class="mt-1 text-sm text-background/70 dark:text-muted-foreground">
            {#if confirming}
              {m.store_track_confirming_body()}
            {:else if eta}
              {m.store_track_eta_window({ window: eta })}
            {:else if order.refund}
              <!-- CX4: not "contact the restaurant" once it recorded the refund. -->
              {m.store_track_refund_on_way()}
            {:else}
              {statusDetail(order)}
            {/if}
          </p>
        {/if}

        {#if order.status !== 'cancelled'}
          <ol class="mt-6 flex items-center" aria-label={m.store_track_progress()}>
            {#each steps as s, i (s.id)}
              <li
                class="flex items-center"
                class:flex-1={i < steps.length - 1}
                aria-current={s.state === 'current' ? 'step' : undefined}
              >
                <span
                  class={cn(
                    'flex size-11 shrink-0 items-center justify-center rounded-full',
                    // The brand colour is too close to the light sheet for a
                    // state cue (WCAG 1.4.11): done steps read in the sheet's
                    // ink there, and the current disc gets an edge.
                    s.state === 'current' &&
                      'bg-primary text-primary-foreground ring-2 ring-background dark:ring-0',
                    s.state === 'done' && 'text-background dark:text-primary',
                    s.state === 'upcoming' && 'text-background/40 dark:text-muted-foreground',
                  )}
                >
                  <Icon
                    name={s.icon}
                    variant={s.state === 'upcoming' ? 'linear' : 'duotone'}
                    size={24}
                  />
                  <span class="sr-only"
                    >{s.state === 'done'
                      ? m.store_track_step_state_done({ step: s.label })
                      : s.state === 'current'
                        ? m.store_track_step_state_now({ step: s.label })
                        : m.store_track_step_state_next({ step: s.label })}</span
                  >
                </span>
                {#if i < steps.length - 1}
                  <span
                    class={cn(
                      'mx-1 h-0 flex-1 border-t-2 border-dotted',
                      s.state === 'done'
                        ? 'border-background dark:border-primary'
                        : 'border-background/30 dark:border-muted-foreground/50',
                    )}
                    aria-hidden="true"
                  ></span>
                {/if}
              </li>
            {/each}
          </ol>
          <div
            class="mt-2 flex justify-between text-xs text-background/60 dark:text-muted-foreground"
            aria-hidden="true"
          >
            {#each steps as s (s.id)}<span class="flex w-11 justify-center whitespace-nowrap"
                >{s.label}</span
              >{/each}
          </div>
        {/if}
        {#if order.orderType === 'delivery' && order.courier}
          <!-- CX7 (U01): the rider, with a call button, inside the dark sheet. -->
          <div class="mt-6 flex items-center gap-3 border-t border-background/15 pt-5 dark:border-border" data-testid="tracker-rider">
            <span class="flex size-11 shrink-0 items-center justify-center rounded-full bg-background/10 dark:bg-background"
              ><Icon name="on-the-way" variant="duotone" size={24} /></span
            >
            <div class="min-w-0 flex-1">
              <p class="truncate font-semibold">{order.courier.name || m.store_track_rider()}</p>
              <p class="text-sm text-background/70 dark:text-muted-foreground">
                {order.deliveryStatus === 'in_transit'
                  ? m.store_track_rider_on_way()
                  : order.deliveryStatus === 'picked_up'
                    ? m.store_track_rider_picked_up()
                    : m.store_track_rider_assigned()}
              </p>
            </div>
            {#if order.courier.phone}
              <Button
                variant="secondary"
                class="size-12 shrink-0 rounded-full p-0"
                href={`tel:${order.courier.phone}`}
                aria-label={m.store_track_call_rider({ name: order.courier.name || m.store_track_rider() })}
              >
                <Icon name="phone" size={20} />
              </Button>
            {/if}
          </div>
        {/if}
        {#if updatedAt !== null && !order.isTerminal}
          <p class="mt-5 text-xs text-background/60 tabular-nums dark:text-muted-foreground">
            {m.store_track_updated({ time: trackerClock(new Date(updatedAt).toISOString(), zone) })}
          </p>
        {/if}
      </section>

      <div class="flex flex-1 flex-col divide-y divide-border px-6 pb-16">
        {#if calls && tableQr && !order.isTerminal && calls.live.length > 0}
          <div class="py-5">
            <CallStrip {calls} payHref={() => '#pay'} class="mb-0" />
          </div>
        {/if}
        {#if !online}
          <div class="py-5">
            <Alert tone="warning" title={m.store_track_offline()}
              >{m.store_track_offline_body()}</Alert
            >
          </div>
        {:else if stale && !order.isTerminal}
          <p class="py-3 text-sm text-muted-foreground" role="status">
            {m.store_track_stale()}
          </p>
        {/if}
        {#if justPlaced && order.status === 'pending_approval'}
          <div class="py-5">
            <Alert tone="success" title={m.store_track_order_sent()}>
              {tableQr ? m.store_track_sent_table() : m.store_track_sent_online()}
            </Alert>
          </div>
        {/if}
        {#if paymentFailed}
          <div class="py-5">
            <Alert tone="warning" title={m.store_track_pay_failed()}
              >{m.store_track_pay_failed_body()}</Alert
            >
          </div>
        {/if}
        {#if order.refund}
          {@const r = order.refund}
          {@const who = order.business?.name ?? m.store_track_the_restaurant()}
          <!-- CX4 (plan §4.14): money going back, once the restaurant recorded the refund. -->
          <div class="py-5" data-testid="tracker-refund">
            <Alert
              tone={r.completed ? 'success' : 'info'}
              title={r.completed
                ? m.store_track_refund_sent_title({ amount: fmt(r.amount) })
                : m.store_track_refund_started_title({ amount: fmt(r.amount) })}
            >
              {r.completed
                ? m.store_track_refund_sent_body({ name: who, date: formatDate(r.startedAt, { timeZone: zone }) })
                : m.store_track_refund_started_body({ name: who, date: formatDate(r.startedAt, { timeZone: zone }) })}
            </Alert>
          </div>
        {/if}

        {#if !order.isTerminal && !tableQr}
          <!-- CX10: "Get updates on this order" (one tap; the browser asks only then). -->
          <GuestPushPrompt {token} delivery={order.orderType === 'delivery'} signedIn={!!customer.user} />
        {/if}

        {#if cooking && soundState !== 'unsupported'}
          <section
            class="flex items-center justify-between gap-4 py-4"
            aria-label={m.store_track_alert_label()}
          >
            <p class="text-sm text-muted-foreground">
              {alertOn ? m.store_track_alert_on_body() : m.store_track_alert_off_body()}
            </p>
            <Button
              variant="outline"
              size="sm"
              class="shrink-0 rounded-full"
              aria-pressed={alertOn}
              onclick={toggleAlert}
            >
              <Icon name={alertOn ? 'sound-on' : 'bell'} size={16} />
              {alertOn ? m.store_track_alert_on() : m.store_track_alert_me()}
            </Button>
          </section>
        {/if}

        {#if order.courier && order.orderType !== 'delivery'}
          <section class="flex items-center gap-4 py-5" aria-label={m.store_track_rider()}>
            <span class="flex size-12 items-center justify-center rounded-full bg-muted"
              ><Icon name="on-the-way" size={24} /></span
            >
            <div class="min-w-0 flex-1">
              <p class="font-semibold">{order.courier.name || m.store_track_rider()}</p>
              <p class="text-sm text-muted-foreground">{m.store_track_rider()}</p>
            </div>
            {#if order.courier.phone}
              <Button
                variant="outline"
                class="size-12 rounded-full p-0"
                href={`tel:${order.courier.phone}`}
                aria-label={m.store_track_call_rider({
                  name: order.courier.name || m.store_track_rider(),
                })}
              >
                <Icon name="phone" size={20} />
              </Button>
            {/if}
          </section>
        {/if}

        {#if pay && tableQr}
          <section
            id="pay"
            class="flex scroll-mt-4 flex-col gap-4 py-5"
            aria-labelledby="pay-title"
            data-qr-pay
          >
            <div class="flex items-center justify-between gap-3">
              <h2 id="pay-title" class="text-base font-semibold">
                <RichText text={m.store_track_bill({ amount: slot('amount') })}>
                  {#snippet part()}<span class="tabular-nums">{billTotal}</span>{/snippet}
                </RichText>
              </h2>
              <span
                class={cn(
                  'rounded-full px-3 py-1 text-sm font-medium',
                  pay.tone === 'success' && 'bg-success-soft text-success-soft-foreground',
                  pay.tone === 'warning' && 'bg-warning-soft text-warning-soft-foreground',
                  pay.tone === 'muted' && 'bg-muted text-muted-foreground',
                )}
              >
                {pay.label}
              </span>
            </div>
            {#if tableBillLine(order)}
              <!-- QA P2-6: the whole table's bill, not only this order. -->
              <p class="text-sm text-muted-foreground tabular-nums" data-table-bill>
                {tableBillLine(order)}
              </p>
            {/if}
            {#if payOpen}
              {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
              {#if upi}
                <div class="flex flex-col items-center gap-3 py-2 text-center">
                  {#if upi.dataUrl}
                    <img
                      src={upi.dataUrl}
                      alt={m.store_track_upi_alt({ amount: fmt(upi.amount) })}
                      class="size-56 rounded-2xl border border-border bg-background p-3"
                    />
                  {/if}
                  <p class="max-w-[22rem] text-sm text-pretty text-muted-foreground">
                    {m.store_track_upi_scan({ amount: fmt(upi.amount) })}
                  </p>
                  {#if upi.upiUrl}
                    <Button size="touch" class="w-full rounded-full" href={upi.upiUrl}>
                      <Icon name="arrow-up-right" size={20} />
                      {m.store_track_open_upi()}
                    </Button>
                  {/if}
                </div>
              {:else if order.canPayUpi || order.canPayOnline}
                <div class="flex flex-col gap-2 sm:flex-row">
                  {#if order.canPayUpi}
                    <Button
                      size="touch"
                      class="rounded-full sm:flex-1"
                      onclick={showUpi}
                      loading={upiBusy}
                      disabled={!online}
                    >
                      <Icon name="qr" size={20} />
                      {upiBusy
                        ? m.store_track_getting_upi()
                        : m.store_track_pay_upi({ amount: fmt(order.balanceDue) })}
                    </Button>
                  {/if}
                  {#if order.canPayOnline}
                    <Button
                      size="touch"
                      variant={order.canPayUpi ? 'outline' : 'primary'}
                      class="rounded-full sm:flex-1"
                      onclick={payNow}
                      disabled={busy || !online}
                    >
                      <Icon name="card" size={20} />
                      {m.store_track_pay_online()}
                    </Button>
                  {/if}
                </div>
              {/if}
              {#if upiError}<Alert tone="destructive">{upiError}</Alert>{/if}
              <p class="text-sm text-muted-foreground">
                {order.canPayUpi || order.canPayOnline
                  ? m.store_track_or_counter()
                  : m.store_track_counter()}
              </p>
            {:else if order.status === 'pending_approval'}
              <p class="text-sm text-muted-foreground">
                {m.store_track_nothing_yet()}
              </p>
            {/if}
          </section>
        {:else if pay}
          <section class="flex flex-col gap-3 py-5" aria-labelledby="pay-title">
            <div class="flex items-center justify-between gap-3">
              <h2 id="pay-title" class="text-base font-semibold">{m.store_track_payment()}</h2>
              <span
                class={cn(
                  'rounded-full px-3 py-1 text-sm font-medium',
                  pay.tone === 'success' && 'bg-success-soft text-success-soft-foreground',
                  pay.tone === 'warning' && 'bg-warning-soft text-warning-soft-foreground',
                  pay.tone === 'muted' && 'bg-muted text-muted-foreground',
                )}
              >
                {pay.label}
              </span>
            </div>
            {#if order.payRider}
              <p class="text-sm text-muted-foreground" data-testid="tracker-pay-rider">{m.store_track_pay_rider_help()}</p>
            {/if}
            {#if expiresIn !== null && order.canPayOnline}
              <p class="text-sm text-muted-foreground">
                {m.store_track_pay_within({ minutes: expiresIn })}
              </p>
            {/if}
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            {#if !confirming && (order.canPayOnline || order.canSelfReport)}
              <div class="flex flex-wrap gap-2">
                {#if order.canPayOnline}
                  <Button
                    size="touch"
                    class="rounded-full"
                    onclick={payNow}
                    disabled={busy || !online}
                  >
                    {m.store_track_pay_amount_now({ amount: fmt(order.balanceDue) })}
                  </Button>
                {/if}
                {#if order.canSelfReport && order.paymentMethod !== 'razorpay' && order.paymentMethod !== 'dodo'}
                  <Button
                    size="touch"
                    variant="outline"
                    class="rounded-full"
                    disabled={!online}
                    onclick={() => (reportOpen = true)}
                  >
                    {m.store_track_already_paid()}
                  </Button>
                {/if}
              </div>
            {/if}
          </section>
        {/if}

        {#if feedbackFirst}{@render feedbackSection()}{/if}

        <section class="py-5" aria-labelledby="items-title">
          <div class="flex items-baseline justify-between gap-3">
            <h2 id="items-title" class="text-base font-semibold">{m.store_your_order()}</h2>
            <p class="text-xs text-muted-foreground tabular-nums">
              {m.store_track_ref({ number: order.orderNumber })}
            </p>
          </div>
          {#if receiptHref}
            <Button
              variant="outline"
              size="sm"
              class="mt-3 gap-1.5 rounded-full"
              href={receiptHref}
              data-testid="tracker-receipt"
            >
              <Icon name="receipts" size={16} />
              {order.invoice ? m.store_track_view_invoice() : m.store_track_view_receipt()}
            </Button>
          {/if}
          <ul class="mt-3 flex flex-col gap-3">
            {#each order.lines as line, i (i)}
              <li
                class={cn(
                  'flex justify-between gap-4',
                  line.cancelled && 'text-muted-foreground line-through',
                )}
              >
                <div class="min-w-0">
                  <p class="text-[0.9375rem]">
                    <span class="tabular-nums">{line.quantity} ×</span>
                    {localizedMenuName(line, i18n.locale)}
                  </p>
                  {#if line.options}<p class="text-sm text-muted-foreground">{line.options}</p>{/if}
                </div>
                <p class="shrink-0 tabular-nums">{fmt(line.totalPrice)}</p>
              </li>
            {/each}
          </ul>
          <dl class="mt-4 flex flex-col gap-1.5 border-t border-border pt-3 text-sm">
            {#if order.pricing.discountAmount > 0}
              <div class="flex justify-between text-success">
                <dt>{m.store_bill_discount()}</dt>
                <dd class="tabular-nums">−{fmt(order.pricing.discountAmount)}</dd>
              </div>
            {/if}
            {#if order.pricing.deliveryFee > 0}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{m.store_bill_delivery_fee()}</dt>
                <dd class="tabular-nums">{fmt(order.pricing.deliveryFee)}</dd>
              </div>
            {/if}
            {#if order.pricing.taxIncluded > 0}
              <!-- TAX-2: menu prices include GST; only GST on other lines is added. -->
              {#if order.pricing.taxAmount > order.pricing.taxIncluded}
                <div class="flex justify-between">
                  <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
                  <dd class="tabular-nums">
                    {fmt(order.pricing.taxAmount - order.pricing.taxIncluded)}
                  </dd>
                </div>
              {/if}
              <div class="flex justify-between text-muted-foreground">
                <dt>{m.store_bill_tax_included()}</dt>
                <dd class="tabular-nums">{fmt(order.pricing.taxIncluded)}</dd>
              </div>
            {:else}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
                <dd class="tabular-nums">{fmt(order.pricing.taxAmount)}</dd>
              </div>
            {/if}
            <div class="flex justify-between text-base font-semibold">
              <dt>{m.store_track_total()}</dt>
              <dd class="tabular-nums">{fmt(order.pricing.total)}</dd>
            </div>
          </dl>
        </section>

        {#if order.invoice}
          {@const inv = order.invoice}
          {@const dates = receiptInvoiceDates(
            { invoiceNumber: inv.number, invoicedAt: inv.invoicedAt, suppliedAt: inv.suppliedAt },
            zone,
          )}
          <!-- OFF-05a: the tax invoice (a sale taken offline is invoiced when it syncs). -->
          <section class="py-5" aria-labelledby="invoice-title" data-tax-invoice>
            <h2 id="invoice-title" class="text-base font-semibold">
              {m.store_track_tax_invoice()}
            </h2>
            <dl class="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              <dt class="text-muted-foreground">{m.store_track_invoice_no()}</dt>
              <dd class="tabular-nums">{inv.number}</dd>
              <dt class="text-muted-foreground">{m.store_track_invoice_date()}</dt>
              <dd class="tabular-nums">{dates?.invoiceDate}</dd>
              {#if dates?.supplyDate}
                <dt class="text-muted-foreground">{m.store_track_supply_date()}</dt>
                <dd class="tabular-nums">{dates.supplyDate}</dd>
              {/if}
              {#if order.business}
                <dt class="text-muted-foreground">{m.store_track_seller()}</dt>
                <dd>
                  {inv.legalName ?? order.business.name}{inv.address ? `, ${inv.address}` : ''}
                </dd>
              {/if}
              {#if inv.gstin}
                <dt class="text-muted-foreground">GSTIN</dt>
                <dd class="tabular-nums">{inv.gstin}</dd>
              {/if}
            </dl>
          </section>
        {/if}

        {#if !feedbackFirst}{@render feedbackSection()}{/if}

        <section class="flex flex-col items-start gap-1 py-5 text-sm">
          {#if order.canCancel}
            <Button
              variant="link"
              class="h-11 px-0 text-destructive"
              disabled={!online}
              onclick={() => (cancelOpen = true)}>{m.store_track_cancel_order()}</Button
            >
          {:else if !order.isTerminal}
            <p class="text-muted-foreground">{m.store_track_contact_to_change()}</p>
          {/if}
          {#if tableQr && menuHref && !order.isTerminal && order.status !== 'pending_approval'}
            <Button variant="link" class="h-11 px-0" href={menuHref}
              >{m.store_track_order_more()}</Button
            >
          {/if}
          {#if order.isTerminal && orderAgainHref && !tableQr}
            <Button
              class="mb-2 gap-2 rounded-full"
              href={orderAgainHref}
              data-testid="tracker-order-again"
            >
              <Icon name="history" size={20} />
              {m.store_account_order_again()}
            </Button>
          {/if}
          <Button variant="link" class="h-11 px-0 text-muted-foreground" onclick={refresh}
            >{m.store_track_refresh()}</Button
          >
        </section>

        {#if askAnalytics && order.business?.slug}
          <!-- The usage statistics question on the order-placed screen (PostHog plan PR 5). -->
          <section class="py-4">
            {#await import('$lib/store/GuestAnalyticsPrompt.svelte') then { default: GuestAnalyticsPrompt }}
              <GuestAnalyticsPrompt slug={order.business.slug} />
            {/await}
          </section>
        {/if}

        {#if order.business && order.storefront.social.length > 0}
          <!-- The restaurant's social links (GC2), under its own name. -->
          <section class="py-4">
            <StoreSocialLinks
              links={order.storefront.social}
              label={m.store_social_title({ name: order.business.name })}
            />
          </section>
        {/if}
      </div>
    </main>
  </div>

  <ConfirmDialog
    bind:open={cancelOpen}
    title={m.store_track_cancel_title()}
    description={m.store_track_cancel_body()}
    confirmLabel={m.store_track_cancel_order()}
    cancelLabel={m.store_account_keep_it()}
    tone="destructive"
    {busy}
    onConfirm={cancel}
  />

  {#if review && order.business}
    <ReviewSheet
      bind:open={sheetOpen}
      business={order.business.name}
      start={sheetStart}
      dishes={review.dishes.map((d) => ({
        menuItemId: d.menuItemId,
        name: localizedMenuName(d, i18n.locale),
        thumbs: d.thumbs ?? null,
      }))}
      deliveryAsked={review.delivery.asked}
      deliverySubmitted={review.delivery.submitted}
      editing={!!review.review}
      noticeHref={storePath(`/privacy/${order.business.slug}#reviews`)}
      onSubmit={sendReview}
      errorOf={reviewErrorOf}
      {online}
    />
    <ConfirmDialog
      bind:open={deleteOpen}
      title={m.store_review_delete_title()}
      description={m.store_review_delete_body()}
      confirmLabel={m.store_review_delete()}
      cancelLabel={m.store_review_keep()}
      tone="destructive"
      busy={deleting}
      onConfirm={removeReview}
    >
      {#if reviewError}<Alert tone="destructive">{reviewError}</Alert>{/if}
    </ConfirmDialog>
  {/if}

  <Sheet.Root bind:open={reportOpen}>
    <Sheet.Content
      side="bottom"
      class="rounded-t-[1.75rem] px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:w-[min(28rem,calc(100%-3rem))] md:-translate-x-1/2"
    >
      <Sheet.Header class="text-left">
        <Sheet.Title class="text-xl font-semibold">{m.store_track_report_title()}</Sheet.Title>
        <Sheet.Description
          >{m.store_track_report_body({ amount: fmt(order.balanceDue) })}</Sheet.Description
        >
      </Sheet.Header>
      <RadioGroup
        class="mt-4"
        variant="card"
        aria-label={m.store_track_report_how()}
        bind:value={reportMethod}
        options={[
          { value: 'upi', label: 'UPI' },
          { value: 'bank_transfer', label: m.store_track_bank_transfer() },
        ]}
      />
      <Field.Root class="mt-4">
        <Field.Label
          >{m.store_track_reference()}
          <span class="font-normal text-muted-foreground">{m.store_track_reference_hint()}</span
          ></Field.Label
        >
        <Input bind:value={reportRef} class="h-12 text-base" />
      </Field.Root>
      {#if actionError}<Alert tone="destructive" class="mt-3">{actionError}</Alert>{/if}
      <Button size="touch" class="mt-5 h-14 w-full rounded-full" onclick={report} disabled={busy}>
        {busy ? m.store_checkout_sending() : m.store_track_paid_button()}
      </Button>
    </Sheet.Content>
  </Sheet.Root>
{/if}

<style>
  /* The ready moment's disc scales in; with reduced motion it simply appears. */
  .ready-disc {
    animation: ready-in 420ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }
  @media (prefers-reduced-motion: reduce) {
    .ready-disc {
      animation: none;
    }
  }
  @keyframes ready-in {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }
</style>
