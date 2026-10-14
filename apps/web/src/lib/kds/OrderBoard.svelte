<script lang="ts">
  import {
    boardBlockOfError,
    boardBlockOfSocket,
    boardBlockRetryMs,
    boardColumns,
    boardFreshness,
    boardPollInterval,
    browserStorage,
    clockOffset,
    createCoalescer,
    createTakeoverQueue,
    fetchDisplayQueue,
    fetchMaintenance,
    jitter,
    ordersKeys,
    ordersSocketManager,
    publicOrdersSocketManager,
    readFlag,
    readHallTheme,
    toPresentedError,
    writeFlag,
    writeHallTheme,
    type BoardBlock,
    type DisplayQueue,
    type KdsThemePref,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useRoom } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Img,
    NumberBoard,
    Skeleton,
    SoundGate,
    cn,
    type BoardNumber,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { MediaQuery, SvelteSet } from 'svelte/reactivity';
  import { browser } from '$app/environment';
  import { cloudImage } from '$lib/media/image';
  import { useKioskReload, useWakeLock } from '$lib/display/kiosk.svelte';
  import { useFullscreenAvailable } from '$lib/pwa/fullscreen.svelte';
  import { boardClient } from '$lib/display/public-client';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { useAlertSounds, useSurfaceTheme } from './surface.svelte';

  /**
   * The order board (orders-kds-brief §10, public-display-tracking-brief §4).
   * One component for both screens; numbers only, never a name.
   *
   * - `staff`: the hall board at `/kitchen-display/status`. Staff client,
   *   three columns (Preparing, Ready, Picked up), every ready order, an exit
   *   to the kitchen.
   * - `public`: `/display/:slug` on a TV or a phone. Anonymous client and
   *   socket, two columns, the server's ready window kept on the screen's
   *   corrected clock, a 6 s takeover for each newly ready number, dark by
   *   default on a TV, wake lock and a daily reload. It never navigates: a
   *   blocked or paused board shows its state in place and recovers by itself.
   *
   * Realtime: `display:changed` → coalesced 500 ms → one uncached refetch.
   * Safety poll 60 s while live, 10 s while not; `online` and a visible tab
   * refetch at once.
   */
  interface Props {
    mode: 'staff' | 'public';
    slug: string;
    businessName: string;
    /** The business zone for the clock until the feed brings its own. */
    timezone: string;
    /** Staff: the tenant base path for the Kitchen exit. */
    tenant?: string;
    /** Public: the server's first read (SSR), so the first paint has numbers. */
    initial?: DisplayQueue | null;
    /** Public: why the server couldn't show numbers. */
    initialBlock?: BoardBlock | null;
    /** Public: `?theme=` on the URL wins over the device choice once, on load. */
    themeParam?: 'dark' | 'light' | null;
  }
  let {
    mode,
    slug,
    businessName,
    timezone,
    tenant = '',
    initial = null,
    initialBlock = null,
    themeParam = null,
  }: Props = $props();

  // The mode is fixed for the life of a board (one per route).
  const isPublic = untrack(() => mode === 'public');
  const client = isPublic ? boardClient() : browserStaffClient();
  const apiBase = publicEnv().PUBLIC_API_BASE ?? '';
  const manager = () =>
    browser ? (isPublic ? publicOrdersSocketManager(apiBase) : ordersSocketManager(apiBase)) : null;
  const now = useNow(1_000);
  const storage = browserStorage();

  // ── Layout ────────────────────────────────────────────────────────────
  const phone = new MediaQuery('max-width: 767px', false);
  const big = new MediaQuery(
    '(min-width: 1600px), ((orientation: portrait) and (min-height: 1600px))',
    false,
  );
  // Counter-top portrait TVs: by shape, never by user agent (§4.1.3).
  const portrait = new MediaQuery('(orientation: portrait) and (max-aspect-ratio: 4/5)', false);
  const phoneLayout = $derived(isPublic && phone.current);
  const scale = $derived(
    phoneLayout ? 'phone' : big.current ? (isPublic ? 'kiosk' : 'tv') : 'screen',
  );
  const orientation = $derived(
    phoneLayout ? 'stacked' : isPublic && portrait.current ? 'portrait' : 'landscape',
  );
  const kiosk = $derived(scale === 'kiosk');

  // ── Theme ─────────────────────────────────────────────────────────────
  // Staff: the device's hall theme, else the app's. Public (D9): `?theme=`,
  // then the device's choice, else dark; a phone follows the system.
  const storedTheme: KdsThemePref = readHallTheme(storage);
  let themePref = $state<KdsThemePref>(storedTheme);
  let publicTheme = $state<'dark' | 'light'>(
    untrack(() => themeParam) ?? (storedTheme === 'app' ? 'dark' : storedTheme),
  );
  const surface = isPublic ? null : useSurfaceTheme(() => themePref);
  const theme = $derived(surface ? surface.effective : publicTheme);
  if (isPublic) {
    $effect(() => {
      if (phoneLayout) return;
      document.documentElement.classList.toggle('dark', publicTheme === 'dark');
    });
  }
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    if (isPublic) publicTheme = next;
    else themePref = next;
    writeHallTheme(storage, next);
  }

  // ── Sound (off by default, D8) ──────────────────────────────────────────
  let sound = $state(readFlag(storage, 'hallSound'));
  const sounds = useAlertSounds(() => !sound || phoneLayout);

  // ── Data ──────────────────────────────────────────────────────────────
  /** The screen clock when the feed last arrived (for the skew correction). */
  let receivedAt = $state(browser ? Date.now() : 0);
  const coalescer = createCoalescer(() => void queue.refetch(), 500);
  let roomEpoch = $state(0);
  const room = useRoom(
    manager,
    () =>
      roomEpoch >= 0
        ? isPublic
          ? { kind: 'display', slug, audience: 'public' }
          : { kind: 'display', slug }
        : null,
    () => ({ 'display:changed': () => coalescer.call() }),
  );
  const queue = createQuery(() => ({
    queryKey: [...ordersKeys.display(slug), mode],
    queryFn: async () => {
      const q = await fetchDisplayQueue(client, slug);
      receivedAt = Date.now();
      return q;
    },
    ...(initial ? { initialData: initial, initialDataUpdatedAt: Date.now() } : {}),
    retry: false,
    refetchOnWindowFocus: false,
    refetchIntervalInBackground: true,
    // From the query's own state: this runs while the query is being built.
    refetchInterval: (q): number | false => {
      const err = q.state.status === 'error' ? q.state.error : null;
      const now: BoardBlock | null = err
        ? boardBlockOfError(err)
        : q.state.dataUpdateCount === 0 && !initial
          ? untrack(() => initialBlock)
          : null;
      if (now === 'maintenance') return false;
      return now ? boardBlockRetryMs(now) : boardPollInterval(room.state.live);
    },
  }));

  const apiBlock: BoardBlock | null = $derived(
    queue.isError ? boardBlockOfError(queue.error) : null,
  );
  // The HTTP feed decides; until the browser has asked once, the server's answer stands.
  const block: BoardBlock | null = $derived(
    queue.isError || queue.isFetchedAfterMount ? apiBlock : initialBlock,
  );
  const socketBlock = $derived(boardBlockOfSocket(room.state.refusal, room.state.connectError));
  $effect(() => {
    // A refused join or a maintenance handshake: let the HTTP feed confirm,
    // once per change (untracked, so the refetch can't re-run this effect).
    if (socketBlock) untrack(() => void queue.refetch());
  });
  // The owner just turned the board on: the feed answers but the room was
  // refused. Rejoin, at most once per successful fetch (never a join loop).
  let rejoinedFor = 0;
  $effect(() => {
    const at = queue.dataUpdatedAt;
    if (queue.isSuccess && room.state.refusal === 'NOT_FOUND' && at !== rejoinedFor) {
      rejoinedFor = at;
      untrack(() => (roomEpoch += 1));
    }
  });

  // Maintenance (D16): check the public status every 60 s ± 20 %; when it's
  // over, refetch and reconnect. The page never navigates.
  $effect(() => {
    if (block !== 'maintenance') return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const probe = async () => {
      try {
        const status = await fetchMaintenance(client);
        if (!status.on && !stopped) {
          await queue.refetch();
          manager()?.reconnect();
          return;
        }
      } catch {
        // Still unreachable: look again later.
      }
      if (!stopped) timer = setTimeout(probe, jitter(60_000));
    };
    timer = setTimeout(probe, jitter(60_000));
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  // Network and visibility.
  let online = $state(browser ? navigator.onLine : true);
  $effect(() => {
    const onOnline = () => {
      online = true;
      void queue.refetch();
      manager()?.reconnect();
    };
    const onOffline = () => (online = false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void queue.refetch();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      coalescer.cancel();
    };
  });

  // ── Columns ───────────────────────────────────────────────────────────
  const data = $derived(queue.data ?? null);
  const offset = $derived(clockOffset(data?.serverTime ?? null, receivedAt));
  const zone = $derived(data?.timezone || timezone);
  const cols = $derived(
    boardColumns(data?.orders ?? [], {
      windowMinutes: isPublic ? (data?.readyWindowMinutes ?? 5) : null,
      screenNow: now.current,
      offsetMs: offset,
    }),
  );
  /** "8:31 pm" in the business zone (§4.1.2: `h:mm a`, en-IN). */
  function clockLabel(at: number, timeZone: string): string {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone,
      })
        .format(at)
        .toLowerCase();
    } catch {
      return '';
    }
  }

  const PICKED_UP_MINUTES = 30;
  const pickedUp = $derived(
    isPublic
      ? undefined
      : (data?.orders ?? [])
          .filter(
            (o) =>
              o.status === 'completed' &&
              !!o.completedAt &&
              now.current + offset - Date.parse(o.completedAt) < PICKED_UP_MINUTES * 60_000,
          )
          .map((o): BoardNumber => ({ id: o.id, label: o.callNumber })),
  );

  // A number entering Ready after the first load pulses, chimes once per
  // `readyAt` (opt-in) and, on a public TV, gets the takeover band (D8).
  const takeover = createTakeoverQueue();
  let takeoverTick = $state(0);
  const fresh = new SvelteSet<string>();
  // Pending un-fresh timers (bookkeeping only, not reactive).
  let freshTimers: ReturnType<typeof setTimeout>[] = [];
  let known: Map<string, string> | null = null;
  $effect(() => {
    const list = cols.ready;
    if (!data) return;
    const next = new Map(list.map((o) => [o.id, o.readyAt ?? '']));
    if (known) {
      for (const o of list) {
        const key = o.readyAt ?? '';
        const seen = known.get(o.id);
        if (seen === key || (seen !== undefined && key === '')) continue;
        fresh.add(o.id);
        const t = setTimeout(
          () => {
            fresh.delete(o.id);
            freshTimers = freshTimers.filter((x) => x !== t);
          },
          isPublic ? 6_000 : 1_500,
        );
        freshTimers.push(t);
        sounds.engine.play('hallReady', `hall:${o.id}:${key}`);
        if (isPublic && !phoneLayout && takeover.push(o.id, o.callNumber, Date.now())) {
          takeoverTick += 1;
        }
      }
    }
    known = next;
  });
  $effect(() => () => {
    for (const t of freshTimers) clearTimeout(t);
  });
  const callout = $derived(
    isPublic && !phoneLayout && takeoverTick >= 0
      ? (takeover.current(now.current)?.label ?? null)
      : null,
  );

  const preparing = $derived(
    cols.preparing.map((o): BoardNumber => ({ id: o.id, label: o.callNumber })),
  );
  const ready = $derived(
    cols.ready.map((o): BoardNumber => ({
      id: o.id,
      label: o.callNumber,
      fresh: fresh.has(o.id),
    })),
  );

  // ── Health (§4.1.6) ─────────────────────────────────────────────────────
  const lastSuccess = $derived(queue.dataUpdatedAt || null);
  // A live room with a healthy feed is current by definition (its safety poll
  // is only every 60 s); otherwise the numbers age from the last good fetch.
  const freshness = $derived(
    room.state.live && !queue.isError ? 'fresh' : boardFreshness(lastSuccess, now.current),
  );
  const dimmed = $derived(!online || freshness === 'very-stale');
  const lastUpdate = $derived(lastSuccess ? clockLabel(lastSuccess + offset, zone) : null);
  const status = $derived.by((): 'live' | 'polling' | 'stale' => {
    if (freshness !== 'fresh') return 'stale';
    return room.state.live ? 'live' : 'polling';
  });

  // ── Kiosk ─────────────────────────────────────────────────────────────
  // Both modes are wall screens: the public board and the staff hall board
  // (which also applies a waiting service worker at its reload moment,
  // pwa-brief §4.6).
  useWakeLock();
  useKioskReload(
    () => zone,
    () => takeover.busy(Date.now()),
  );
  const canFullscreen = useFullscreenAvailable();

  // Controls show on a tap or a pointer move and hide after 5 s (ORD-FR-65).
  let controls = $state(true);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  function poke() {
    controls = true;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (controls = false), 5_000);
  }
  $effect(() => {
    poke();
    return () => {
      if (hideTimer) clearTimeout(hideTimer);
    };
  });
  let isFullscreen = $state(false);
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      /* F11 still works */
    }
  }

  const clock = $derived(clockLabel(now.current + offset, zone));
  const name = $derived(data?.businessName || businessName);
  const empty = $derived(preparing.length === 0 && ready.length === 0 && !pickedUp?.length);
  const footerSize = $derived(
    phoneLayout ? 'text-sm' : kiosk ? 'text-2xl' : scale === 'tv' ? 'text-2xl' : 'text-lg',
  );
</script>

<svelte:window onpointermove={poke} onpointerdown={poke} onkeydown={poke} />
<svelte:document onfullscreenchange={() => (isFullscreen = !!document.fullscreenElement)} />

<div
  class={cn(
    'relative flex flex-col bg-background text-foreground',
    phoneLayout ? 'min-h-dvh' : 'h-dvh overflow-hidden',
    // Before hydration a phone takes its layout from CSS (no jump).
    isPublic && 'max-md:h-auto max-md:min-h-dvh max-md:overflow-visible',
  )}
  data-hall
  data-board-mode={mode}
>
  <header
    class={cn(
      'flex shrink-0 items-center justify-between',
      phoneLayout ? 'h-14 gap-3 px-5' : kiosk ? 'h-24 gap-8 px-12' : 'h-20 gap-6 px-8 lg:px-12',
      isPublic && 'max-md:h-14 max-md:gap-3 max-md:px-5',
    )}
  >
    <div class={cn('flex min-w-0 items-center', phoneLayout ? 'gap-3' : 'gap-4')}>
      {#if data?.businessLogo}
        <Img
          image={cloudImage(data.businessLogo, 'logo')}
          loading="eager"
          class={cn(
            'shrink-0 object-cover',
            phoneLayout
              ? 'size-8 rounded-lg'
              : kiosk
                ? 'size-14 rounded-2xl'
                : 'size-12 rounded-xl',
            isPublic && 'max-md:size-8 max-md:rounded-lg',
          )}
        />
      {/if}
      <h1
        class={cn(
          'truncate font-semibold tracking-tight',
          phoneLayout
            ? 'text-xl'
            : kiosk
              ? 'text-[2.5rem] leading-[3rem]'
              : scale === 'tv'
                ? 'text-4xl'
                : 'text-2xl',
          isPublic && 'max-md:text-xl',
        )}
      >
        {name}
      </h1>
    </div>
    <span
      class={cn(
        'shrink-0 font-semibold text-muted-foreground tabular-nums',
        phoneLayout
          ? 'text-base'
          : kiosk
            ? 'text-[2.5rem] leading-[3rem]'
            : scale === 'tv'
              ? 'text-4xl'
              : 'text-2xl',
        isPublic && 'max-md:text-base',
      )}>{browser ? clock : ''}</span
    >
  </header>

  {#if isPublic && block === null && (!online || freshness === 'very-stale')}
    <div
      role="status"
      class={cn(
        'flex shrink-0 items-center gap-3 bg-warning-soft font-medium text-warning-soft-foreground',
        phoneLayout
          ? 'px-5 py-3 text-sm'
          : kiosk
            ? 'px-12 py-5 text-[1.75rem]'
            : 'px-8 py-4 text-lg lg:px-12',
      )}
    >
      <Icon name={online ? 'warning' : 'wifi-off'} size={phoneLayout ? 16 : 24} />
      {online
        ? 'Order updates are delayed. Please check with the counter.'
        : "This screen is offline. It will update when it's back."}
    </div>
  {/if}

  {#if block === 'not-found'}
    <div class={cn('flex flex-1', phoneLayout ? 'p-5' : 'p-12')}>
      <EmptyState
        icon="not-found"
        title="Board not found"
        description={isPublic
          ? 'Check the address on this screen, or turn the board on in Settings.'
          : "This display link doesn't match a business."}
        align="start"
        level={2}
      />
    </div>
  {:else if block === 'unavailable'}
    <div class={cn('flex flex-1', phoneLayout ? 'p-5' : 'p-12')}>
      <EmptyState
        icon="order-board"
        title="This board is unavailable."
        description="Please check with the counter."
        align="start"
        level={2}
      />
    </div>
  {:else if block === 'maintenance'}
    <!-- D16: numbers hidden (stale ones would mislead); recovers without a reload. -->
    <div
      role="status"
      class={cn(
        'flex flex-1 flex-col justify-center',
        phoneLayout ? 'gap-2 px-5 py-10' : 'gap-4 px-12 py-16',
      )}
    >
      <p
        class={cn(
          'max-w-[24ch] font-semibold tracking-tight',
          phoneLayout ? 'text-2xl' : 'text-[3rem] leading-[3.5rem]',
        )}
      >
        Order updates are paused for a few minutes
      </p>
      <p
        class={cn('text-muted-foreground', phoneLayout ? 'text-base' : 'text-[1.75rem] leading-9')}
      >
        Please listen for your number at the counter.
      </p>
    </div>
  {:else if !data}
    {#if !isPublic && queue.isError}
      <div class="p-12">
        <ErrorState
          title="Couldn't load the board"
          message="{toPresentedError(queue.error).message} Retrying every 10 s."
          onRetry={() => queue.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else}
      <div
        class={cn(
          'min-h-0 flex-1',
          phoneLayout
            ? 'flex flex-col'
            : orientation === 'portrait'
              ? 'grid grid-rows-[58fr_42fr]'
              : 'grid grid-cols-[2fr_3fr]',
        )}
        aria-busy="true"
        aria-label="Loading the order board"
      >
        <div
          class={cn(
            'flex flex-col bg-primary/10 dark:bg-primary/15',
            phoneLayout ? 'gap-4 px-5 py-6' : 'gap-6 px-12 py-6',
            !phoneLayout && orientation === 'landscape' && 'order-2',
          )}
        >
          <Skeleton class={phoneLayout ? 'h-8 w-28' : 'h-14 w-48'} />
          <div class="flex flex-wrap gap-8">
            <Skeleton class={phoneLayout ? 'h-14 w-28' : 'h-28 w-52'} />
            <Skeleton class={phoneLayout ? 'h-14 w-28' : 'h-28 w-52'} />
          </div>
        </div>
        <div
          class={cn(
            'flex flex-col',
            phoneLayout ? 'gap-4 px-5 py-6' : 'gap-6 px-12 py-6',
            !phoneLayout && orientation === 'landscape' && 'order-1',
          )}
        >
          <Skeleton class={phoneLayout ? 'h-8 w-36' : 'h-14 w-56'} />
          <div class="flex flex-wrap gap-8">
            {#each [0, 1, 2] as i (i)}
              <Skeleton class={phoneLayout ? 'h-10 w-24' : 'h-20 w-40'} />
            {/each}
          </div>
        </div>
      </div>
    {/if}
  {:else if empty}
    <div class="flex flex-1 items-center justify-center px-6">
      <p
        class={cn(
          'text-center font-medium text-muted-foreground',
          phoneLayout
            ? 'text-2xl'
            : kiosk || scale === 'tv'
              ? 'text-[2.5rem] leading-[3rem]'
              : 'text-[2rem]',
          isPublic && 'max-md:text-2xl',
        )}
      >
        No orders right now
      </p>
    </div>
  {:else}
    <NumberBoard
      {preparing}
      {ready}
      {pickedUp}
      scale={scale as 'screen' | 'tv' | 'kiosk' | 'phone'}
      orientation={orientation as 'landscape' | 'portrait' | 'stacked'}
      {dimmed}
      {callout}
      emptyPreparing="Nothing preparing"
      emptyReady="Nothing ready yet"
      autoScroll={!phoneLayout}
      responsive={isPublic}
    />
  {/if}

  <footer
    class={cn(
      'flex shrink-0 flex-wrap items-center justify-between gap-x-8 gap-y-2 text-muted-foreground',
      phoneLayout ? 'px-5 py-4' : kiosk ? 'px-12 py-6' : 'px-8 py-4 lg:px-12',
      footerSize,
      isPublic && 'max-md:px-5 max-md:text-sm',
    )}
  >
    <p class="min-w-0">
      {isPublic
        ? "Your number is on your receipt and order page. We'll show it here when it's ready."
        : "Order numbers match your receipt. We'll call yours when it's ready."}
    </p>
    <!-- One live region that stays mounted; only its words change. -->
    <span
      role="status"
      class={cn(
        'flex items-center empty:hidden',
        status === 'stale' ? 'gap-3 text-warning-soft-foreground' : 'gap-2',
      )}
    >
      {#if block === null && online}
        {#if status === 'polling'}
          <Icon name="refresh" size={phoneLayout ? 16 : 24} />Updating every 10 s
        {:else if status === 'stale'}
          <span class="size-3 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
          Reconnecting{lastUpdate ? ` · last update ${lastUpdate}` : ''}
        {/if}
      {/if}
    </span>
  </footer>

  {#if !phoneLayout}
    <!-- Overlay controls (auto-hide after 5 s); hidden ones are inert. -->
    <div
      class={cn(
        'absolute top-4 right-4 flex items-center gap-1 rounded-2xl border bg-card/95 p-1 shadow-lg backdrop-blur transition-opacity',
        controls ? 'opacity-100' : 'pointer-events-none opacity-0',
        isPublic && 'max-md:hidden',
      )}
      aria-hidden={!controls}
      inert={!controls}
    >
      <SoundGate
        state={sound ? sounds.state : 'ready'}
        muted={!sound}
        onEnable={() => sounds.unlock()}
        onToggleMute={() => {
          sound = !sound;
          writeFlag(storage, 'hallSound', sound);
          if (sound) void sounds.unlock();
        }}
      />
      <IconButton
        label={theme === 'dark' ? 'Light screen' : 'Dark screen'}
        icon={theme === 'dark' ? 'light' : 'theme'}
        size="touch"
        onclick={toggleTheme}
      />
      {#if canFullscreen.current}
        <IconButton
          label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          icon={isFullscreen ? 'exit-fullscreen' : 'fullscreen'}
          size="touch"
          onclick={fullscreen}
        />
      {/if}
      {#if !isPublic}
        <Button variant="ghost" size="touch" href={`${tenant}/kitchen-display/orders`}>
          <Icon name="arrow-left" />Kitchen
        </Button>
      {/if}
    </div>
  {/if}
</div>
