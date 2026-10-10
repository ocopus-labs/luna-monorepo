<script lang="ts">
  import {
    browserStorage,
    fetchDisplayQueue,
    ordersKeys,
    ordersSocketManager,
    readFlag,
    callNumber,
    readHallTheme,
    writeHallTheme,
    type KdsThemePref,
    toPresentedError,
    writeFlag,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient, useRoom } from '@ocopus/client-core/svelte';
  import { POLL_INTERVALS } from '@ocopus/domain';
  import {
    Button,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    NumberBoard,
    Skeleton,
    SoundGate,
    cn,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { MediaQuery } from 'svelte/reactivity';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import { timeLabel } from '$lib/orders/format';
  import { browserStaffClient } from '$lib/session/staff';
  import { useAlertSounds, useSurfaceTheme } from './surface.svelte';

  /**
   * The hall board (orders-kds-brief §10; ORD-FR-63..65): order numbers in
   * three columns: Preparing, Ready and Picked up. Its data is the public display queue
   * and the `display:<slug>` ping, which carry no customer data, so nothing
   * personal can reach an unattended screen. "Picked up" lists orders
   * collected in the last 30 min (BE-ORD-07). Controls show on a tap or a mouse move and hide
   * after 5 s; the Ready list scrolls by itself and pauses 10 s after a touch.
   */
  interface Props {
    slug: string;
    businessName: string;
    tenant: string;
    timezone: string;
  }
  let { slug, businessName, tenant, timezone }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const now = useNow(15_000);
  const storage = browserStorage();
  const tv = new MediaQuery('min-width: 1600px', false);
  // Dark by default like the KDS (D5); a bright dining room can switch this
  // device to light (stored per device).
  const PICKED_UP_MINUTES = 30;
  let themePref = $state<KdsThemePref>(readHallTheme(storage));
  const surface = useSurfaceTheme(() => themePref);
  const theme = $derived(surface.effective);
  function toggleTheme() {
    themePref = theme === 'dark' ? 'light' : 'dark';
    writeHallTheme(storage, themePref);
  }
  let sound = $state(readFlag(storage, 'hallSound'));
  const sounds = useAlertSounds(() => !sound);

  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => ({ kind: 'display', slug }),
    () => ({
      'display:changed': () =>
        void queryClient.invalidateQueries({ queryKey: ordersKeys.display(slug) }),
    }),
  );
  const queue = createQuery(() => ({
    queryKey: ordersKeys.display(slug),
    queryFn: () => fetchDisplayQueue(client, slug),
    refetchInterval: () => (room.state.live ? false : POLL_INTERVALS.hall),
  }));

  // Preparing = accepted and cooking; Ready = ready or being served; Picked
  // up = collected in the last 30 min (BE-ORD-07), dropping off by itself.
  const isReady = (s: string) => s === 'ready' || s === 'serving';
  const preparing = $derived(
    (queue.data?.orders ?? [])
      .filter((o) => o.status === 'active' || o.status === 'preparing')
      .map((o) => ({ id: o.id, label: callNumber(o) })),
  );
  const pickedUp = $derived(
    (queue.data?.orders ?? [])
      .filter(
        (o) =>
          o.status === 'completed' &&
          !!o.completedAt &&
          now.current - Date.parse(o.completedAt) < PICKED_UP_MINUTES * 60_000,
      )
      .map((o) => ({ id: o.id, label: callNumber(o) })),
  );
  const readyIds = $derived(
    (queue.data?.orders ?? []).filter((o) => isReady(o.status)).map((o) => o.id),
  );
  const fresh = new SvelteSet<string>();
  let known: Set<string> | null = null;
  $effect(() => {
    const ids = readyIds;
    if (known) {
      for (const id of ids) {
        if (!known.has(id)) {
          fresh.add(id);
          sounds.engine.play('hallReady', `hall:${id}`);
          setTimeout(() => fresh.delete(id), 1500);
        }
      }
    }
    if (queue.data) known = new Set(ids);
  });
  const ready = $derived(
    (queue.data?.orders ?? [])
      .filter((o) => isReady(o.status))
      .map((o) => ({ id: o.id, label: callNumber(o), fresh: fresh.has(o.id) })),
  );

  // Controls auto-hide (ORD-FR-65).
  let controls = $state(true);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  function poke() {
    controls = true;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (controls = false), 5000);
  }
  $effect(() => {
    poke();
    return () => {
      if (hideTimer) clearTimeout(hideTimer);
    };
  });

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      /* F11 still works */
    }
  }
  const notFound = $derived(room.state.refusal === 'NOT_FOUND');
</script>

<svelte:window onpointermove={poke} onpointerdown={poke} onkeydown={poke} />

<div class="relative flex h-dvh flex-col overflow-hidden bg-background text-foreground" data-hall>
  <header class="flex h-20 shrink-0 items-center justify-between gap-6 px-8 lg:px-12">
    <div class="flex min-w-0 items-center gap-4">
      {#if queue.data?.businessLogo}
        <img src={queue.data.businessLogo} alt="" class="size-12 rounded-xl object-cover" />
      {/if}
      <h1 class={cn('truncate font-semibold tracking-tight', tv.current ? 'text-4xl' : 'text-2xl')}>
        {queue.data?.businessName || businessName}
      </h1>
    </div>
    <span
      class={cn(
        'font-semibold text-muted-foreground tabular-nums',
        tv.current ? 'text-4xl' : 'text-2xl',
      )}>{timeLabel(new Date(now.current).toISOString(), timezone)}</span
    >
  </header>

  {#if notFound}
    <div class="p-12">
      <EmptyState
        icon="not-found"
        title="Board not found"
        description="This display link doesn't match a business."
        align="start"
      />
    </div>
  {:else if queue.isPending}
    <div class="grid flex-1 grid-cols-[2fr_3fr] gap-0" aria-busy="true">
      <div class="flex flex-col gap-6 px-12 py-6">
        <Skeleton class="h-10 w-48" /><Skeleton class="h-16 w-40" /><Skeleton class="h-16 w-40" />
      </div>
      <div class="flex flex-col gap-6 bg-primary/10 px-12 py-6">
        <Skeleton class="h-10 w-40" /><Skeleton class="h-20 w-52" />
      </div>
    </div>
  {:else if queue.isError}
    <div class="p-12">
      <ErrorState
        title="Couldn't load the board"
        message="{toPresentedError(queue.error).message} Retrying every 10 s."
        onRetry={() => queue.refetch()}
        class="items-start text-left"
      />
    </div>
  {:else if preparing.length === 0 && ready.length === 0 && pickedUp.length === 0}
    <div class="flex flex-1 items-center justify-center">
      <p class={cn('font-medium text-muted-foreground', tv.current ? 'text-4xl' : 'text-[2rem]')}>
        No orders right now
      </p>
    </div>
  {:else}
    <NumberBoard {preparing} {ready} {pickedUp} scale={tv.current ? 'tv' : 'screen'} />
  {/if}

  <footer
    class={cn(
      'shrink-0 px-8 py-4 text-muted-foreground lg:px-12',
      tv.current ? 'text-2xl' : 'text-lg',
    )}
  >
    Order numbers match your receipt. We'll call yours when it's ready.
  </footer>

  <!-- Overlay controls (auto-hide after 5 s) -->
  <div
    class={cn(
      'absolute top-4 right-4 flex items-center gap-1 rounded-2xl border bg-card/95 p-1 shadow-lg backdrop-blur transition-opacity',
      controls ? 'opacity-100' : 'pointer-events-none opacity-0',
    )}
    aria-hidden={!controls}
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
    <IconButton label="Full screen" icon="fullscreen" size="touch" onclick={fullscreen} />
    <Button variant="ghost" size="touch" onclick={() => goto(`${tenant}/kitchen-display/orders`)}>
      <Icon name="arrow-left" />Kitchen
    </Button>
  </div>
</div>
