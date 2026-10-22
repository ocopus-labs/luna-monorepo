<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import {
    Alert,
    Button,
    ConfirmDialog,
    EmptyState,
    Field,
    Icon,
    MoneyInput,
    RadioGroup,
    Switch,
    Textarea,
    cn,
  } from '@ocopus/ui';
  import {
    formatMoney,
    newCollectionKey,
    riderDirectionsUrl,
    trackerClock,
    trackerWindow,
  } from '@ocopus/client-core';
  import {
    DELIVERY_LIMITS,
    RIDER_FAIL_REASONS,
    type RiderCollectMethod,
    type RiderFailReason,
    type RiderTargetStatus,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { RiderRuntime } from '$lib/rider/rider-runtime.svelte';
  import type { PageData } from './$types';

  /**
   * The rider link (consumer-pages-plan v2 §4.9–§4.10, §6.2, CX7): no app,
   * no sign-in. One big next-step button in the thumb zone (Picked up → On
   * the way → Delivered), the pickup and drop-off with "Navigate" to the
   * exact pin and call buttons, the cash to collect, "Couldn't deliver" with
   * a reason, and the live-location switch (the rider's choice; off by
   * default, only the latest point kept, gone at the end). A tap with no
   * network is kept and sent later ("Not sent yet — retrying").
   */
  let { data }: { data: PageData } = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  const rider = new RiderRuntime(token, data.job);
  onMount(() => rider.start());

  const job = $derived(rider.view);
  const zone = $derived(job?.business.timezone ?? 'Asia/Kolkata');
  const ended = $derived(job?.state === 'ended');
  const atPickup = $derived(job?.status === 'assigned');

  const NEXT_LABEL: Record<Exclude<RiderTargetStatus, 'failed'>, () => string> = {
    picked_up: () => m.rider_action_picked_up(),
    in_transit: () => m.rider_action_on_the_way(),
    delivered: () => m.rider_action_delivered(),
  };
  const next = $derived(job?.next && job.next !== 'failed' ? job.next : null);
  const stepTitle = $derived.by(() => {
    switch (job?.status) {
      case 'assigned':
        return m.rider_step_go_pickup({ name: job.pickup.name });
      case 'picked_up':
        return m.rider_step_picked_up();
      case 'in_transit':
        return m.rider_step_on_the_way();
      case 'delivered':
        return m.rider_step_delivered();
      case 'failed':
        return m.rider_step_failed();
      case 'cancelled':
        return m.rider_step_cancelled();
      default:
        return m.rider_step_waiting();
    }
  });
  const collect = $derived(job?.order.collect ? formatMoney(job.order.collect.amount, job.order.collect.currency) : null);

  // QA-5: "Delivered" with money to collect records it: "Collected ₹X —
  // Cash / UPI", the amount pre-filled with the balance due (the server
  // checks it against its own figure). The key is minted once here and kept
  // in the offline queue, so a resend replays the same payment.
  let confirmDelivered = $state(false);
  let collectMethod = $state<RiderCollectMethod>('cash');
  let collectAmount = $state('');
  const collectOptions = $derived([
    { value: 'cash', label: m.rider_collect_cash() },
    { value: 'upi', label: m.rider_collect_upi() },
  ]);
  const amountValid = $derived(DELIVERY_LIMITS.moneyPattern.test(collectAmount.trim()));
  const collectCurrency = $derived(job?.order.collect?.currency ?? 'INR');
  // The title asks about the amount actually typed, not the balance.
  const collectedTitle = $derived(
    amountValid ? formatMoney(collectAmount.trim(), collectCurrency) : (collect ?? ''),
  );
  function tapNext() {
    if (!next) return;
    if (next === 'delivered' && collect && job?.order.collect) {
      collectMethod = 'cash';
      collectAmount = job.order.collect.amount.toFixed(2);
      confirmDelivered = true;
      return;
    }
    void rider.move({ status: next });
  }
  function confirmCollected() {
    if (!amountValid) return;
    confirmDelivered = false;
    void rider.move({
      status: 'delivered',
      collected: { method: collectMethod, amount: collectAmount.trim(), idempotencyKey: newCollectionKey() },
    });
  }

  let failOpen = $state(false);
  let failReason = $state<string>('unreachable');
  let failNote = $state('');
  const FAIL_WORDS: Record<RiderFailReason, () => string> = {
    unreachable: () => m.rider_fail_unreachable(),
    wrong_address: () => m.rider_fail_wrong_address(),
    refused: () => m.rider_fail_refused(),
    closed: () => m.rider_fail_closed(),
    other: () => m.rider_fail_other(),
  };
  const failOptions = $derived(RIDER_FAIL_REASONS.map((r) => ({ value: r, label: FAIL_WORDS[r]() })));

  // The switch follows the runtime (a blocked permission turns it back off).
  let shareOn = $derived(rider.sharing);
</script>

<svelte:head>
  <title>{data.businessName ? m.rider_title_named({ name: data.businessName }) : m.rider_title()}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

{#if rider.expired || (!job && data.state === 'expired')}
  <main class="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-16">
    <EmptyState
      icon="time"
      title={m.rider_expired_title()}
      description={data.businessName ? m.rider_expired_body_named({ name: data.businessName }) : m.rider_expired_body()}
    />
  </main>
{:else if rider.missing || (!job && data.state === 'missing')}
  <main class="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-16">
    <EmptyState icon="not-found" title={m.rider_missing_title()} description={m.rider_missing_body()} />
  </main>
{:else if !job && data.state === 'unavailable'}
  <main class="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-16">
    <EmptyState icon="forbidden" title={m.rider_unavailable_title()} description={m.rider_unavailable_body()} />
  </main>
{:else if !job}
  <main class="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6 py-16">
    <EmptyState icon="unreachable" title={m.rider_load_failed()} description={m.store_check_connection()} />
    <Button size="touch" class="self-center rounded-full" onclick={() => rider.refresh()}>{m.common_retry()}</Button>
  </main>
{:else}
  <div class="min-h-dvh bg-background pb-44">
    <!-- The dark header (U01): who it's for, the order number, when it's due. -->
    <header class="bg-foreground px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-6 text-background dark:bg-muted dark:text-foreground">
      <div class="mx-auto max-w-xl">
        <p class="text-sm text-background/70 dark:text-muted-foreground">{job.business.name}</p>
        <p class="mt-1 flex items-baseline gap-2">
          <span class="text-sm text-background/70 dark:text-muted-foreground">{m.rider_order_word()}</span>
          <span class="text-[2rem] leading-9 font-bold tracking-[-0.02em] tabular-nums">{job.order.callNumber}</span>
        </p>
        <h1 class="mt-2 font-heading text-[1.375rem] leading-7 font-semibold text-pretty" aria-live="polite">{stepTitle}</h1>
        {#if job.eta && !ended}
          <p class="mt-1 text-sm text-background/70 tabular-nums dark:text-muted-foreground">
            {m.rider_due({ window: trackerWindow(job.eta, zone) })}
          </p>
        {/if}
      </div>
    </header>

    <main class="mx-auto flex max-w-xl flex-col divide-y divide-border px-5">
      {#if !rider.online}
        <div class="py-4">
          <Alert tone="warning" title={m.rider_offline_title()}>{m.rider_offline_body()}</Alert>
        </div>
      {/if}
      {#if rider.pending > 0 && (rider.waiting || !rider.online)}
        <div class="py-4" data-testid="rider-unsent">
          <Alert tone="info" title={m.rider_unsent_title()} role="status">
            {m.rider_unsent_body()}
            {#snippet actions()}
              <Button size="sm" variant="outline" onclick={() => rider.flush()}>{m.rider_retry_now()}</Button>
            {/snippet}
          </Alert>
        </div>
      {/if}
      {#if rider.refused}
        <div class="py-4"><Alert tone="destructive">{rider.refused}</Alert></div>
      {/if}

      {#if collect && !ended}
        <section class="py-5" aria-labelledby="collect-title" data-testid="rider-collect">
          <div class="flex items-center gap-4 rounded-2xl bg-warning-soft px-4 py-4 text-warning-soft-foreground">
            <Icon name="cash" variant="duotone" size={24} class="size-7" />
            <div>
              <h2 id="collect-title" class="text-lg font-semibold tabular-nums">{m.rider_collect({ amount: collect })}</h2>
              <p class="text-sm">{m.rider_collect_help()}</p>
            </div>
          </div>
        </section>
      {/if}

      {#if !ended}
        <!-- Pickup first while it's at the restaurant, then the drop-off leads. -->
        {#snippet pickupBlock()}
          <section class="py-5" aria-labelledby="pickup-title">
            <p class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{m.rider_pickup()}</p>
            <h2 id="pickup-title" class="mt-1 text-lg font-semibold">{job!.pickup.name}</h2>
            {#if job!.pickup.address}<p class="text-sm text-muted-foreground">{job!.pickup.address}</p>{/if}
            <div class="mt-3 flex flex-wrap gap-2">
              {#if job!.pickup.location}
                <Button variant="outline" class="rounded-full" href={riderDirectionsUrl(job!.pickup.location)} target="_blank" rel="noopener noreferrer">
                  <Icon name="arrow-up-right" size={16} />{m.rider_navigate()}
                </Button>
              {/if}
              {#if job!.pickup.phone}
                <Button variant="outline" class="rounded-full" href={`tel:${job!.pickup.phone}`}>
                  <Icon name="phone" size={16} />{m.rider_call_restaurant()}
                </Button>
              {/if}
            </div>
          </section>
        {/snippet}
        {#if atPickup}{@render pickupBlock()}{/if}

        {#if job.dropoff}
          <section class="py-5" aria-labelledby="drop-title" data-testid="rider-dropoff">
            <p class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{m.rider_dropoff()}</p>
            <h2 id="drop-title" class="mt-1 text-lg font-semibold">{job.dropoff.name || m.rider_customer()}</h2>
            <p class="text-pretty">{job.dropoff.address}</p>
            {#if job.dropoff.notes}<p class="mt-1 text-sm text-muted-foreground">{m.rider_note({ note: job.dropoff.notes })}</p>{/if}
            <div class="mt-3 flex flex-wrap gap-2">
              {#if job.dropoff.location}
                <Button
                  class={cn('rounded-full', !atPickup && 'bg-foreground text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90')}
                  variant={atPickup ? 'outline' : 'primary'}
                  href={riderDirectionsUrl(job.dropoff.location)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="rider-navigate"
                >
                  <Icon name="arrow-up-right" size={16} />{m.rider_navigate()}
                </Button>
              {/if}
              {#if job.dropoff.phone}
                <Button variant="outline" class="rounded-full" href={`tel:${job.dropoff.phone}`}>
                  <Icon name="phone" size={16} />{m.rider_call_customer()}
                </Button>
              {/if}
            </div>
          </section>
        {/if}

        {#if !atPickup}{@render pickupBlock()}{/if}

        {#if job.liveLocation.allowed}
          <section class="py-5" data-testid="rider-share">
            <Field.Root orientation="horizontal" class="items-start justify-between gap-4">
              <div class="flex flex-col gap-1">
                <Field.Label class="text-base font-semibold">{m.rider_share_title()}</Field.Label>
                <Field.Description>
                  {rider.sharing && job.liveLocation.accepting
                    ? m.rider_share_on()
                    : rider.sharing
                      ? m.rider_share_waiting()
                      : m.rider_share_consent()}
                </Field.Description>
                {#if rider.shareError}<Field.Error message={rider.shareError} />{/if}
              </div>
              <Switch bind:checked={shareOn} onCheckedChange={(v) => rider.setSharing(v)} />
            </Field.Root>
            {#if rider.sharing && rider.lastSentAt}
              <p class="mt-2 text-xs text-muted-foreground tabular-nums">
                {m.rider_share_last({ time: trackerClock(new Date(rider.lastSentAt).toISOString(), zone) })}
              </p>
            {/if}
          </section>
        {/if}
      {:else}
        <section class="py-8 text-center" data-testid="rider-ended">
          <span
            class={cn(
              'mx-auto flex size-16 items-center justify-center rounded-full',
              job.status === 'delivered' ? 'bg-success-soft text-success-soft-foreground' : 'bg-muted text-muted-foreground',
            )}
          >
            <Icon name={job.status === 'delivered' ? 'check-circle' : 'info'} variant="duotone" size={24} class="size-8" />
          </span>
          <p class="mt-4 text-muted-foreground">{m.rider_ended_body()}</p>
        </section>
      {/if}

      {#if job.order.lines.length > 0}
        <section class="py-5" aria-labelledby="items-title">
          <h2 id="items-title" class="text-base font-semibold">{m.rider_items({ count: job.order.lines.reduce((n, l) => n + l.quantity, 0) })}</h2>
          <ul class="mt-2 flex flex-col gap-1 text-[0.9375rem]">
            {#each job.order.lines as line, i (i)}
              <li class="flex gap-3"><span class="w-8 shrink-0 text-muted-foreground tabular-nums">{line.quantity}×</span><span>{line.name}</span></li>
            {/each}
          </ul>
        </section>
      {/if}
    </main>

    {#if !ended && (next || job.moves.includes('failed'))}
      <!-- The next step, always in the thumb zone. -->
      <div class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div class="mx-auto flex max-w-xl flex-col gap-2">
          {#if next}
            <Button
              size="touch"
              class="h-16 w-full rounded-full bg-foreground text-lg font-semibold text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
              onclick={tapNext}
              data-testid="rider-next"
            >
              {NEXT_LABEL[next]()}
            </Button>
          {/if}
          {#if job.moves.includes('failed')}
            <Button variant="ghost" class="h-11 rounded-full text-muted-foreground" onclick={() => (failOpen = true)}>
              {m.rider_action_failed()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <ConfirmDialog
    bind:open={confirmDelivered}
    title={m.rider_confirm_collected_title({ amount: collectedTitle })}
    description={m.rider_confirm_collected_body()}
    confirmLabel={m.rider_confirm_collected_yes()}
    confirmDisabled={!amountValid}
    onConfirm={confirmCollected}
  >
    <div class="flex flex-col gap-4" data-testid="rider-collect-form">
      <Field.Root>
        <Field.Label>{m.rider_collect_how()}</Field.Label>
        <RadioGroup
          bind:value={() => collectMethod, (v) => (collectMethod = v as RiderCollectMethod)}
          options={collectOptions}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.rider_collect_amount()}</Field.Label>
        <MoneyInput
          bind:value={collectAmount}
          currency={collectCurrency}
          autocomplete="off"
          data-testid="rider-collect-amount"
        />
        <Field.Description>{m.rider_collect_amount_help({ amount: collect ?? '' })}</Field.Description>
        {#if collectAmount.trim() !== '' && !amountValid}
          <Field.Error message={m.rider_collect_amount_invalid()} />
        {/if}
      </Field.Root>
    </div>
  </ConfirmDialog>

  <ConfirmDialog
    bind:open={failOpen}
    title={m.rider_fail_title()}
    description={m.rider_fail_body()}
    confirmLabel={m.rider_fail_confirm()}
    tone="destructive"
    onConfirm={() => {
      failOpen = false;
      void rider.move({ status: 'failed', reason: failReason as RiderFailReason, note: failNote });
    }}
  >
    <RadioGroup bind:value={failReason} options={failOptions} aria-label={m.rider_fail_title()} />
    <Field.Root class="mt-3">
      <Field.Label>{m.rider_fail_note()}</Field.Label>
      <Textarea bind:value={failNote} maxlength={200} rows={2} />
    </Field.Root>
  </ConfirmDialog>
{/if}
