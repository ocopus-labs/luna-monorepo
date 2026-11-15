<script lang="ts">
  import {
    ApiError,
    allDayCounts,
    autoKdsTextSize,
    browserStorage,
    dateKey,
    fetchActiveOrdersRaw,
    fetchOrders,
    fetchStationsRaw,
    invalidateLive,
    kdsOrdersSelect,
    orderKotRound,
    ordersKeys,
    stationsSelect,
    readFlag,
    readKdsTextSize,
    readKdsTheme,
    recallOrder,
    reprintKot,
    setItemStatus,
    setItemsStatus,
    setOrderStatus,
    toPresentedError,
    writeFlag,
    writeKdsTextSize,
    writeKdsTheme,
    type KdsTextSize,
    type KdsTheme,
    type KdsThemePref,
    type OrderEventBatch,
    type OrderLine,
    type OrderView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    KDS_COMPLETE_UNDO_MS,
    KDS_RECENT_MINUTES,
    POLL_INTERVALS,
    ageBand,
    canMoveItem,
    canMoveOrder,
    deriveReadiness,
    kdsBulkLineIds,
    kdsTicketAction,
    lateByMinutes,
    localizedMenuName,
    nextItemStep,
    previousItemStep,
    priorityWeight,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { itemStatusLabel } from '$lib/i18n/labels';
  import {
    Button,
    ConnectionIndicator,
    Dialog,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    IconButton,
    KitchenTicket,
    SegmentedControl,
    Select,
    Sheet,
    Skeleton,
    SoundGate,
    cn,
    toast,
    type TicketItem,
  } from '@ocopus/ui';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { MediaQuery } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page as appPage } from '$app/state';
  import type { ShellNav } from '$lib/nav/tenant-nav';
  import { persisted } from '$lib/local/persisted';
  import { useSavedLabel } from '$lib/local/saved-label.svelte';
  import { markBoot } from '$lib/local/telemetry';
  import { track } from '$lib/analytics/gate';
  import OfflineBanner from '$lib/offline/OfflineBanner.svelte';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { hubReplica } from '$lib/hub/replica.svelte';
  import { offlineMode } from '$lib/offline/read-only.svelte';
  import { OfflineBlockedError, offlineOutbox } from '$lib/offline/outbox.svelte';
  import { reachability } from '$lib/offline/reachability.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { IS_SPA } from '$lib/platform';
  import { printOfflineKot } from '$lib/pos/offline-till';
  import SyncIndicator from '$lib/offline/SyncIndicator.svelte';
  import SyncSheet from '$lib/offline/SyncSheet.svelte';
  import { classifyWrite } from '$lib/orders/errors';
  import {
    ageText,
    elapsedClock,
    placeLabel,
    appOrderLabel,
    appSourceTone,
    shortNumber,
    sourceLabel,
    timeLabel,
  } from '$lib/orders/format';
  import { useOrdersLive } from '$lib/orders/live.svelte';
  import TillNavSheet from '$lib/pos/TillNavSheet.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { KdsAccess } from '$lib/orders/access';
  import { useAlertSounds, useSurfaceTheme } from './surface.svelte';
  import { useKioskReload, useWakeLock } from '$lib/display/kiosk.svelte';
  import { useFullscreenAvailable } from '$lib/pwa/fullscreen.svelte';

  /**
   * The kitchen display (orders-kds-brief §9; PRD 04 §5.10). Its own full
   * screen, dark by default. Tickets fill fixed-width columns top to bottom,
   * then sideways, sorted by priority then age (ORD-FR-55). A tap on an item
   * steps it forward; Back and Served are on a long press or the item's ⋯.
   * Complete waits three seconds with Undo before anything is sent (decision
   * 2026-10-07). Complete means the food is out ("kitchen done", `serving`),
   * never that the order is closed: an unpaid bill stays open on the till and
   * its table stays seated until it is paid (QA P0-1). Only
   * accepted orders reach the kitchen (Q53). Live through the shared orders
   * room; polls every 10 s while disconnected (ORD-FR-18).
   */
  interface Props {
    businessId: string;
    businessName: string;
    businessLogo?: string | null;
    tenant: string;
    timezone: string;
    access: KdsAccess;
    nav: ShellNav;
  }
  let {
    businessId,
    businessName,
    businessLogo = null,
    tenant,
    timezone,
    access,
    nav,
  }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const now = useNow(1000);
  const storage = browserStorage();
  const wideTv = new MediaQuery('min-width: 1600px', false);

  // ── Device preferences ───────────────────────────────────────────────
  let themePref = $state<KdsThemePref>(readKdsTheme(storage));
  let textPref = $state<KdsTextSize | null>(readKdsTextSize(storage));
  let muted = $state(readFlag(storage, 'kdsMuted'));
  let allDayOpen = $state(readFlag(storage, 'kdsAllDay'));
  const surface = useSurfaceTheme(() => themePref);
  const theme = $derived(surface.effective);
  // QA P3-8: once sound is on, this device isn't asked again on every load.
  const sounds = useAlertSounds(() => muted, {
    read: () => readFlag(storage, 'kdsSoundOn'),
    write: () => writeFlag(storage, 'kdsSoundOn', true),
  });
  const size = $derived<KdsTextSize>(textPref ?? autoKdsTextSize(wideTv.current ? 1920 : 1280));

  // ── Station (ORD-FR-54, -62) ─────────────────────────────────────────
  const stationId = $derived(appPage.url.searchParams.get('stationId'));
  const stations = createQuery(() =>
    persisted(
      {
        queryKey: ordersKeys.stations(businessId),
        queryFn: () => fetchStationsRaw(client, businessId),
        select: stationsSelect,
        staleTime: 60_000,
      },
      queryClient,
    ),
  );
  // BE-15: the server checks the business owner's plan; a plan change since
  // this page loaded answers PLAN_FEATURE_REQUIRED, shown as the upgrade state.
  const planRequired = $derived(
    stations.error instanceof ApiError && stations.error.code === 'PLAN_FEATURE_REQUIRED',
  );
  const station = $derived((stations.data ?? []).find((s) => s.id === stationId) ?? null);
  const stationGone = $derived(!!stationId && stations.isSuccess && !station);
  function chooseStation(id: string) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const params = new URLSearchParams(appPage.url.searchParams);
    if (id === 'all') params.delete('stationId');
    else params.set('stationId', id);
    void goto(`?${params}`, { replaceState: true, keepFocus: true, noScroll: true });
  }

  // ── Tickets ──────────────────────────────────────────────────────────
  // Only the board and the recently-completed drawer follow events
  // (perf-plan §2.4): the approval badge refreshes itself, and invalidating
  // every orders key refetched it twice.
  const refresh = (batch?: OrderEventBatch) => {
    const since = batch?.since ?? Date.now();
    void invalidateLive(queryClient, { queryKey: ['biz', businessId, 'orders', 'kds'] }, since);
    void invalidateLive(queryClient, { queryKey: ordersKeys.recent(businessId) }, since);
  };
  const live = useOrdersLive(() => businessId, refresh);
  // Class A (read-layer-brief §3): the board's raw DTO is persisted without
  // any customer field (`toPersistedOrder`), so a reload during a blip shows
  // the saved board at once; the parsed view comes from `select`.
  const tickets = createQuery(() =>
    persisted(
      {
        queryKey: ['biz', businessId, 'orders', 'kds', stationId ?? 'all'] as const,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          fetchActiveOrdersRaw(client, businessId, { stationId, kitchen: true, signal }),
        select: kdsOrdersSelect,
        refetchInterval: () => live.poll(POLL_INTERVALS.kds),
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );

  // "Offline · saved 10:42" in the connection indicator (read-layer-brief §5.5).
  const saved = useSavedLabel(
    () => [
      {
        key: ['biz', businessId, 'orders', 'kds', stationId ?? 'all'],
        volatile: true,
        failed: tickets.isError,
      },
    ],
    () => live.indicator === 'live',
    () => timezone,
  );

  // LAN-02 (offline-write-brief §10.6): while the outlet hub is authority
  // the board is the hub's replica (every till's orders, as the hub applied
  // them in arrival order); bumps go through the hub as `kds.itemStatus`.
  const hubBoard = $derived.by(() => {
    void hubReplica.version;
    if (!hubReplica.active) return null;
    const cats = station && station.categoryIds.length > 0 ? new Set(station.categoryIds) : null;
    const raw = hubReplica.openOrders().flatMap((o) => {
      if (!cats) return [o];
      const items = (Array.isArray(o.items) ? o.items : []).filter(
        (i) =>
          !!i &&
          typeof i === 'object' &&
          typeof (i as { categoryId?: unknown }).categoryId === 'string' &&
          cats.has((i as { categoryId: string }).categoryId),
      );
      return items.length > 0 ? [{ ...o, items }] : [];
    });
    return kdsOrdersSelect(raw);
  });
  const board = $derived(hubBoard ?? tickets.data);
  // §10.5: offline with a hub designated that this screen can't reach.
  const kitchenLinkLost = $derived(IS_SPA && !reachability.online && hubLink.lost);

  // Optimistic item states, cleared once the server agrees (ORD-FR-51).
  const overrides = new SvelteMap<string, string>();
  const busy = new SvelteSet<string>();
  const k = (orderId: string, itemId: string) => `${orderId}:${itemId}`;
  const statusOf = (o: OrderView, l: OrderLine) => overrides.get(k(o.id, l.id)) ?? l.status;

  // §10.2: navigation start → the board shows its tickets.
  $effect(() => {
    if (tickets.isSuccess) markBoot('boot.kds_board_visible_ms');
  });

  const orders = $derived.by(() => {
    const list = (board ?? []).filter(
      (o) => o.status !== 'pending_approval' && o.status !== 'serving',
    );
    // Ready-to-serve lines (bottled water) never reach the kitchen; the
    // server already leaves them out, this keeps a stale payload honest.
    return list
      .map((o) => ({
        ...o,
        lines: o.lines
          .filter((l) => !l.readyToServe)
          .map((l) => ({ ...l, status: statusOf(o, l) })),
      }))
      .filter(
        (o) =>
          o.lines.some((l) => l.status !== 'cancelled' && l.status !== 'served') ||
          !!completing.get(o.id),
      )
      .sort(
        (a, b) =>
          priorityWeight(b.priority) - priorityWeight(a.priority) ||
          Date.parse(a.createdAt) - Date.parse(b.createdAt),
      );
  });
  $effect(() => {
    for (const o of board ?? []) {
      for (const l of o.lines) {
        const key = k(o.id, l.id);
        if (overrides.get(key) === l.status && !busy.has(key)) overrides.delete(key);
      }
    }
  });

  type Filter = 'all' | 'new' | 'cooking' | 'ready';
  let filter = $state<Filter>('all');
  const counts = $derived({
    all: orders.length,
    new: orders.filter((o) => o.lines.some((l) => l.status === 'pending')).length,
    cooking: orders.filter((o) => o.lines.some((l) => l.status === 'preparing')).length,
    ready: orders.filter((o) => deriveReadiness(o.lines).allReady).length,
  });
  const shown = $derived(
    filter === 'all'
      ? orders
      : orders.filter((o) =>
          filter === 'new'
            ? o.lines.some((l) => l.status === 'pending')
            : filter === 'cooking'
              ? o.lines.some((l) => l.status === 'preparing')
              : deriveReadiness(o.lines).allReady,
        ),
  );
  const allDay = $derived(allDayCounts(orders));

  // ── Arrivals, cancellations, all-ready: sound + flash (ORD-FR-58) ────
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
  const seen = new Map<string, { lines: Map<string, string>; ready: boolean }>();
  let primed = false;
  const fresh = new SvelteSet<string>();
  $effect(() => {
    const data = board;
    if (!data) return;
    for (const o of data) {
      if (o.status === 'pending_approval') continue;
      const before = seen.get(o.id);
      const ready = deriveReadiness(o.lines).allReady;
      if (!before && primed) {
        sounds.engine.play(
          o.priority === 'urgent' || o.priority === 'high' ? 'urgentOrder' : 'newOrder',
          `new:${o.id}`,
        );
        fresh.add(o.id);
        setTimeout(() => fresh.delete(o.id), 1500);
      } else if (before) {
        for (const l of o.lines) {
          const was = before.lines.get(l.id);
          if (l.status !== 'cancelled' || was === 'cancelled') continue;
          // CQ-8: part of a line cancelled arrives as a new cancelled line
          // (1 of 4 naan) beside the line, now 3: say how many.
          const item = was ? l.name : `${l.quantity} × ${l.name}`;
          sounds.engine.play('itemCancelled', `cancel:${o.id}:${l.id}`);
          toast.warning(m.kds_toast_item_cancelled({ order: shortNumber(o), item }));
        }
        if (ready && !before.ready) sounds.engine.play('allReady', `ready:${o.id}`);
      }
      seen.set(o.id, { lines: new Map(o.lines.map((l) => [l.id, l.status])), ready });
    }
    primed = true;
  });

  // ── Offline (OFF-04, offline-write-brief §2.2, §4.6) ────────────────
  // On a shared device in the app with an outbox, a bump while the server
  // can't be reached is a `kds.itemStatus` command: forward only (pending <
  // preparing < ready < served), sent when the connection is back. Still
  // allowed after the offline grant ended (default 10).
  let syncOpen = $state(false);
  const kdsOffline = $derived(
    IS_SPA && offlineOutbox.capturing && (!reachability.online || offlineMode.readOnly),
  );
  function savedBoard(): unknown[] {
    const raw = queryClient.getQueryData([
      'biz',
      businessId,
      'orders',
      'kds',
      stationId ?? 'all',
    ]) as { orders?: unknown[] } | unknown[] | undefined;
    return Array.isArray(raw) ? raw : Array.isArray(raw?.orders) ? raw.orders : [];
  }
  async function adoptTicket(orderId: string) {
    const known = await offlineOutbox.order(orderId);
    if (known) return known.order;
    const raw = savedBoard().find((r) => (r as { id?: unknown } | null)?.id === orderId);
    return raw ? ((await offlineOutbox.adopt(raw))?.order ?? null) : null;
  }
  /** True when the bump went through the outbox (or was refused offline). */
  async function offlineBump(
    o: OrderView,
    ids: string[],
    to: 'pending' | 'preparing' | 'ready' | 'served',
  ): Promise<boolean> {
    if (!offlineOutbox.runtime) return false;
    const local = await offlineOutbox.order(o.id);
    if (!kdsOffline && (local?.pendingCount ?? 0) === 0) return false;
    if (to === 'pending') {
      toast.warning(m.kds_back_needs_connection());
      return true;
    }
    try {
      if (!(await adoptTicket(o.id))) {
        toast.warning(m.kds_ticket_not_saved());
        return true;
      }
      await offlineOutbox.capture(
        { kind: 'kds.itemStatus', payload: { orderId: o.id, itemIds: ids, status: to } },
        { orderPending: true },
      );
    } catch (e) {
      toast.error(m.kds_couldnt_update({ name: shortNumber(o) }), {
        description: e instanceof OfflineBlockedError ? e.message : (e as Error)?.message,
      });
      return false;
    }
    return true;
  }

  // ── Item actions ─────────────────────────────────────────────────────
  async function moveItem(
    o: OrderView,
    l: OrderLine,
    to: 'pending' | 'preparing' | 'ready' | 'served',
  ) {
    const key = k(o.id, l.id);
    if (busy.has(key)) return;
    if (!canMoveItem(l.status, to, o.status)) return;
    busy.add(key);
    const previous = overrides.get(key);
    overrides.set(key, to);
    if (await offlineBump(o, [l.id], to)) {
      if (to === 'pending') {
        if (previous === undefined) overrides.delete(key);
        else overrides.set(key, previous);
      }
      busy.delete(key);
      return;
    }
    try {
      await setItemStatus(client, businessId, o.id, l.id, to);
    } catch (e) {
      if (previous === undefined) overrides.delete(key);
      else overrides.set(key, previous);
      report(e, m.kds_couldnt_update({ name: l.name }));
    } finally {
      busy.delete(key);
      refresh();
    }
  }

  async function bulk(o: OrderView, to: 'preparing' | 'ready') {
    const ids = kdsBulkLineIds(o.lines, to);
    if (ids.length === 0) return;
    const keys = ids.map((id) => k(o.id, id));
    for (const key of keys) {
      busy.add(key);
      overrides.set(key, to);
    }
    if (await offlineBump(o, ids, to)) {
      for (const key of keys) busy.delete(key);
      return;
    }
    try {
      await setItemsStatus(client, businessId, o.id, ids, to);
    } catch (e) {
      for (const key of keys) overrides.delete(key);
      report(e, m.kds_couldnt_update({ name: shortNumber(o) }));
    } finally {
      for (const key of keys) busy.delete(key);
      refresh();
    }
  }

  function report(e: unknown, title: string) {
    const f = classifyWrite(e);
    if (f.kind === 'changed') toast.info(m.kds_changed_elsewhere());
    else if (f.kind === 'read-only') toast.warning(m.kds_read_only(), { description: f.message });
    else if (f.kind === 'rate-limited') toast.warning(m.kds_too_fast({ seconds: f.retryAfter }));
    else
      toast.error(title, {
        description: f.message === 'Bad Request' ? m.kds_already_served() : f.message,
      });
  }

  // ── Complete with a 3 s undo (decision 2026-10-07) ───────────────────
  const completing = new SvelteMap<string, number>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  function complete(o: OrderView) {
    if (completing.has(o.id)) return;
    completing.set(o.id, Date.now() + KDS_COMPLETE_UNDO_MS);
    timers.set(
      o.id,
      setTimeout(async () => {
        timers.delete(o.id);
        if (kdsOffline && offlineOutbox.runtime) {
          // Offline too the kitchen marks it done (served); the till takes
          // the money, and paying in full closes it.
          try {
            if (await adoptTicket(o.id)) {
              await offlineOutbox.capture(
                { kind: 'order.status', payload: { orderId: o.id, status: 'serving' } },
                { orderPending: true },
              );
              track('kds_ticket_bumped');
            }
          } catch (e) {
            toast.error(m.kds_couldnt_complete({ order: shortNumber(o) }), {
              description: e instanceof OfflineBlockedError ? e.message : (e as Error)?.message,
            });
          } finally {
            completing.delete(o.id);
          }
          return;
        }
        try {
          // Kitchen done, not closed (QA P0-1): a paid order closes on the
          // server, an unpaid one stays open and payable.
          await setOrderStatus(client, businessId, o.id, 'serving');
          track('kds_ticket_bumped');
        } catch (e) {
          report(e, m.kds_couldnt_complete({ order: shortNumber(o) }));
        } finally {
          completing.delete(o.id);
          refresh();
        }
      }, KDS_COMPLETE_UNDO_MS),
    );
  }
  function undo(orderId: string) {
    const t = timers.get(orderId);
    if (!t) return;
    clearTimeout(t);
    timers.delete(orderId);
    completing.delete(orderId);
  }
  $effect(() => () => {
    for (const t of timers.values()) clearTimeout(t);
  });

  // ── Item menu (Back, Served) ─────────────────────────────────────────
  let menuFor = $state<{ order: OrderView; line: OrderLine } | null>(null);
  const menuOpen = $derived(menuFor !== null);

  // ── Ticket mapping ───────────────────────────────────────────────────
  /**
   * A long ticket would be cut off at the column foot. It is split into
   * blocks of at most a column's worth of lines; each block after the first
   * carries a "27 · continued" header (brief §9.1, KDS01), and the action
   * sits on the last block. A short remainder isn't split off on its own.
   */
  const BLOCK_LINES: Record<KdsTextSize, number> = { m: 9, l: 7, xl: 6 };
  function ticketBlocks(items: TicketItem[]): TicketItem[][] {
    const max = BLOCK_LINES[size];
    if (items.length <= max + 2) return [items];
    const blocks: TicketItem[][] = [];
    for (let i = 0; i < items.length; i += max) blocks.push(items.slice(i, i + max));
    const tail = blocks.at(-1)!;
    if (blocks.length > 1 && tail.length < 3) blocks[blocks.length - 2]!.push(...blocks.pop()!);
    return blocks;
  }

  function ticketItems(o: OrderView): TicketItem[] {
    return o.lines.map((l) => {
      const forward = nextItemStep(l.status);
      const canAct = access.act && !completing.has(o.id);
      return {
        id: l.id,
        quantity: l.quantity,
        // The kitchen's language (i18n PR 4): the menu's Hindi / Marathi
        // name when the line has one, else the stored name.
        name: localizedMenuName(l, i18n.locale),
        // CQ-20 (R-24): the FSSAI veg / non-veg mark, as sold.
        veg: l.veg,
        options: l.options,
        note: l.notes,
        status: l.status,
        statusLabel: itemStatusLabel(l.status),
        busy: busy.has(k(o.id, l.id)),
        actionable: canAct && !!forward && canMoveItem(l.status, forward, o.status),
        hasMenu: canAct && (!!previousItemStep(l.status) || l.status === 'ready'),
      };
    });
  }

  // ── Keyboard and bump bars (brief §13) ───────────────────────────────
  let selected = $state(0);
  let selectedItem = $state<number | null>(null);
  /** Selection outlines show only once the keyboard or a bump bar is used. */
  let keyboard = $state(false);
  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (menuOpen || recentOpen || navOpen) return;
    const list = shown;
    const o = list[selected];
    const key = e.key.toLowerCase();
    if (/^[1-9]$/.test(e.key)) {
      selected = Math.min(list.length - 1, Number(e.key) - 1);
      selectedItem = null;
    } else if (e.key === 'ArrowRight') selected = Math.min(list.length - 1, selected + 1);
    else if (e.key === 'ArrowLeft') selected = Math.max(0, selected - 1);
    else if (e.key === 'ArrowDown' && o)
      selectedItem = selectedItem === null ? 0 : Math.min(o.lines.length - 1, selectedItem + 1);
    else if (e.key === 'ArrowUp' && o)
      selectedItem = selectedItem === null ? null : selectedItem === 0 ? null : selectedItem - 1;
    else if ((e.key === 'Enter' || e.key === ' ') && o && access.act) {
      const l = selectedItem !== null ? o.lines[selectedItem] : null;
      if (l) {
        const f = nextItemStep(l.status);
        if (f) void moveItem(o, l, f);
      } else footerAction(o)?.run();
    } else if (key === 'b' && o && selectedItem !== null && access.act) {
      const l = o.lines[selectedItem];
      const p = l ? previousItemStep(l.status) : null;
      if (l && p) void moveItem(o, l, p);
    } else if (key === 'u' && o) undo(o.id);
    else if (key === 'a') toggleAllDay();
    else if (key === 'f') void toggleFullscreen();
    else if (key === 'm') toggleMute();
    else return;
    keyboard = true;
    e.preventDefault();
  }
  $effect(() => {
    if (selected >= shown.length) selected = Math.max(0, shown.length - 1);
  });

  function footerAction(
    o: OrderView,
  ): { label: string; variant: 'primary' | 'outline'; run: () => void } | null {
    const r = deriveReadiness(o.lines);
    const action = kdsTicketAction(r, {
      act: access.act,
      station: !!station,
      canComplete: access.complete && canMoveOrder(o.status, 'serving', o.orderType),
    });
    if (action === 'start')
      return {
        label: r.pending === r.total ? m.kds_start_all() : m.kds_start_more({ count: r.pending }),
        variant: 'primary',
        run: () => bulk(o, 'preparing'),
      };
    // CE-9: one tap for the whole ticket, not one per line, then Complete.
    if (action === 'ready')
      return station
        ? { label: m.kds_station_ready(), variant: 'outline', run: () => bulk(o, 'ready') }
        : { label: m.kds_all_ready(), variant: 'primary', run: () => bulk(o, 'ready') };
    if (action === 'complete')
      return { label: m.kds_complete(), variant: 'primary', run: () => complete(o) };
    return null;
  }

  // ── Kiosk (pwa-brief §4.6, PWA-08) ───────────────────────────────────
  // The screen stays on, and the page reloads once a day at 04:00 and after
  // a deploy, never while a ticket is being bumped or counting down to
  // Complete. The station filter is a device key, so it survives the reload.
  useWakeLock();
  useKioskReload(
    () => timezone,
    () => busy.size > 0 || completing.size > 0,
  );

  // ── Chrome ───────────────────────────────────────────────────────────
  let navOpen = $state(false);
  const canFullscreen = useFullscreenAvailable();
  let recentOpen = $state(false);
  let fullscreen = $state(false);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast.info(m.kds_fullscreen_unavailable());
    }
  }
  $effect(() => {
    const sync = () => (fullscreen = !!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  });
  function toggleMute() {
    muted = !muted;
    writeFlag(storage, 'kdsMuted', muted);
  }
  function toggleAllDay() {
    allDayOpen = !allDayOpen;
    writeFlag(storage, 'kdsAllDay', allDayOpen);
  }
  function setTheme(t: KdsTheme) {
    themePref = t;
    writeKdsTheme(storage, t);
  }
  function setText(s: KdsTextSize | null) {
    textPref = s;
    writeKdsTextSize(storage, s);
  }

  const recent = createQuery(() => {
    const today = dateKey(Date.now(), { timeZone: timezone });
    return {
      queryKey: [...ordersKeys.recent(businessId), today],
      queryFn: () =>
        fetchOrders(
          client,
          businessId,
          { status: 'completed', by: 'completed', from: today, to: today, limit: 50, offset: 0 },
          timezone,
        ),
      enabled: recentOpen,
      staleTime: 0,
    };
  });
  /** When the kitchen was done with it: served (still open) or closed. */
  const doneAt = (o: OrderView) => (o.status === 'serving' ? o.servedAt : o.completedAt);
  const recentList = $derived.by(() => {
    // Kitchen done but not paid yet (`serving`, still on the board's feed)
    // and closed today, newest first; one row per order.
    const seen = new Set<string>();
    return [...(board ?? []).filter((o) => o.status === 'serving'), ...(recent.data?.orders ?? [])]
      .filter((o) => {
        const at = doneAt(o);
        if (!at || seen.has(o.id)) return false;
        seen.add(o.id);
        return (
          now.current - Date.parse(at) <= KDS_RECENT_MINUTES * 60_000 &&
          // An order of only ready-to-serve lines was never the kitchen's.
          o.lines.some((l) => !l.readyToServe)
        );
      })
      .sort((a, b) => Date.parse(doneAt(b) ?? '') - Date.parse(doneAt(a) ?? ''));
  });
  // BE-ORD-08 Recall: an order completed in the last 10 minutes goes back
  // on the board as ready (food sent back, bumped by mistake). The 3 s Undo
  // before Complete still covers the instant mistake.
  const RECALL_MINUTES = 10;
  const canRecall = (o: OrderView) => {
    const at = doneAt(o);
    return access.act && !!at && now.current - Date.parse(at) < RECALL_MINUTES * 60_000;
  };
  const recalling = new SvelteSet<string>();
  async function recall(o: OrderView) {
    if (recalling.has(o.id)) return;
    recalling.add(o.id);
    try {
      await recallOrder(client, businessId, o.id, 'kds');
      toast.success(m.kds_recalled({ order: shortNumber(o) }), {
        description: m.kds_recalled_ready(),
      });
      refresh();
    } catch (e) {
      const f = classifyWrite(e);
      toast.error(m.kds_couldnt_recall({ order: shortNumber(o) }), { description: f.message });
      void recent.refetch();
    } finally {
      recalling.delete(o.id);
    }
  }

  async function kot(o: OrderView) {
    if (kdsOffline) {
      // Offline the reprint comes from this device's printers (default 19).
      try {
        const local = await adoptTicket(o.id);
        if (!local) throw new Error(m.kds_ticket_not_saved_sentence());
        const out = await printOfflineKot(
          local,
          { client, businessId, businessName, timezone, staffName: null },
          { reprint: true },
        );
        if (out.problem) toast.error(out.problem);
        else toast.success(m.kds_kot_reprinted_here({ order: shortNumber(o) }));
      } catch (e) {
        toast.error(m.kds_couldnt_reprint(), {
          description: e instanceof OfflineBlockedError ? e.message : (e as Error)?.message,
        });
      }
      return;
    }
    try {
      await reprintKot(client, businessId, o.id);
      toast.success(m.kds_kot_sent({ order: shortNumber(o) }));
    } catch (e) {
      toast.error(m.kds_couldnt_reprint(), { description: toPresentedError(e).message });
    }
  }

  const clock = $derived(timeLabel(new Date(now.current).toISOString(), timezone));
  const refusal = $derived(live.state.refusal);
  const stationOptions = $derived([
    { value: 'all', label: m.kds_all_stations() },
    ...(stations.data ?? []).filter((s) => s.isActive).map((s) => ({ value: s.id, label: s.name })),
  ]);
  const stationTone = $derived(
    station
      ? ((stations.data ?? []).filter((s) => s.isActive).findIndex((s) => s.id === station.id) %
          8) +
          1
      : null,
  );
</script>

<svelte:window onkeydown={onKey} onpointerdown={() => (keyboard = false)} />
{#if offlineOutbox.runtime}
  <SyncSheet open={syncOpen} timeZone={timezone} role={null} onOpenChange={(o) => (syncOpen = o)} />
{/if}

<div class="flex h-dvh flex-col bg-background text-foreground" data-kds data-size={size}>
  <!-- Top bar (brief §9.1) -->
  <header class="flex h-16 shrink-0 items-center gap-3 border-b px-3 sm:px-4">
    <IconButton
      label={m.kds_menu()}
      icon="nav-menu"
      size="touch"
      onclick={() => (navOpen = true)}
    />
    <h1 class="sr-only">{m.kds_title_sr({ business: businessName })}</h1>
    {#if stations.isSuccess && stationOptions.length > 1}
      <Field.Root class="w-44 gap-0">
        <Field.Label class="sr-only">{m.kds_station()}</Field.Label>
        <Select
          value={stationId ?? 'all'}
          options={stationOptions}
          onValueChange={chooseStation}
          class="h-12"
        />
      </Field.Root>
    {:else if stations.isError && !planRequired && !offlineState.active}
      <span class="text-[0.8125rem] text-muted-foreground"
        >{m.kds_stations_error({ message: toPresentedError(stations.error).message })}</span
      >
    {:else}
      <span class="hidden text-base font-semibold sm:inline">{m.kds_kitchen()}</span>
    {/if}
    {#if !planRequired}
      <SegmentedControl
        aria-label={m.kds_show()}
        size="touch"
        bind:value={filter}
        class="max-md:hidden"
        options={[
          { value: 'all', label: m.common_all(), count: counts.all },
          { value: 'new', label: m.kds_filter_new(), count: counts.new },
          { value: 'cooking', label: m.kds_filter_cooking(), count: counts.cooking },
          { value: 'ready', label: m.orders_status_ready(), count: counts.ready },
        ]}
      />
    {/if}
    <span class="ml-auto flex items-center gap-1">
      {#if offlineOutbox.runtime}
        <!-- One indicator: the outbox's one speaks for the connection too. -->
        <SyncIndicator timeZone={timezone} touch compact onOpen={() => (syncOpen = true)} />
      {:else}
        <ConnectionIndicator
          state={offlineMode.readOnly ? 'offline' : live.indicator}
          pollSeconds={10}
          saved={saved.current?.text ?? null}
          compact={!saved.current}
          class={saved.current ? undefined : 'max-sm:hidden'}
        />
      {/if}
      <span class="px-2 text-xl font-semibold tabular-nums max-sm:hidden">{clock}</span>
      {#if !planRequired}
        <SoundGate
          state={sounds.state}
          {muted}
          quiet={sounds.remembered}
          onEnable={() => sounds.unlock()}
          onToggleMute={toggleMute}
        />
        <Button
          variant={allDayOpen ? 'secondary' : 'ghost'}
          size="touch"
          aria-pressed={allDayOpen}
          class="max-lg:hidden"
          onclick={toggleAllDay}
        >
          <Icon name="all-day" class="size-5" />{m.kds_all_day()}
        </Button>
        <Button
          variant="ghost"
          size="touch"
          class="max-lg:hidden"
          onclick={() => (recentOpen = true)}
        >
          <Icon name="history" class="size-5" />{m.kds_recent()}
        </Button>
      {/if}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton {...props} label={m.kds_display_settings()} icon="more" size="touch" />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="min-w-56">
          <DropdownMenu.Item class="lg:hidden" onSelect={toggleAllDay}
            >{allDayOpen ? m.kds_hide_all_day() : m.kds_show_all_day()}</DropdownMenu.Item
          >
          <DropdownMenu.Item class="lg:hidden" onSelect={() => (recentOpen = true)}
            >{m.kds_recently_done()}</DropdownMenu.Item
          >
          {#if canFullscreen.current}
            <DropdownMenu.Item onSelect={toggleFullscreen}
              >{fullscreen ? m.kds_exit_fullscreen() : m.kds_fullscreen()}</DropdownMenu.Item
            >
          {/if}
          <DropdownMenu.Separator />
          <p class="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
            {m.kds_text_size()}
          </p>
          {#each [[null, m.kds_text_auto], ['m', m.kds_text_m], ['l', m.kds_text_l], ['xl', m.kds_text_xl]] as const as [value, label] (value ?? 'auto')}
            <DropdownMenu.Item onSelect={() => setText(value)}>
              <Icon name="check" class={cn('size-4', textPref !== value && 'invisible')} />{label()}
            </DropdownMenu.Item>
          {/each}
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            <Icon name={theme === 'dark' ? 'light' : 'theme'} class="size-4" />{theme === 'dark'
              ? m.kds_light_screen()
              : m.kds_dark_screen()}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </span>
  </header>

  <div class="flex items-center gap-2 border-b px-3 py-2 md:hidden">
    <SegmentedControl
      aria-label={m.kds_show()}
      size="touch"
      block
      bind:value={filter}
      options={[
        { value: 'all', label: m.common_all(), count: counts.all },
        { value: 'new', label: m.kds_filter_new(), count: counts.new },
        { value: 'cooking', label: m.kds_filter_cooking(), count: counts.cooking },
        { value: 'ready', label: m.orders_status_ready(), count: counts.ready },
      ]}
    />
  </div>

  {#if kitchenLinkLost}
    <!-- LAN-02 (§10.5): the hub can't be reached while offline. -->
    <p
      class="flex items-center gap-2 border-b bg-warning-soft px-4 py-3 text-base font-medium text-warning-soft-foreground"
      role="status"
      data-kitchen-link-lost
    >
      <Icon name="wifi-off" size={20} />{m.kds_link_lost()}
    </p>
  {:else if offlineMode.readOnly}
    <!-- A cold offline start (READ-08): saved tickets, nothing can change. -->
    <OfflineBanner touch />
  {:else if !access.act}
    <p class="flex items-center gap-2 border-b bg-muted px-4 py-2 text-sm text-muted-foreground">
      <Icon name="eye" class="size-4" />{m.kds_view_only()}
    </p>
  {/if}

  <div class="flex min-h-0 flex-1">
    <main class="relative min-w-0 flex-1 max-md:overflow-y-auto" aria-label={m.kds_tickets()}>
      {#if saved.current?.note}
        <p
          class="border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
          role="status"
        >
          <Icon name="info" size={16} class="mr-1.5 inline" />{saved.current.note}
        </p>
      {/if}
      {#if refusal === 'BUSINESS_SUSPENDED' || refusal === 'BUSINESS_DELETED'}
        <div class="p-8">
          <EmptyState
            icon="forbidden"
            title={m.kds_suspended_title()}
            description={m.kds_suspended_body()}
            align="start"
          />
        </div>
      {:else if planRequired}
        <div class="p-8">
          <EmptyState
            icon="kitchen"
            title={m.kds_plan_title()}
            description={m.kds_plan_body()}
            align="start"
          >
            {#snippet actions()}<Button size="touch" href="/dashboard/billing"
                >{m.kds_see_plans()}</Button
              >{/snippet}
          </EmptyState>
        </div>
      {:else if refusal === 'FORBIDDEN'}
        <div class="p-8">
          <EmptyState
            icon="forbidden"
            title={m.kds_forbidden_title()}
            description={m.kds_forbidden_body()}
            align="start"
          />
        </div>
      {:else if stationGone}
        <div class="p-8">
          <EmptyState
            icon="kitchen"
            title={m.kds_station_gone_title()}
            description={m.kds_station_gone_body()}
            align="start"
          >
            {#snippet actions()}<Button size="touch" onclick={() => chooseStation('all')}
                >{m.kds_show_all_stations()}</Button
              >{/snippet}
          </EmptyState>
        </div>
      {:else if tickets.isPending && !hubBoard}
        <div class="kds-columns h-full p-4" aria-busy="true">
          <span class="sr-only">{m.kds_loading_tickets()}</span>
          {#each [0, 1, 2, 3, 4, 5, 6, 7] as i (i)}
            <div class="mb-3 break-inside-avoid overflow-hidden rounded-2xl border bg-card">
              <div class="flex flex-col gap-2 bg-muted p-4">
                <Skeleton class="h-7 w-20" /><Skeleton class="h-4 w-32" />
              </div>
              <div class="flex flex-col gap-3 p-4">
                <Skeleton class="h-6 w-full" /><Skeleton class="h-6 w-3/4" /><Skeleton
                  class="h-6 w-5/6"
                />
              </div>
            </div>
          {/each}
        </div>
      {:else if tickets.isError && !board}
        <div class="p-8">
          <ErrorState
            title={m.kds_couldnt_load_tickets()}
            message={m.kds_load_error_retrying({
              message: toPresentedError(tickets.error).message,
            })}
            onRetry={() => tickets.refetch()}
            class="items-start text-left"
          />
        </div>
      {:else if shown.length === 0}
        <div class="flex h-full items-center justify-center p-8">
          <EmptyState
            icon="kitchen"
            title={filter === 'all' ? m.kds_all_caught_up() : m.kds_nothing_here()}
            description={filter === 'all' ? m.kds_empty_all() : m.kds_empty_filter()}
          />
        </div>
      {:else}
        <div class="kds-columns h-full overflow-x-auto overflow-y-hidden p-4" data-kds-columns>
          {#each shown as o, i (o.id)}
            {@const elapsed = now.current - Date.parse(o.createdAt)}
            {@const late = lateByMinutes(o.targetAt, now.current)}
            {@const action = footerAction(o)}
            {@const until = completing.get(o.id)}
            {@const blocks = ticketBlocks(ticketItems(o))}
            {#each blocks as block, b (b)}
              {@const last = b === blocks.length - 1}
              <div class="mb-3 break-inside-avoid">
                <KitchenTicket
                  continued={b > 0}
                  number={shortNumber(o)}
                  place={placeLabel(o)}
                  elapsed={elapsedClock(o.createdAt, now.current)}
                  ageText={ageText(o.createdAt, now.current)}
                  band={ageBand(elapsed)}
                  late={late ? m.kds_late_by({ minutes: late }) : null}
                  priority={o.priority === 'urgent' || o.priority === 'high' ? o.priority : null}
                  source={appOrderLabel(o) ?? sourceLabel(o)}
                  sourceTone={appSourceTone(o)}
                  placedAt={timeLabel(o.createdAt, timezone)}
                  round={orderKotRound(o.lines)}
                  items={block}
                  {size}
                  viewOnly={!access.act}
                  selected={b === 0 && keyboard && i === selected && selectedItem === null}
                  selectedItemId={keyboard && i === selected && selectedItem !== null
                    ? (o.lines[selectedItem]?.id ?? null)
                    : null}
                  fresh={b === 0 && fresh.has(o.id)}
                  {stationTone}
                  hasFooter={last && (!!until || !!action)}
                  metaText={last && o.station && o.station.otherPendingItems > 0
                    ? m.kds_waiting_other_stations({ count: o.station.otherPendingItems })
                    : null}
                  onstep={(item) => {
                    const line = o.lines.find((l) => l.id === item.id);
                    const f = line ? nextItemStep(line.status) : null;
                    if (line && f) void moveItem(o, line, f);
                  }}
                  onmenu={(item) => {
                    const line = o.lines.find((l) => l.id === item.id);
                    if (line) menuFor = { order: o, line };
                  }}
                >
                  {#snippet footer()}
                    {#if until}
                      {@const left = Math.max(0, Math.ceil((until - now.current) / 1000))}
                      <Button
                        variant="outline"
                        size="touch"
                        block
                        class="relative overflow-hidden"
                        onclick={() => undo(o.id)}
                      >
                        <span
                          class="absolute inset-x-0 bottom-0 h-1 origin-left animate-drain bg-primary-ink"
                          aria-hidden="true"
                        ></span>
                        {m.kds_completing_undo({ seconds: left })}
                      </Button>
                    {:else if action}
                      <Button
                        variant={action.variant}
                        size="touch"
                        block
                        class="text-base"
                        onclick={action.run}>{action.label}</Button
                      >
                    {/if}
                  {/snippet}
                </KitchenTicket>
              </div>
            {/each}
          {/each}
        </div>
      {/if}
    </main>

    {#if allDayOpen && !planRequired}
      <aside
        aria-label={m.kds_all_day_counts()}
        class="flex w-80 shrink-0 flex-col border-l max-lg:hidden"
      >
        <h2 class="flex h-14 items-center border-b px-5 text-lg font-semibold">
          {m.kds_all_day()}
        </h2>
        <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {#each [['new', m.kds_filter_new, allDay.queued], ['cooking', m.kds_filter_cooking, allDay.cooking]] as const as [id, label, rows] (id)}
            <section class="mb-6 flex flex-col gap-2">
              <h3
                class="flex items-baseline justify-between text-sm font-semibold text-muted-foreground"
              >
                {label()}<span class="tabular-nums"
                  >{m.kds_items_count({ count: rows.reduce((n, [, q]) => n + q, 0) })}</span
                >
              </h3>
              {#if rows.length === 0}
                <p class="text-sm text-muted-foreground">{m.kds_nothing()}</p>
              {:else}
                <ul class="flex flex-col divide-y">
                  {#each rows as [name, qty] (name)}
                    <li class="flex items-baseline gap-3 py-2 text-lg leading-7">
                      <span class="w-9 shrink-0 font-bold tabular-nums">{qty}</span><span
                        class="min-w-0 font-medium">{name}</span
                      >
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>
          {/each}
        </div>
      </aside>
    {/if}
  </div>
</div>

<!-- Item menu: big buttons, no tiny popover for wet hands. -->
<Dialog.Root open={menuOpen} onOpenChange={(v) => !v && (menuFor = null)}>
  <Dialog.Content class="max-w-sm">
    {#if menuFor}
      {@const { order: mo, line: ml } = menuFor}
      {@const back = previousItemStep(ml.status)}
      <Dialog.Header>
        <Dialog.Title>{ml.quantity} × {ml.name}</Dialog.Title>
        <Dialog.Description
          >{m.kds_item_menu_desc({
            order: shortNumber(mo),
            status: itemStatusLabel(ml.status),
          })}</Dialog.Description
        >
      </Dialog.Header>
      <div class="flex flex-col gap-2">
        {#if ml.status === 'ready' && canMoveItem('ready', 'served', mo.status)}
          <Button
            size="touch"
            class="h-14 text-base"
            onclick={() => {
              void moveItem(mo, ml, 'served');
              menuFor = null;
            }}
          >
            <Icon name="served" class="size-5" />{m.orders_status_serving()}
          </Button>
        {/if}
        {#if back}
          <Button
            variant="outline"
            size="touch"
            class="h-14 text-base"
            onclick={() => {
              void moveItem(mo, ml, back);
              menuFor = null;
            }}
          >
            <Icon name="undo" class="size-5" />{back === 'pending'
              ? m.kds_back_to_queued()
              : m.kds_back_to_preparing()}
          </Button>
        {/if}
        {#if access.reprintKot}
          <Button
            variant="ghost"
            size="touch"
            class="h-14 text-base"
            onclick={() => {
              void kot(mo);
              menuFor = null;
            }}
          >
            <Icon name="printer" class="size-5" />{m.kds_reprint_kot()}
          </Button>
        {/if}
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<Sheet.Root bind:open={recentOpen}>
  <Sheet.Content side="right" class="flex w-[min(26rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 pt-6 pb-4">
      <Sheet.Title>{m.kds_recently_done()}</Sheet.Title>
      <Sheet.Description
        >{m.kds_recent_desc({
          minutes: KDS_RECENT_MINUTES,
          recall: RECALL_MINUTES,
        })}</Sheet.Description
      >
    </Sheet.Header>
    <div class="min-h-0 flex-1 overflow-y-auto px-6 py-2">
      {#if recent.isPending}
        <Skeleton class="my-3 h-16 w-full" />
      {:else if recent.isError}
        <ErrorState
          level={3}
          title={m.kds_couldnt_load()}
          message={toPresentedError(recent.error).message}
          onRetry={() => recent.refetch()}
          class="items-start text-left"
        />
      {:else if recentList.length === 0}
        <p class="py-6 text-sm text-muted-foreground">
          {m.kds_recent_empty({ minutes: KDS_RECENT_MINUTES })}
        </p>
      {:else}
        <ul class="flex flex-col divide-y">
          {#each recentList as o (o.id)}
            <li class="flex items-center justify-between gap-3 py-3">
              <span class="flex min-w-0 flex-col">
                <span class="text-lg font-semibold tabular-nums">{shortNumber(o)}</span>
                <span class="text-sm text-muted-foreground"
                  >{m.kds_done_at({
                    place: placeLabel(o),
                    time: timeLabel(doneAt(o), timezone),
                  })}</span
                >
              </span>
              <span class="flex shrink-0 items-center gap-2">
                {#if canRecall(o)}
                  <Button
                    variant="outline"
                    size="touch"
                    disabled={recalling.has(o.id)}
                    aria-busy={recalling.has(o.id)}
                    aria-label={m.kds_recall_order({ order: shortNumber(o) })}
                    onclick={() => recall(o)}
                    ><Icon name="undo" class="size-5" />{m.kds_recall()}</Button
                  >
                {/if}
                {#if access.reprintKot}
                  <IconButton
                    label={m.kds_reprint_kot_for({ order: shortNumber(o) })}
                    icon="printer"
                    variant="ghost"
                    size="touch"
                    onclick={() => kot(o)}
                  />
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>

<TillNavSheet
  open={navOpen}
  {businessName}
  {businessLogo}
  groups={nav.groups}
  tillHref="{tenant}/kitchen-display/orders"
  homeHref="{tenant}/dashboard"
  unsent={false}
  surfaceLabel={m.nav_kds()}
  leaveLabel={m.kds_leave()}
  destinations={[
    {
      id: 'hall',
      label: m.kds_hall_board(),
      icon: 'store',
      onSelect: () => goto(`${tenant}/kitchen-display/status`),
    },
    {
      id: 'orders',
      label: m.nav_orders(),
      icon: 'orders',
      onSelect: () => goto(`${tenant}/orders`),
    },
  ]}
  onOpenChange={(v) => (navOpen = v)}
/>

<style>
  /* Tickets fill a column top to bottom, then the next one; overflow scrolls sideways (KDS01). */
  .kds-columns {
    column-width: 18.5rem;
    column-gap: 0.75rem;
    column-fill: balance;
  }
  [data-size='l'] .kds-columns {
    column-width: 22rem;
  }
  [data-size='xl'] .kds-columns {
    column-width: 25rem;
  }
  /* A phone is for checking, not a station: one column that scrolls down. */
  @media (max-width: 767px) {
    .kds-columns {
      columns: 1;
      height: auto;
      min-height: 100%;
      overflow-x: hidden;
      overflow-y: auto;
    }
  }
</style>
