<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Alert, Button, EmptyState, ErrorState, Icon, Img, Skeleton } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import {
    ApiError,
    fetchWaitlistTracker,
    ordinal,
    waitlistClock,
    waitlistDetail,
    waitlistEnded,
    waitlistHeadline,
    waitlistPollMs,
    type WaitlistTracker,
  } from '@ocopus/client-core';
  import { publicTrackerClient } from '$lib/display/public-client';
  import GuestNotice from '$lib/store/GuestNotice.svelte';
  import type { PageProps } from './$types';

  /**
   * `/waitlist/track/:token`: the guest's place in line (PRD 19 PUB-FR-26,
   * public-display-tracking-brief §5.2). The same frame as the order tracker
   * (the dark status sheet on top, rows below, no cards), in the business's
   * palette. Only the spot is shown (position, wait, party size, times),
   * never the guest's name or the staff's notes (BE-PUB-09).
   *
   * Polls uncached every 15 s; 30 s in a hidden tab until the table is ready
   * (D12); stops once the spot has ended. "Your table is ready" vibrates,
   * changes the tab title and is announced, once (D13).
   */
  let { data }: PageProps = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let tracker = $state<WaitlistTracker | null>(data.tracker);
  // svelte-ignore state_referenced_locally
  let block = $state(data.block);
  // svelte-ignore state_referenced_locally
  let expiredName = $state(data.expiredName);
  // svelte-ignore state_referenced_locally
  let updatedAt = $state<number | null>(data.tracker ? Date.now() : null);
  let failed = $state(false);
  let loading = $state(false);
  let online = $state(true);
  let announce = $state('');
  // svelte-ignore state_referenced_locally
  let lastStatus = data.tracker?.entry.status ?? '';

  const t = $derived(tracker);
  const zone = $derived(tracker?.business.timezone ?? 'Asia/Kolkata');
  const clock = (iso: string) => waitlistClock(iso, zone);

  const title = $derived.by(() => {
    if (!tracker) return block === 'expired' ? 'Waitlist link expired' : 'Your place in line';
    const name = tracker.business.name;
    const { status, position } = tracker.entry;
    if (status === 'notified') return `Table ready · ${name}`;
    if (status === 'waiting')
      return `${position <= 1 ? 'Next' : `${ordinal(position)} in line`} · ${name}`;
    return `Waitlist · ${name}`;
  });

  function tableReady() {
    announce = 'Your table is ready. Please come to the host stand.';
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {
      // Not allowed here: the title and the live region still say it.
    }
  }

  async function refresh() {
    loading = !tracker;
    try {
      const next = await fetchWaitlistTracker(publicTrackerClient(), token);
      if (next.entry.status !== lastStatus) {
        if (next.entry.status === 'notified' && lastStatus !== '') tableReady();
        else if (lastStatus !== '') announce = waitlistHeadline(next);
        lastStatus = next.entry.status;
      }
      tracker = next;
      block = null;
      failed = false;
      updatedAt = Date.now();
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'TRACKING_EXPIRED' || err.status === 410)) {
        const details = (err.details ?? {}) as { business?: { name?: unknown } };
        expiredName = typeof details.business?.name === 'string' ? details.business.name : null;
        tracker = null;
        block = 'expired';
      } else if (err instanceof ApiError && err.status === 404) {
        tracker = null;
        block = 'missing';
      } else {
        failed = true;
      }
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    online = navigator.onLine;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      clearTimeout(timer);
      if (block === 'expired' || block === 'missing' || block === 'unavailable') return;
      const ms = waitlistPollMs(tracker, document.hidden);
      if (ms === null) return;
      timer = setTimeout(async () => {
        await refresh();
        tick();
      }, ms);
    };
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
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (!tracker && block === 'unreachable') void refresh().then(tick);
    else tick();
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  });

  async function retryNow() {
    await refresh();
  }
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<p class="sr-only" aria-live="polite">{announce}</p>

{#if block === 'expired' || block === 'missing' || block === 'unavailable'}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      {#if block === 'expired'}
        <EmptyState
          icon="history"
          title="This link has expired"
          description={`${expiredName ?? 'The restaurant'} keeps a waitlist link for a day after the spot ends. Ask the host if you’d like to join again.`}
          level={2}
        />
      {:else if block === 'missing'}
        <EmptyState
          icon="not-found"
          title="We couldn’t find this waitlist spot"
          description="Check the link, or ask the host."
          level={2}
        />
      {:else}
        <EmptyState
          icon="suspend"
          title="This waitlist is unavailable"
          description="Please ask the host about your table."
          level={2}
        />
      {/if}
    </div>
  </main>
{:else if !t && !loading && failed}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      <ErrorState
        title="We can’t load your place in line"
        message="Check your connection and try again."
        onRetry={retryNow}
        level={2}
      />
    </div>
  </main>
{:else}
  <div class="min-h-dvh bg-background lg:py-12">
    <main class="mx-auto flex w-full max-w-[28rem] flex-col">
      <section
        class="rounded-t-[2rem] bg-foreground px-6 pt-7 pb-8 text-background lg:rounded-[2rem] dark:bg-muted dark:text-foreground"
        aria-labelledby="spot-title"
        aria-busy={!t}
      >
        {#if !t}
          <div class="flex items-center justify-between gap-3">
            <Skeleton class="h-4 w-32 bg-background/15 dark:bg-foreground/10" />
            <Skeleton class="size-9 rounded-xl bg-background/15 dark:bg-foreground/10" />
          </div>
          <h1 id="spot-title" class="sr-only">Loading your place in line</h1>
          <Skeleton class="mt-4 h-8 w-56 bg-background/15 dark:bg-foreground/10" />
          <Skeleton class="mt-2 h-4 w-40 bg-background/15 dark:bg-foreground/10" />
          <Skeleton class="mt-7 h-24 w-20 bg-background/15 dark:bg-foreground/10" />
          <Skeleton class="mt-3 h-3 w-24 bg-background/15 dark:bg-foreground/10" />
        {:else}
          <div class="flex items-center justify-between gap-3">
            <p class="text-[0.8125rem] text-background/70 dark:text-muted-foreground">
              {t.business.name}
            </p>
            {#if t.business.logo}
              <Img
                image={cloudImage(t.business.logo, 'logo')}
                loading="eager"
                class="size-9 rounded-xl object-cover"
              />
            {/if}
          </div>
          <h1
            id="spot-title"
            class="mt-2 text-[1.5rem] leading-8 font-semibold tracking-[-0.01em] text-pretty"
          >
            {waitlistHeadline(t)}
          </h1>
          {#if waitlistDetail(t)}
            <p class="mt-1 text-sm text-background/70 dark:text-muted-foreground">
              {waitlistDetail(t)}
            </p>
          {/if}

          {#if t.entry.status === 'waiting'}
            <!-- The sheet's ink in light (primary is ~2:1 there), the brand colour in dark. -->
            <p
              class="mt-6 text-[6rem] leading-none font-bold tracking-[-0.04em] tabular-nums dark:text-primary"
            >
              <span class="sr-only">Position&nbsp;</span>{t.entry.position}
            </p>
            <p
              class="mt-3 text-[0.8125rem] text-background/60 tabular-nums dark:text-muted-foreground"
            >
              Joined {clock(t.entry.joinedAt)}
            </p>
          {:else if t.entry.status === 'notified'}
            <div
              class="table-ready mt-6 flex size-28 items-center justify-center rounded-full bg-primary text-primary-foreground ring-4 ring-background/70 dark:ring-0"
              aria-hidden="true"
            >
              <Icon name="seat" variant="duotone" size={24} />
            </div>
            {#if t.entry.notifiedAt}
              <p
                class="mt-4 text-[0.8125rem] text-background/60 tabular-nums dark:text-muted-foreground"
              >
                Ready since {clock(t.entry.notifiedAt)}
              </p>
            {/if}
          {:else if t.entry.status === 'seated' && t.entry.seatedAt}
            <p
              class="mt-4 text-[0.8125rem] text-background/60 tabular-nums dark:text-muted-foreground"
            >
              Seated {clock(t.entry.seatedAt)}
            </p>
          {/if}
        {/if}
      </section>

      <div class="flex flex-col divide-y divide-border px-6 pb-16">
        {#if !online}
          <div class="py-5">
            <Alert tone="warning" title="You’re offline"
              >This page will update when you’re back.</Alert
            >
          </div>
        {/if}
        {#if t}
          {#if !waitlistEnded(t)}
            <div
              class="flex items-center justify-between gap-3 py-3 text-[0.8125rem] text-muted-foreground"
            >
              {#if failed}
                <p role="status">Can’t refresh right now. Retrying…</p>
              {:else if updatedAt !== null}
                <p class="tabular-nums">Updated {clock(new Date(updatedAt).toISOString())}</p>
              {/if}
              <Button
                variant="link"
                size="sm"
                class="h-11 px-0 text-muted-foreground"
                onclick={retryNow}>Refresh</Button
              >
            </div>
          {/if}
          <p class="py-5 text-[0.9375rem] text-pretty">
            {#if t.entry.status === 'waiting'}
              Stay nearby. We’ll update this page when your table is ready.
            {:else if t.entry.status === 'notified'}
              Show this page to the host.
            {:else if t.entry.status === 'seated'}
              Thanks for waiting with us.
            {:else}
              You can close this page.
            {/if}
          </p>
          <GuestNotice
            restaurantName={t.business.name}
            slug={t.business.slug}
            surface="waitlist"
            class="pb-5"
          />
        {:else}
          <div class="flex flex-col gap-3 py-5" aria-hidden="true">
            <Skeleton class="h-4 w-40" />
            <Skeleton class="h-4 w-64" />
          </div>
        {/if}
      </div>
    </main>
  </div>
{/if}

<style>
  .table-ready {
    animation: ready-in 420ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }
  @media (prefers-reduced-motion: reduce) {
    .table-ready {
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
