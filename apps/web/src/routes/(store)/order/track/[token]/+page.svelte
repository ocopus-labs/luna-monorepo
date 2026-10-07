<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import {
    Alert,
    Button,
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    RadioGroup,
    Sheet,
    Textarea,
    cn,
    type IconName,
  } from '@ocopus/ui';
  import {
    ApiError,
    cancelTrackedOrder,
    fetchTrackedOrder,
    paymentLine,
    pollIntervalMs,
    reportPayment,
    sendFeedback,
    startDodoCheckout,
    statusDetail,
    statusHeadline,
    stillConfirming,
    trackerPath,
    trackerSteps,
    type TrackedOrder,
  } from '@ocopus/client-core';
  import { selfReportSchema } from '@ocopus/validation';
  import LocationPicker from '$lib/store/LocationPicker.svelte';
  import { money, storeClient } from '$lib/store/customer.svelte';
  import type { PageData } from './$types';

  /**
   * The order tracker (PRD 06 §5.9, design U01): delivery orders get a map of
   * the drop area on top; everyone gets the dark status sheet with the four
   * icon steps, then payment (Pay now, I've already paid), the order, cancel
   * while it's allowed, and feedback once it's done. Polls uncached every
   * 10 s (3 s for 2 min after a gateway return), paused while hidden, stopped
   * at a terminal state (ONL-FR-46).
   */
  let { data }: { data: PageData } = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let order = $state<TrackedOrder | null>(data.order);
  let stale = $state(false);
  let confirmingSince = $state<number | null>(null);
  // svelte-ignore state_referenced_locally
  let lastStatus = $state<string>(data.order?.status ?? '');
  let announce = $state('');

  const returned = page.url.searchParams.get('return');
  const justPlaced = page.url.searchParams.has('placed') || page.url.searchParams.has('paid');
  const paymentFailed = page.url.searchParams.get('payment') === 'failed';
  if (returned) confirmingSince = Date.now();

  const currency = $derived(order?.currency ?? 'INR');
  const fmt = (n: number) => money(n, currency);

  async function refresh() {
    try {
      const next = await fetchTrackedOrder(storeClient(), token);
      if (next.status !== lastStatus) {
        lastStatus = next.status;
        announce = statusHeadline(next);
      }
      order = next;
      stale = false;
    } catch {
      stale = true;
    }
  }

  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      clearTimeout(timer);
      const ms = pollIntervalMs(order, confirmingSince);
      if (ms === null || document.hidden) return;
      timer = setTimeout(async () => {
        await refresh();
        tick();
      }, ms);
    };
    const onVisible = () => {
      if (!document.hidden) void refresh().then(tick);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    if (!data.order && !data.missing) void refresh();
    tick();
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  });

  // Steps for the dark sheet (U01): placed → cooking → on the way → done.
  type Step = { id: string; label: string; icon: IconName; state: 'done' | 'current' | 'upcoming' };
  const steps = $derived.by((): Step[] => {
    if (!order) return [];
    const flow = trackerSteps(order);
    const at = (ids: string[]) => {
      const s = flow.filter((f) => ids.includes(f.id));
      if (s.some((x) => x.state === 'current')) return 'current' as const;
      if (s.length && s.every((x) => x.state === 'done')) return 'done' as const;
      return 'upcoming' as const;
    };
    const third: { label: string; icon: IconName } =
      order.orderType === 'delivery'
        ? { label: 'On the way', icon: 'on-the-way' }
        : order.orderType === 'dine_in'
          ? { label: 'Served', icon: 'served' }
          : { label: 'Ready', icon: 'takeaway' };
    return [
      { id: 'placed', label: 'Placed', icon: 'order-placed', state: at(['pending_approval', 'active']) },
      { id: 'cooking', label: 'Cooking', icon: 'cooking', state: at(['preparing']) },
      { id: 'third', ...third, state: at(['ready', 'serving']) },
      { id: 'done', label: 'Done', icon: 'check-circle', state: at(['completed']) },
    ];
  });

  const confirming = $derived(confirmingSince !== null && stillConfirming(order));
  const pay = $derived(order ? paymentLine(order, fmt) : null);
  const eta = $derived.by(() => {
    if (!order || order.isTerminal) return null;
    const mins = order.deliveryEstimatedMinutes;
    if (!mins) return null;
    const at = new Date(new Date(order.createdAt).getTime() + mins * 60_000);
    return at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  });
  const expiresIn = $derived.by(() => {
    if (!order?.expiresAt || order.isTerminal) return null;
    const mins = Math.max(0, Math.round((Date.parse(order.expiresAt) - Date.now()) / 60_000));
    return mins;
  });

  // ── Actions ──
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  let cancelOpen = $state(false);
  let reportOpen = $state(false);
  let reportMethod = $state('upi');
  let reportRef = $state('');
  let rating = $state(0);
  let comment = $state('');
  let feedbackState = $state<'idle' | 'sending' | 'sent' | 'error'>('idle');

  async function payNow() {
    if (!order) return;
    busy = true;
    actionError = null;
    try {
      const url = await startDodoCheckout(
        storeClient(),
        token,
        `${window.location.origin}${trackerPath(token)}?return=dodo`,
      );
      if (url) window.location.assign(url);
      else actionError = 'Online payment isn’t available right now. Pay at the restaurant.';
    } catch (err) {
      actionError =
        err instanceof ApiError && err.code === 'PAYMENTS_UNAVAILABLE'
          ? 'Online payment isn’t available. Please contact the restaurant.'
          : 'Payment didn’t start. Try again, or pay at the restaurant.';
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
      actionError = err instanceof ApiError ? err.message : 'We couldn’t cancel the order. Try again.';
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
      actionError = err instanceof ApiError ? err.message : 'We couldn’t send that. Try again.';
    } finally {
      busy = false;
    }
  }

  async function feedback() {
    if (rating < 1) return;
    feedbackState = 'sending';
    try {
      await sendFeedback(storeClient(), token, { rating, ...(comment.trim() && { comment: comment.trim() }) });
      feedbackState = 'sent';
    } catch (err) {
      feedbackState = err instanceof ApiError && err.code === 'FEEDBACK_ALREADY_SUBMITTED' ? 'sent' : 'error';
    }
  }

  const canFeedback = $derived(
    !!order && ['ready', 'serving', 'completed'].includes(order.status) && !order.feedbackSubmitted,
  );
</script>

<svelte:head>
  <title>{order ? `Order ${order.dailyNumber ?? order.orderNumber}` : 'Your order'}{order?.business ? ` · ${order.business.name}` : ''}</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<p class="sr-only" aria-live="polite">{announce}</p>

{#if !order}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      {#if data.missing}
        <EmptyState icon="not-found" title="We couldn’t find this order" description="Check the link, or ask the restaurant." level={2} />
      {:else}
        <ErrorState title="We can’t load your order" message="Check your connection and try again." onRetry={refresh} level={2} />
      {/if}
    </div>
  </main>
{:else}
  <div class="min-h-dvh bg-background lg:grid lg:grid-cols-[minmax(0,1fr)_28rem]">
    {#if order.orderType === 'delivery' && order.deliveryArea}
      <div class="relative h-[42dvh] lg:sticky lg:top-0 lg:order-1 lg:h-dvh">
        <LocationPicker value={order.deliveryArea} onChange={() => {}} readonly class="h-[42dvh] lg:h-dvh" label="Delivery area" />
      </div>
    {/if}

    <main
      class={cn(
        'relative z-10 flex flex-col',
        order.orderType === 'delivery' && order.deliveryArea ? '-mt-8 lg:mt-0' : '',
        'lg:order-2 lg:min-h-dvh lg:border-l lg:border-border',
      )}
    >
      <section
        class="rounded-t-[2rem] bg-foreground px-6 pt-7 pb-7 text-background lg:rounded-none dark:bg-card dark:text-foreground"
        aria-labelledby="status-title"
      >
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm text-background/70 dark:text-muted-foreground">
            {order.business?.name ?? 'Your order'} · Order {order.dailyNumber ?? order.orderNumber}{order.tableNumber
              ? ` · Table ${order.tableNumber}`
              : ''}
          </p>
          {#if order.business?.logo}
            <img src={order.business.logo} alt="" class="size-9 rounded-xl object-cover" />
          {/if}
        </div>
        <h1 id="status-title" class="mt-2 text-[1.5rem] leading-8 font-semibold tracking-[-0.01em] text-pretty">
          {confirming ? 'Confirming your payment' : statusHeadline(order)}
        </h1>
        <p class="mt-1 text-sm text-background/70 dark:text-muted-foreground">
          {#if confirming}
            If money left your account, you don’t need to pay again.
          {:else if eta}
            {order.orderType === 'delivery' ? 'Estimated delivery' : 'Estimated ready'} by {eta}
          {:else}
            {statusDetail(order)}
          {/if}
        </p>

        {#if order.status !== 'cancelled'}
          <ol class="mt-6 flex items-center" aria-label="Order progress">
            {#each steps as s, i (s.id)}
              <li class="flex items-center" class:flex-1={i < steps.length - 1} aria-current={s.state === 'current' ? 'step' : undefined}>
                <span
                  class={cn(
                    'flex size-11 shrink-0 items-center justify-center rounded-full',
                    s.state === 'current' && 'bg-primary text-primary-foreground',
                    s.state === 'done' && 'text-primary',
                    s.state === 'upcoming' && 'text-background/40 dark:text-muted-foreground',
                  )}
                >
                  <Icon name={s.icon} variant={s.state === 'upcoming' ? 'linear' : 'duotone'} size={24} />
                  <span class="sr-only">{s.label}: {s.state === 'done' ? 'done' : s.state === 'current' ? 'now' : 'next'}</span>
                </span>
                {#if i < steps.length - 1}
                  <span
                    class={cn(
                      'mx-1 h-0 flex-1 border-t-2 border-dotted',
                      s.state === 'done' ? 'border-primary' : 'border-background/30 dark:border-border',
                    )}
                    aria-hidden="true"
                  ></span>
                {/if}
              </li>
            {/each}
          </ol>
          <div class="mt-2 flex justify-between text-xs text-background/60 dark:text-muted-foreground" aria-hidden="true">
            {#each steps as s (s.id)}<span class="flex w-11 justify-center whitespace-nowrap">{s.label}</span>{/each}
          </div>
        {/if}
      </section>

      <div class="flex flex-1 flex-col divide-y divide-border px-6 pb-16">
        {#if stale}
          <p class="py-3 text-sm text-muted-foreground" role="status">Can’t refresh right now. Retrying…</p>
        {/if}
        {#if justPlaced && order.status === 'pending_approval'}
          <div class="py-5"><Alert tone="success" title="Order sent">The restaurant has your order. We’ll update this page as it moves.</Alert></div>
        {/if}
        {#if paymentFailed}
          <div class="py-5"><Alert tone="warning" title="Payment didn’t start">Pay now, or pay at the restaurant.</Alert></div>
        {/if}

        {#if order.courier}
          <section class="flex items-center gap-4 py-5" aria-label="Your rider">
            <span class="flex size-12 items-center justify-center rounded-full bg-muted"><Icon name="on-the-way" size={24} /></span>
            <div class="min-w-0 flex-1">
              <p class="font-semibold">{order.courier.name}</p>
              <p class="text-sm text-muted-foreground">Your rider</p>
            </div>
            {#if order.courier.phone}
              <Button variant="outline" class="size-12 rounded-full p-0" href={`tel:${order.courier.phone}`} aria-label={`Call ${order.courier.name}`}>
                <Icon name="phone" size={20} />
              </Button>
            {/if}
          </section>
        {/if}

        {#if pay}
          <section class="flex flex-col gap-3 py-5" aria-labelledby="pay-title">
            <div class="flex items-center justify-between gap-3">
              <h2 id="pay-title" class="text-base font-semibold">Payment</h2>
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
            {#if expiresIn !== null && order.canPayOnline}
              <p class="text-sm text-muted-foreground">Pay within {expiresIn} min or the order is cancelled.</p>
            {/if}
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            {#if !confirming && (order.canPayOnline || order.canSelfReport)}
              <div class="flex flex-wrap gap-2">
                {#if order.canPayOnline}
                  <Button size="touch" class="rounded-full" onclick={payNow} disabled={busy}>
                    Pay {fmt(order.balanceDue)} now
                  </Button>
                {/if}
                {#if order.canSelfReport && order.paymentMethod !== 'razorpay' && order.paymentMethod !== 'dodo'}
                  <Button size="touch" variant="outline" class="rounded-full" onclick={() => (reportOpen = true)}>
                    I’ve already paid
                  </Button>
                {/if}
              </div>
            {/if}
          </section>
        {/if}

        <section class="py-5" aria-labelledby="items-title">
          <h2 id="items-title" class="text-base font-semibold">Your order</h2>
          <ul class="mt-3 flex flex-col gap-3">
            {#each order.lines as line, i (i)}
              <li class={cn('flex justify-between gap-4', line.cancelled && 'text-muted-foreground line-through')}>
                <div class="min-w-0">
                  <p class="text-[0.9375rem]"><span class="tabular-nums">{line.quantity} ×</span> {line.name}</p>
                  {#if line.options}<p class="text-sm text-muted-foreground">{line.options}</p>{/if}
                </div>
                <p class="shrink-0 tabular-nums">{fmt(line.totalPrice)}</p>
              </li>
            {/each}
          </ul>
          <dl class="mt-4 flex flex-col gap-1.5 border-t border-border pt-3 text-sm">
            {#if order.pricing.discountAmount > 0}
              <div class="flex justify-between text-success"><dt>Discount</dt><dd class="tabular-nums">−{fmt(order.pricing.discountAmount)}</dd></div>
            {/if}
            {#if order.pricing.deliveryFee > 0}
              <div class="flex justify-between"><dt class="text-muted-foreground">Delivery fee</dt><dd class="tabular-nums">{fmt(order.pricing.deliveryFee)}</dd></div>
            {/if}
            <div class="flex justify-between"><dt class="text-muted-foreground">GST and taxes</dt><dd class="tabular-nums">{fmt(order.pricing.taxAmount)}</dd></div>
            <div class="flex justify-between text-base font-semibold"><dt>Total</dt><dd class="tabular-nums">{fmt(order.pricing.total)}</dd></div>
          </dl>
        </section>

        {#if canFeedback}
          <section class="py-5" aria-labelledby="fb-title">
            <h2 id="fb-title" class="text-base font-semibold">How was it?</h2>
            {#if feedbackState === 'sent'}
              <p class="mt-2 text-sm text-success" role="status">Thanks for your feedback.</p>
            {:else}
              <div class="mt-3 flex gap-1" role="radiogroup" aria-label="Rating">
                {#each [1, 2, 3, 4, 5] as n (n)}
                  <Button
                    variant="ghost"
                    class={cn('size-11 rounded-full p-0', n <= rating ? 'text-warning' : 'text-muted-foreground')}
                    role="radio"
                    aria-checked={n === rating}
                    aria-label={`${n} star${n === 1 ? '' : 's'}`}
                    onclick={() => (rating = n)}
                  >
                    <Icon name="favourite" variant={n <= rating ? 'duotone' : 'linear'} size={24} />
                  </Button>
                {/each}
              </div>
              <Field.Root class="mt-3">
                <Field.Label class="sr-only">Comment</Field.Label>
                <Textarea bind:value={comment} rows={2} maxlength={1000} placeholder="Anything to tell the restaurant? (optional)" class="text-base" />
              </Field.Root>
              {#if feedbackState === 'error'}<p class="mt-2 text-sm text-destructive" role="alert">That didn’t send. Try again.</p>{/if}
              <Button class="mt-3 rounded-full" disabled={rating < 1 || feedbackState === 'sending'} onclick={feedback}>
                {feedbackState === 'sending' ? 'Sending…' : 'Send feedback'}
              </Button>
            {/if}
          </section>
        {/if}

        <section class="flex flex-col items-start gap-1 py-5 text-sm">
          {#if order.canCancel}
            <Button variant="link" class="h-11 px-0 text-destructive" onclick={() => (cancelOpen = true)}>Cancel order</Button>
          {:else if !order.isTerminal}
            <p class="text-muted-foreground">To change this order, contact the restaurant.</p>
          {/if}
          {#if order.isTerminal && order.business}
            <Button variant="link" class="h-11 px-0" href={`/order-online/${order.business.slug}`}>Order again</Button>
          {/if}
          <Button variant="link" class="h-11 px-0 text-muted-foreground" onclick={refresh}>Refresh</Button>
        </section>
      </div>
    </main>
  </div>

  <ConfirmDialog
    bind:open={cancelOpen}
    title="Cancel this order?"
    description="The restaurant hasn’t started it yet and nothing was charged."
    confirmLabel="Cancel order"
    cancelLabel="Keep it"
    tone="destructive"
    {busy}
    onConfirm={cancel}
  />

  <Sheet.Root bind:open={reportOpen}>
    <Sheet.Content side="bottom" class="rounded-t-[1.75rem] px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:w-[min(28rem,calc(100%-3rem))] md:-translate-x-1/2">
      <Sheet.Header class="text-left">
        <Sheet.Title class="text-xl font-semibold">Tell the restaurant you’ve paid</Sheet.Title>
        <Sheet.Description>{fmt(order.balanceDue)} · they’ll confirm it shortly.</Sheet.Description>
      </Sheet.Header>
      <RadioGroup
        class="mt-4"
        variant="card"
        aria-label="How you paid"
        bind:value={reportMethod}
        options={[
          { value: 'upi', label: 'UPI' },
          { value: 'bank_transfer', label: 'Bank transfer' },
        ]}
      />
      <Field.Root class="mt-4">
        <Field.Label>Reference <span class="font-normal text-muted-foreground">(optional, the UTR)</span></Field.Label>
        <Input bind:value={reportRef} class="h-12 text-base" />
      </Field.Root>
      {#if actionError}<Alert tone="destructive" class="mt-3">{actionError}</Alert>{/if}
      <Button size="touch" class="mt-5 h-14 w-full rounded-full" onclick={report} disabled={busy}>
        {busy ? 'Sending…' : 'I’ve paid'}
      </Button>
    </Sheet.Content>
  </Sheet.Root>
{/if}
