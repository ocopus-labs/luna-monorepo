<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    browserStorage,
    createTable,
    deleteTable,
    endTableSession,
    fetchOrder,
    findFreePosition,
    legacyLayouts,
    localSeats,
    fetchFloorAreasRaw,
    floorAreasSelect,
    floorKeys,
    readFlag,
    readFloorView,
    readTablesSection,
    readTablesSort,
    seatReservation,
    seatWaitlistEntry,
    seatWalkIn,
    setTableStatus,
    tableFit,
    tableSections,
    tablesKeys,
    updateTable,
    writeFlag,
    writeFloorView,
    writeTablesSection,
    writeTablesSort,
    type OrderView,
    type TableInput,
    type TableView,
    type TablesSort,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { persisted } from '$lib/local/persisted';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { nextTableNumber } from '@ocopus/domain/browser';
  import {
    Button,
    ConfirmDialog,
    ConnectionIndicator,
    Dialog,
    DropdownMenu,
    ErrorState,
    Field,
    FloorCanvas,
    Icon,
    IconButton,
    Input,
    PageEmpty,
    PageHeader,
    QuantityStepper,
    RadioGroup,
    SegmentedControl,
    Select,
    Sheet,
    Skeleton,
    TableTile,
    cn,
    toast,
  } from '@ocopus/ui';
  import { floorImageHref } from '$lib/media/image';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import TableMoveSheet from '$lib/orders/detail/TableMoveSheet.svelte';
  import AddPartyForm from '$lib/tables/AddPartyForm.svelte';
  import { writeMessage } from '$lib/tables/errors';
  import {
    canvasAreaOf,
    floorTable,
    spreadStacked,
    tileFacts,
    tileMoney,
  } from '$lib/tables/format';
  import HostRail, { type RailParty } from '$lib/tables/HostRail.svelte';
  import { inField, useMedia } from '$lib/tables/media.svelte';
  import QrDialog from '$lib/tables/QrDialog.svelte';
  import ReservationSheet from '$lib/tables/ReservationSheet.svelte';
  import TableDetails from '$lib/tables/TableDetails.svelte';
  import TableEditor from '$lib/tables/TableEditor.svelte';
  import FloorEditor from '$lib/tables/FloorEditor.svelte';
  import {
    dayReservationsQuery,
    getTablesWorkspace,
    refreshFloor,
    tableStatsQuery,
    tablesQuery,
    waitlistQuery,
  } from '$lib/tables/workspace';
  import { compactMinutes } from '$lib/tables/format';
  import RichText from '$lib/i18n/RichText.svelte';
  import { tableStatusLabel } from '$lib/i18n/labels';
  import { slot } from '$lib/i18n/rich';
  import { serviceCalls, tableCallBadge } from '$lib/service-calls/state.svelte';
  import { tableBadge } from '$lib/tables/waiting-badge';

  /**
   * The floor (tables-brief §4; PRD 05 TBL-FR-04..18, -41..45). A plan of the
   * room or tiles by section, the details panel for the selected table, the
   * host rail with today's bookings and the waitlist (≥ 1024, D2), seating
   * mode, and the layout editor for managers. Live through the orders room
   * (`table:updated` and order events), 30 s poll when not live.
   */
  const w = getTablesWorkspace();
  const t = $derived(w.page);
  const a = $derived(t.access);
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const refresh = () => refreshFloor(queryClient, t.businessId);
  const storage = browserStorage();

  const desk = useMedia('(min-width: 1024px)');
  const tablet = useMedia('(min-width: 768px)');
  const hostView = $derived(page.data.shellFocus === true);

  const tables = createQuery(() => tablesQuery(w));
  const stats = createQuery(() => tableStatsQuery(w));
  const today = $derived(w.today());
  const bookings = createQuery(() => dayReservationsQuery(w, today));
  const queue = createQuery(() => waitlistQuery(w));

  // ── View state ──────────────────────────────────────────────────────
  let view = $state<'plan' | 'cards'>(
    readFloorView(storage, typeof window === 'undefined' ? 1280 : window.innerWidth),
  );
  let sort = $state<TablesSort>(readTablesSort(storage));
  // Floor areas (PR #60) give the rooms, geometry and fixtures; the tables
  // query gives live status. A table's "section" on this page is its area.
  // Class A (read-layer-brief §3): the plan paints from this device, every
  // table stripped to the persisted allow-list, then refreshes.
  const areas = createQuery(() =>
    persisted(
      {
        queryKey: floorKeys.areas(t.businessId),
        queryFn: () => fetchFloorAreasRaw(w.client, t.businessId),
        select: floorAreasSelect(t.currency),
        refetchInterval: () => w.floor.poll(30_000),
        refetchOnWindowFocus: true,
        enabled: a.read,
      },
      w.queryClient,
    ),
  );
  const areaNames = $derived(
    new Map((areas.data?.layouts ?? []).map((l) => [l.area.id, l.area.name])),
  );
  // OFF-04b: a table this device seated (an order not sent yet) shows taken.
  const local = useLocalFigures(
    () => w.page.businessId,
    () => w.page.timezone,
  );
  const seats = $derived(localSeats(local.views));
  const offline = $derived(offlineState.active);
  const all = $derived(
    (tables.data ?? []).map((x) => {
      const id = areas.data?.areaOf.get(x.id);
      const name = id ? areaNames.get(id) : null;
      const seat = x.status === 'available' ? seats.get(x.id) : undefined;
      const seated = seat
        ? {
            ...x,
            status: 'occupied',
            session: {
              orderId: seat.orderId,
              orderNumber: seat.label,
              startedAt: seat.startedAt,
              guests: null,
              source: 'order',
              reservationId: null,
              totalMinor: seat.totalMinor,
              itemCount: seat.itemCount,
              openOrderCount: 1,
              // An unsynced offline sale: the server says when it is paid.
              paid: false,
            },
          }
        : x;
      return name ? { ...seated, section: name } : seated;
    }),
  );
  const sections = $derived(
    areas.data && areas.data.layouts.length
      ? areas.data.layouts.map((l) => l.area.name)
      : tableSections(all),
  );
  let section = $state<string | null>(readTablesSection(storage));
  const currentSection = $derived(
    section && sections.includes(section) ? section : (sections[0] ?? null),
  );
  const inSection = $derived(all.filter((x) => x.section === currentSection));
  let highlight = $state<'free' | 'seated' | 'booked' | 'out' | null>(null);
  /** The toolbar's width: below 44rem the Plan/Cards switch moves into ⋯ so the bar stays one row. */
  let barWidth = $state(0);
  const compactBar = $derived(barWidth > 0 && barWidth < 832);
  let findFocused = $state(false);
  let selectedId = $state<string | null>(page.url.searchParams.get('table'));
  const selected = $derived(all.find((x) => x.id === selectedId) ?? null);
  // Collapsed by default below 1440 px so the plan is never squeezed (user feedback 2026-10-07).
  let railFolded = $state(
    readFlag(storage, 'tablesRailFolded') ||
      (typeof window !== 'undefined' && window.innerWidth < 1440),
  );
  let railTab = $state<'bookings' | 'waitlist'>('bookings');
  const showRail = $derived(desk.matches && a.reservations.read && view === 'plan');

  function setView(v: 'plan' | 'cards') {
    view = v;
    writeFloorView(storage, v);
  }
  function setSection(s: string) {
    section = s;
    writeTablesSection(storage, s);
    if (selected && selected.section !== s) selectedId = null;
  }
  function select(id: string | null) {
    selectedId = id;
    editorOpen = false;
  }

  // ── Seating mode (brief §4.4) ───────────────────────────────────────
  let seating = $state<RailParty | null>(null);
  let seatShowAll = $state(false);
  let seatTarget = $state<string | null>(null);
  let seatBusy = $state(false);
  const seatParty = $derived(
    seating
      ? seating.kind === 'booking'
        ? seating.booking.partySize
        : seating.entry.partySize
      : 0,
  );
  const seatName = $derived(
    seating ? (seating.kind === 'booking' ? seating.booking.name : seating.entry.name) : '',
  );
  const seatPurpose = $derived(
    seating?.kind === 'booking' ? ('seat-booking' as const) : ('seat-waitlist' as const),
  );
  const fitsFor = (x: TableView) => {
    const f = tableFit(x, seatParty, seatPurpose);
    return f.fits || (seatShowAll && f.reason !== 'busy' && f.reason !== 'out');
  };
  const anyFits = $derived(seating ? all.some(fitsFor) : true);

  function startSeating(party: RailParty) {
    seating = party;
    seatShowAll = false;
    selectedId = null;
    seatTarget = party.kind === 'booking' ? party.booking.tableId : null;
    if (seatTarget) {
      const pre = all.find((x) => x.id === seatTarget);
      if (pre && pre.section !== currentSection) setSection(pre.section);
    }
  }
  function stopSeating() {
    seating = null;
    seatTarget = null;
  }
  async function confirmSeat() {
    if (!seating || !seatTarget) return;
    const target = all.find((x) => x.id === seatTarget);
    if (!target) return;
    seatBusy = true;
    try {
      if (seating.kind === 'booking')
        await seatReservation(w.client, t.businessId, seating.booking.id, target.id);
      else await seatWaitlistEntry(w.client, t.businessId, seating.entry.id, target.id);
      toast.success(m.tables_wait_seated_at({ name: seatName, table: target.name }), {
        description: m.tables_wait_no_order(),
        action: a.startOrder
          ? { label: m.tables_details_start_order(), onClick: () => startOrder(target) }
          : undefined,
      });
      const id = target.id;
      stopSeating();
      selectedId = id;
    } catch (failure) {
      toast.error(m.tables_layout_seat_failed(), { description: writeMessage(failure) });
    } finally {
      seatBusy = false;
      refresh();
      void queryClient.invalidateQueries({ queryKey: tablesKeys.waitlist(t.businessId) });
    }
  }

  // ── Table actions ───────────────────────────────────────────────────
  let busy = $state<string | null>(null);
  const startOrder = (x: TableView) => goto(`${t.tenant}/pos?table=${encodeURIComponent(x.id)}`);
  const openOrder = (id: string) => goto(`${t.tenant}/orders/${id}`);
  const pay = (id: string) => goto(`${t.tenant}/orders/${id}?pay=1`);
  const addItems = (id: string) => goto(`${t.tenant}/pos?addTo=${encodeURIComponent(id)}`);

  async function act(
    x: TableView,
    run: () => Promise<unknown>,
    success: string,
    undo?: () => Promise<unknown>,
  ) {
    busy = x.id;
    try {
      await run();
      toast.success(
        success,
        undo
          ? {
              action: {
                label: m.common_undo(),
                onClick: () =>
                  void undo().then(refresh, (e) =>
                    toast.error(m.tables_layout_undo_failed(), { description: writeMessage(e) }),
                  ),
              },
              duration: 5000,
            }
          : undefined,
      );
    } catch (failure) {
      // QA P1-4: the tile didn't know about an unpaid bill (stale); the
      // server asks a manager to confirm, so ask here rather than toast.
      if (failure instanceof ApiError && failure.code === 'TABLE_SESSION_UNPAID') {
        ending = {
          table: x,
          due: x.session?.totalMinor ?? 0n,
          order: x.session?.orderNumber ?? null,
        };
        endOpen = true;
        return;
      }
      toast.error(m.tables_layout_action_failed(), { description: writeMessage(failure) });
    } finally {
      busy = null;
      refresh();
    }
  }

  // Seat walk-in
  let walkIn = $state<TableView | null>(null);
  let walkInOpen = $state(false);
  let guests = $state(2);
  function openWalkIn(x: TableView) {
    walkIn = x;
    guests = Math.min(x.capacity, x.capacity <= 4 ? x.capacity : 2) || 1;
    walkInOpen = true;
  }
  async function seatWalkInNow() {
    const x = walkIn;
    if (!x) return;
    walkInOpen = false;
    await act(
      x,
      () => seatWalkIn(w.client, t.businessId, x.id, guests),
      m.tables_layout_walk_in_seated({ table: x.name, count: String(guests) }),
    );
  }

  // End & free (TBL-FR-09)
  let ending = $state<{ table: TableView; due: bigint; order: string | null } | null>(null);
  let endOpen = $state(false);
  function end(x: TableView, due: bigint | null, order: string | null) {
    if (due !== null && due > 0n) {
      ending = { table: x, due, order };
      endOpen = true;
      return;
    }
    void act(
      x,
      () => endTableSession(w.client, t.businessId, x.id),
      m.tables_layout_is_free({ table: x.name }),
      x.session?.orderId
        ? undefined
        : () => seatWalkIn(w.client, t.businessId, x.id, x.session?.guests ?? null),
    );
  }

  // Set status (TBL-FR-11)
  let statusFor = $state<TableView | null>(null);
  let statusOpen = $state(false);
  let statusValue = $state('available');
  let statusNote = $state('');
  function openStatus(x: TableView) {
    statusFor = x;
    statusValue = x.status === 'occupied' || x.status === 'reserved' ? 'maintenance' : x.status;
    statusNote = '';
    statusOpen = true;
  }
  async function saveStatus() {
    const x = statusFor;
    if (!x) return;
    statusOpen = false;
    const v = statusValue as 'available' | 'maintenance' | 'out_of_service';
    await act(
      x,
      () => setTableStatus(w.client, t.businessId, x.id, v, statusNote || undefined),
      m.tables_layout_status_set({
        table: x.name,
        status: tableStatusLabel(v).toLowerCase(),
      }),
    );
  }
  const setAvailable = (x: TableView) =>
    act(
      x,
      () => setTableStatus(w.client, t.businessId, x.id, 'available'),
      m.tables_layout_is_free({ table: x.name }),
    );

  async function seatBooking(x: TableView, reservationId: string) {
    await act(
      x,
      () => seatReservation(w.client, t.businessId, reservationId, x.id),
      m.tables_layout_seated_at({ table: x.name }),
    );
  }

  // QR
  let qrFor = $state<TableView | null>(null);
  let qrOpen = $state(false);
  const qrTable = $derived(qrFor ? (all.find((x) => x.id === qrFor!.id) ?? qrFor) : null);

  // Move (transfer) via the orders sheet
  let moveOrder = $state<OrderView | null>(null);
  let moveOpen = $state(false);
  let moveMode = $state<'transfer' | 'split' | 'merge'>('transfer');
  async function openMove(orderId: string) {
    try {
      moveOrder = await fetchOrder(w.client, t.businessId, orderId);
      moveMode = 'transfer';
      moveOpen = true;
    } catch (failure) {
      toast.error(m.tables_details_order_load_failed(), { description: writeMessage(failure) });
    }
  }

  // Reservations and waitlist sheets (from the rail)
  let bookingOpen = $state(false);
  let partyOpen = $state(false);

  // ── Edit layout (TBL-FR-42, -43) ────────────────────────────────────
  let editing = $state(false);
  let editorOpen = $state(false);
  let editorTable = $state<TableView | null>(null);
  let editorBusy = $state(false);

  function startEditing() {
    editing = true;
    stopSeating();
    selectedId = null;
    editorOpen = false;
  }
  function stopEditing() {
    editing = false;
    editorOpen = false;
  }
  function openEditor(x: TableView | null) {
    editorTable = x;
    editorOpen = true;
    if (x) selectedId = x.id;
  }
  const newDefaults = $derived({
    number: nextTableNumber(all.map((x) => x.number)),
    section: currentSection ?? '',
    ...findFreePosition(all, currentSection ?? 'Floor'),
  });
  async function saveTable(input: TableInput) {
    editorBusy = true;
    try {
      if (editorTable) {
        await updateTable(w.client, t.businessId, editorTable, input);
        toast.success(m.tables_layout_table_saved({ table: input.displayName.trim() }));
      } else {
        await createTable(w.client, t.businessId, input);
        toast.success(m.tables_floor_area_added({ name: input.displayName.trim() }));
        if (input.section.trim()) setSection(input.section.trim());
      }
      editorOpen = false;
      refresh();
    } finally {
      editorBusy = false;
    }
  }
  async function removeTable() {
    if (!editorTable) return;
    editorBusy = true;
    try {
      await deleteTable(w.client, t.businessId, editorTable.id);
      toast.success(m.tables_layout_table_deleted({ table: editorTable.name }));
      editorOpen = false;
      selectedId = null;
      refresh();
    } finally {
      editorBusy = false;
    }
  }

  // ── Plan data ───────────────────────────────────────────────────────
  const layouts = $derived(
    areas.data && areas.data.layouts.length ? areas.data.layouts : legacyLayouts(all),
  );
  const currentLayout = $derived(layouts.find((l) => l.area.name === currentSection) ?? null);
  const planArea = $derived(
    currentLayout
      ? canvasAreaOf(currentLayout.area)
      : { width: 1200, height: 800, grid: 20, background: null },
  );
  const planFixtures = $derived(
    (currentLayout?.items ?? [])
      .filter((i) => i.kind === 'fixture')
      .map((f) =>
        f.kind === 'fixture'
          ? {
              id: f.id,
              kind: f.fixture,
              x: f.x,
              y: f.y,
              width: f.width,
              height: f.height,
              rotation: f.rotation,
              label: f.label,
              color: f.color,
            }
          : (null as never),
      ),
  );
  const basePlan = $derived(
    spreadStacked(
      inSection.map((x) => {
        const base = floorTable(x, now.current, t.timezone, t.currency);
        return {
          ...base,
          fits: seating ? fitsFor(x) : undefined,
          dimmed: !seating && highlight !== null && base.tone !== highlight,
        };
      }),
      planArea.width,
    ),
  );
  // Guest calls (restroiq-gaps-brief §2, S2): a badge with a live timer on
  // the tables that called, ticking every second apart from the plan.
  const callClock = useNow(1000);
  const callBadges = $derived(
    new Map(
      [...new Set(serviceCalls.calls.map((c) => c.tableId))].map((id) => [
        id,
        tableCallBadge(serviceCalls.forTable(id), callClock.current, serviceCalls.skewMs),
      ]),
    ),
  );
  // CQ-12: a QR order waiting to be accepted marks its table too.
  const awaiting = $derived(new Map(all.map((x) => [x.id, x.awaitingApproval])));
  const badgeFor = (id: string) => tableBadge(callBadges.get(id), awaiting.get(id) ?? 0);
  const planTables = $derived(
    basePlan.map((b) => {
      const call = badgeFor(b.id);
      return call ? { ...b, call, description: `${b.description}, ${call.label}` } : b;
    }),
  );
  const planMode = $derived(seating ? ('seat' as const) : ('view' as const));

  function onPlanSelect(id: string) {
    if (seating) {
      seatTarget = id;
      return;
    }
    select(selectedId === id ? null : id);
  }

  // ── Cards ───────────────────────────────────────────────────────────
  const sortedCards = $derived(
    [...all].sort((p, q) => {
      if (sort === 'seated')
        return (
          (tileFacts(q, now.current, t.timezone).minutes ?? -1) -
          (tileFacts(p, now.current, t.timezone).minutes ?? -1)
        );
      if (sort === 'bill')
        return Number((q.session?.totalMinor ?? -1n) - (p.session?.totalMinor ?? -1n));
      return p.number.localeCompare(q.number, undefined, { numeric: true });
    }),
  );
  let find = $state('');
  const cardsShown = $derived(
    find.trim()
      ? sortedCards.filter((x) =>
          `${x.name} ${x.number}`.toLowerCase().includes(find.trim().toLowerCase()),
        )
      : sortedCards,
  );

  // ── Find a table (`/`) ──────────────────────────────────────────────
  let findEl = $state<HTMLInputElement | null>(null);
  let findError = $state<string | null>(null);
  const findOpen = $derived(findFocused || find !== '' || findError !== null);
  function jump(event: SubmitEvent) {
    event.preventDefault();
    const q = find.trim().toLowerCase();
    if (!q) return;
    const hit = all.find(
      (x) =>
        x.number.toLowerCase() === q ||
        x.name.toLowerCase() === q ||
        x.number.toLowerCase().replace(/^\D+/, '') === q,
    );
    if (!hit) {
      findError = m.tables_layout_no_table_named({ table: find.trim() });
      return;
    }
    findError = null;
    find = '';
    setSection(hit.section);
    select(hit.id);
    queueMicrotask(() =>
      (document.querySelector(`[data-table-id="${hit.id}"]`) as HTMLElement | null)?.focus(),
    );
  }

  function onKey(event: KeyboardEvent) {
    if (inField(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '/') {
      event.preventDefault();
      findEl?.focus();
    } else if (event.key === 'Escape') {
      if (seating) stopSeating();
      else if (editorOpen) editorOpen = false;
      else if (selectedId) selectedId = null;
    } else if (
      (event.key === 'e' || event.key === 'E') &&
      a.editLayout &&
      tablet.matches &&
      view === 'plan'
    ) {
      if (editing) stopEditing();
      else startEditing();
    } else if (event.key === 'v' || event.key === 'V') {
      setView(view === 'plan' ? 'cards' : 'plan');
    } else if ((event.key === '[' || event.key === ']') && sections.length > 1 && currentSection) {
      const i = sections.indexOf(currentSection) + (event.key === ']' ? 1 : -1);
      setSection(sections[(i + sections.length) % sections.length] ?? currentSection);
    } else if ((event.key === 'h' || event.key === 'H') && desk.matches) {
      void toggleHost();
    } else if ((event.key === 'n' || event.key === 'N') && editing) {
      openEditor(null);
    }
  }

  async function toggleHost() {
    writeFlag(storage, 'tablesHostView', !hostView);
    const url = new URL(page.url);
    if (hostView) url.searchParams.delete('host');
    else url.searchParams.set('host', '1');
    await goto(url, { replaceState: true, noScroll: true });
  }

  const counts = $derived(stats.data);
  const legend = $derived([
    {
      key: 'free' as const,
      label: m.tables_status_available(),
      count: counts?.available,
      swatch: 'border border-border bg-card',
    },
    {
      key: 'seated' as const,
      label: m.tables_status_occupied(),
      count: counts?.occupied,
      swatch: 'border-[1.5px] border-primary bg-primary/10',
    },
    {
      key: 'booked' as const,
      label: m.tables_u4_status_reserved(),
      count: counts?.reserved,
      swatch: 'border border-info/60 bg-info-soft',
    },
    {
      key: 'out' as const,
      label: m.tables_tile_out(),
      count: counts?.out,
      swatch: 'border border-border bg-muted floor-hatch',
    },
  ]);
  const sectionFree = (s: string) => {
    const xs = all.filter((x) => x.section === s);
    return `${xs.filter((x) => x.status === 'available').length}/${xs.length}`;
  };
  const panelOpen = $derived(!seating && (editorOpen || !!selected));
  const drawerOpen = $derived(panelOpen && tablet.matches);
</script>

<svelte:window onkeydown={onKey} />

<div
  class={cn(
    'flex min-h-0 flex-col gap-3',
    hostView ? 'h-dvh bg-background p-3' : 'h-[calc(100dvh-13.5rem)] min-h-[30rem] max-md:h-auto',
  )}
>
  {#if hostView}
    <PageHeader title={m.tables_tab_floor()} class="shrink-0">
      {#snippet leading()}
        <IconButton label={m.tables_layout_leave_host()} icon="arrow-left" onclick={toggleHost} />
      {/snippet}
      {#snippet actions()}
        <ConnectionIndicator state={w.floor.indicator} pollSeconds={30} />
      {/snippet}
    </PageHeader>
  {/if}

  <!-- One toolbar row: area · status legend (also a filter) · find · view · edit · more -->
  <div class="@container flex shrink-0 items-center gap-2" bind:clientWidth={barWidth}>
    {#if sections.length > 1}
      <SegmentedControl
        aria-label={m.tables_layout_area()}
        value={currentSection ?? ''}
        onValueChange={setSection}
        options={sections.map((s) => ({ value: s, label: s }))}
        class="max-w-full min-w-0 shrink overflow-x-auto"
      />
    {/if}
    {#if view === 'plan'}
      <ul class="flex shrink-0 items-center gap-0.5" aria-label={m.tables_layout_legend()}>
        {#each legend as l (l.key)}
          <li>
            <Button
              variant="ghost"
              size="sm"
              class={cn(
                'h-11 min-w-11 gap-1 px-1.5 font-normal',
                highlight === l.key && 'bg-muted',
              )}
              aria-pressed={highlight === l.key}
              aria-label="{l.label}: {stats.isError ? m.tables_layout_unknown() : (l.count ?? '…')}"
              onclick={() => (highlight = highlight === l.key ? null : l.key)}
            >
              <span aria-hidden="true" class={cn('size-3.5 rounded-[4px]', l.swatch)}></span>
              <span class="text-[0.8125rem] text-muted-foreground @max-[44rem]:hidden"
                >{l.label}</span
              >
              <span class="text-[0.8125rem] font-semibold text-foreground tabular-nums"
                >{stats.isError ? '—' : (l.count ?? '·')}</span
              >
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
    <span class="flex-1"></span>
    <!-- Find: a 44 px icon field that opens to type on focus and stays open while it holds text. -->
    <form
      class={cn(
        'relative shrink-0 transition-[width] duration-150 motion-reduce:transition-none',
        findOpen ? 'w-40' : 'w-11',
      )}
      role="search"
      aria-label={m.tables_layout_find_a_table()}
      onsubmit={jump}
      onfocusin={() => (findFocused = true)}
      onfocusout={() => (findFocused = false)}
    >
      <Icon
        name="hash"
        class="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        bind:ref={findEl}
        bind:value={find}
        aria-label={m.tables_layout_find_table()}
        aria-invalid={findError ? 'true' : undefined}
        placeholder={findOpen ? (findError ?? m.tables_layout_find_table()) : ''}
        title={m.tables_layout_find_table()}
        autocomplete="off"
        class={cn('h-11 w-full', findOpen ? 'pl-9' : 'cursor-pointer pr-0 pl-11')}
        oninput={() => (findError = null)}
      />
    </form>
    {#if !compactBar}
      <SegmentedControl
        aria-label={m.common_view()}
        value={view}
        onValueChange={(v) => setView(v as 'plan' | 'cards')}
        class="shrink-0"
        labelClass="@max-[48rem]:sr-only"
        options={[
          { value: 'plan', label: m.tables_layout_plan(), icon: 'floor-plan' },
          { value: 'cards', label: m.tables_layout_cards(), icon: 'columns' },
        ]}
      />
    {/if}
    {#if a.editLayout && view === 'plan' && tablet.matches}
      <Button variant="outline" class="shrink-0" disabled={a.graceReadOnly} onclick={startEditing}>
        <Icon name="layout-edit" size={16} /><span class="@max-[48rem]:sr-only"
          >{m.tables_floor_edit_layout()}</span
        >
      </Button>
    {/if}
    {#if a.manage || a.qrView || desk.matches || compactBar}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton
              {...props}
              label={m.tables_layout_more_actions()}
              icon="more"
              variant="outline"
              class="shrink-0"
            />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {#if compactBar}
            {#if view === 'plan'}
              <DropdownMenu.Item onSelect={() => setView('cards')}
                ><Icon name="columns" size={16} /> {m.tables_layout_show_cards()}</DropdownMenu.Item
              >
            {:else}
              <DropdownMenu.Item onSelect={() => setView('plan')}
                ><Icon name="floor-plan" size={16} />
                {m.tables_layout_show_plan()}</DropdownMenu.Item
              >
            {/if}
          {/if}
          {#if a.manage}
            <DropdownMenu.Item onSelect={() => openEditor(null)}
              ><Icon name="plus" size={16} /> {m.tables_editor_add()}</DropdownMenu.Item
            >
          {/if}
          {#if a.qrView}
            <DropdownMenu.Item onSelect={() => goto(`${t.tenant}/tables/qr`)}
              ><Icon name="qr" size={16} /> {m.tables_qr_codes()}</DropdownMenu.Item
            >
          {/if}
          {#if desk.matches}
            <DropdownMenu.Item onSelect={toggleHost}
              ><Icon name="fullscreen" size={16} />
              {hostView
                ? m.tables_layout_leave_host()
                : m.tables_layout_host_view()}</DropdownMenu.Item
            >
          {/if}
          {#if !tablet.matches && a.editLayout}
            <DropdownMenu.Item disabled>{m.tables_layout_arrange_hint()}</DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  </div>

  {#if a.graceReadOnly}
    <p class="rounded-xl bg-warning-soft px-4 py-2.5 text-[0.875rem] text-warning-soft-foreground">
      <RichText text={m.tables_layout_grace({ link: slot('link') })}>
        {#snippet part()}<a href="/dashboard/billing" class="font-medium underline"
            >{m.tables_layout_open_billing()}</a
          >{/snippet}
      </RichText>
    </p>
  {/if}

  <!-- Body: the plan fills it; the rail folds; the details drawer floats over the plan -->
  <div
    class="relative flex min-h-0 flex-1 overflow-hidden rounded-[20px] border bg-card max-md:min-h-[26rem] max-md:rounded-2xl"
  >
    {#if showRail}
      <HostRail
        folded={railFolded}
        tab={railTab}
        timeZone={t.timezone}
        now={now.current}
        bookings={bookings.data}
        bookingsLoading={bookings.isPending}
        bookingsError={bookings.error}
        queue={queue.data}
        queueLoading={queue.isPending}
        queueError={queue.error}
        showWaitlist={a.waitlist.read}
        canSeat={a.reservations.write && !a.graceReadOnly}
        canWaitlist={a.waitlist.write && !a.graceReadOnly}
        seatingId={seating
          ? seating.kind === 'booking'
            ? seating.booking.id
            : seating.entry.id
          : null}
        onFold={(f) => {
          railFolded = f;
          writeFlag(storage, 'tablesRailFolded', f);
        }}
        onTab={(x) => (railTab = x)}
        onSeat={startSeating}
        onRetryBookings={() => bookings.refetch()}
        onRetryQueue={() => queue.refetch()}
        onNewBooking={() => (bookingOpen = true)}
        onAddParty={() => (partyOpen = true)}
      />
    {/if}

    <div class="relative min-h-0 min-w-0 flex-1">
      {#if tables.isPending}
        <div class="grid h-full grid-cols-4 content-start gap-6 p-8" aria-busy="true">
          <span class="sr-only">{m.tables_layout_loading()}</span>
          {#each Array.from({ length: 12 }, (_, i) => i) as i (i)}<Skeleton
              class="aspect-square w-full max-w-28 rounded-xl"
            />{/each}
        </div>
      {:else if tables.isError && !tables.data}
        <div class="p-6">
          <ErrorState
            title={m.tables_load_tables_failed()}
            message={m.tables_check_connection()}
            onRetry={() => tables.refetch()}
            class="items-start text-left"
          />
        </div>
      {:else if all.length === 0}
        <div class="p-6">
          <PageEmpty
            kind="first-run"
            icon="tables"
            title={m.tables_qr_empty_title()}
            description={a.manage ? m.tables_layout_empty_manage() : m.tables_layout_empty_staff()}
            action={a.manage
              ? { label: m.tables_editor_add(), onclick: () => openEditor(null), icon: 'plus' }
              : null}
          />
        </div>
      {:else if view === 'plan'}
        <div class="absolute inset-0">
          <FloorCanvas
            imageHref={floorImageHref}
            area={planArea}
            tables={planTables}
            fixtures={planFixtures}
            mode={planMode}
            selected={seating ? (seatTarget ? [seatTarget] : []) : selectedId ? [selectedId] : []}
            label={m.tables_layout_floor_plan({ area: currentSection ?? m.tables_tab_floor() })}
            reveal={drawerOpen ? selectedId : null}
            reserveRight={drawerOpen ? 400 : 0}
            onactivate={onPlanSelect}
          />
        </div>
        {#if seating}
          <div
            class="absolute top-3 right-3 left-3 z-20 flex flex-wrap items-center gap-3 rounded-2xl bg-accent px-4 py-2.5 shadow-md"
            role="region"
            aria-label={m.tables_layout_seating()}
          >
            <Icon name="seat" size={20} class="text-accent-foreground" />
            <p class="text-[0.9375rem] font-medium text-accent-foreground">
              {#if seatTarget}
                {m.tables_layout_seat_confirm({
                  name: seatName,
                  count: String(seatParty),
                  table: all.find((x) => x.id === seatTarget)?.name ?? '',
                })}
              {:else if anyFits}
                {m.tables_layout_seating_pick({ name: seatName, count: String(seatParty) })}
              {:else}
                {m.tables_layout_no_fit({ count: String(seatParty) })}
              {/if}
            </p>
            <span class="flex-1"></span>
            <Button
              variant="ghost"
              aria-pressed={seatShowAll}
              onclick={() => (seatShowAll = !seatShowAll)}
            >
              {seatShowAll ? m.tables_layout_only_fit() : m.tables_show_all()}
            </Button>
            <Button variant="outline" size="touch" onclick={stopSeating}>{m.common_cancel()}</Button
            >
            {#if seatTarget}
              <Button size="touch" disabled={seatBusy} aria-busy={seatBusy} onclick={confirmSeat}
                >{seatBusy ? m.tables_seating() : m.tables_seat()}</Button
              >
            {/if}
          </div>
        {/if}
        {#if tables.isError}
          <p
            class="absolute bottom-3 left-3 rounded-full bg-card px-3 py-1.5 text-[0.8125rem] shadow-sm {offline
              ? 'text-muted-foreground'
              : 'text-warning-ink'}"
            data-saved-label={offline ? '' : undefined}
          >
            {offline ? m.tables_layout_saved_offline() : m.tables_layout_stale()}
          </p>
        {/if}
      {:else}
        <div class="flex h-full min-h-0 flex-col gap-6 overflow-y-auto p-4">
          <div class="flex flex-wrap items-center gap-2">
            <Select
              value={sort}
              aria-label={m.tables_layout_sort()}
              onValueChange={(v) => {
                sort = v as TablesSort;
                writeTablesSort(storage, sort);
              }}
              options={[
                { value: 'number', label: m.tables_layout_sort_number() },
                { value: 'seated', label: m.tables_layout_sort_seated() },
                { value: 'bill', label: m.tables_layout_sort_bill() },
              ]}
              class="w-44"
            />
          </div>
          {#each sections as s (s)}
            {@const xs = cardsShown.filter((x) => x.section === s)}
            {#if xs.length}
              <section class="flex flex-col gap-3" aria-label={s}>
                <h2 class="text-[0.9375rem] font-semibold text-foreground">
                  {s}
                  <span class="font-normal text-muted-foreground"
                    >· {m.tables_layout_section_free({
                      free: sectionFree(s).split('/')[0] ?? '',
                      total: sectionFree(s).split('/')[1] ?? '',
                    })}</span
                  >
                </h2>
                <div
                  class="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]"
                >
                  {#each xs as x (x.id)}
                    {@const f = tileFacts(x, now.current, t.timezone)}
                    <TableTile
                      name={x.name}
                      status={x.status === 'available'
                        ? 'free'
                        : x.status === 'occupied'
                          ? 'occupied'
                          : x.status === 'reserved'
                            ? 'reserved'
                            : 'unavailable'}
                      selectable
                      detail={x.status === 'occupied'
                        ? f.noOrder
                          ? m.tables_details_no_order()
                          : tileMoney(x.session?.totalMinor ?? null, t.currency)
                        : x.status === 'reserved'
                          ? f.next
                            ? `${f.next.time} · ${f.next.name.split(' ')[0]} · ${f.next.partySize}`
                            : m.tables_u4_status_reserved()
                          : x.status === 'available'
                            ? m.tables_desc_seats({ capacity: String(x.capacity) })
                            : x.status === 'maintenance'
                              ? m.tables_status_maintenance()
                              : m.tables_status_out_of_service()}
                      elapsed={f.minutes !== null ? compactMinutes(f.minutes) : null}
                      turn={f.turn}
                      warn={f.over}
                      note={x.status === 'available' && f.next
                        ? m.tables_layout_booked_at({ time: f.next.time })
                        : null}
                      selected={selectedId === x.id}
                      call={badgeFor(x.id)}
                      onclick={() => select(selectedId === x.id ? null : x.id)}
                    />
                  {/each}
                </div>
              </section>
            {/if}
          {/each}
          {#if cardsShown.length === 0}<p class="text-sm text-muted-foreground">
              {m.tables_layout_no_match({ query: find })}
            </p>{/if}
        </div>
      {/if}

      {#if drawerOpen}
        <aside
          class="absolute inset-y-0 right-0 z-30 w-[25rem] max-w-[calc(100%-2rem)] border-l bg-card shadow-xl motion-safe:animate-sheet-in-right"
          aria-label={m.tables_layout_details()}
        >
          {#if editorOpen}
            <TableEditor
              table={editorTable}
              defaults={newDefaults}
              {sections}
              canDelete={a.remove}
              busy={editorBusy}
              onSave={saveTable}
              onDelete={a.remove ? removeTable : null}
              onClose={() => (editorOpen = false)}
            />
          {:else if selected}
            {@render details(selected)}
          {/if}
        </aside>
      {/if}
    </div>
  </div>
</div>

{#if editing && currentLayout}
  <!-- Full-bleed editing mode: the app steps aside; a slim bar, palette, canvas, inspector. -->
  <div
    class="fixed inset-0 z-50 flex flex-col bg-background"
    role="dialog"
    aria-modal="true"
    aria-label={m.tables_floor_edit_area({ area: currentLayout.area.name })}
  >
    <FloorEditor
      {w}
      layout={currentLayout}
      section={currentSection ?? 'Floor'}
      numbers={all.map((x) => x.number)}
      onSaved={refresh}
      onDone={stopEditing}
    />
  </div>
{/if}

{#snippet details(x: TableView)}
  <TableDetails
    {w}
    table={x}
    now={now.current}
    {busy}
    onClose={() => (selectedId = null)}
    onStartOrder={startOrder}
    onWalkIn={openWalkIn}
    onSeatBooking={seatBooking}
    onEnd={end}
    onSetAvailable={setAvailable}
    onStatus={openStatus}
    onQr={(v) => {
      qrFor = v;
      qrOpen = true;
    }}
    onEdit={a.manage ? (v) => openEditor(v) : null}
    onMove={openMove}
    onPay={pay}
    onAddItems={addItems}
    onOpenOrder={openOrder}
  />
{/snippet}

<!-- Phones: the details are a bottom sheet -->
{#if !tablet.matches}
  <Sheet.Root
    open={panelOpen}
    onOpenChange={(o) => {
      if (!o) {
        selectedId = null;
        editorOpen = false;
      }
    }}
  >
    <Sheet.Content side="bottom" showClose={false} class="h-[88dvh] gap-0 p-0">
      <Sheet.Title class="sr-only"
        >{editorOpen
          ? m.tables_layout_editor()
          : (selected?.name ?? m.tables_res_table())}</Sheet.Title
      >
      {#if editorOpen}
        <TableEditor
          table={editorTable}
          defaults={newDefaults}
          {sections}
          canDelete={a.remove}
          busy={editorBusy}
          onSave={saveTable}
          onDelete={a.remove ? removeTable : null}
          onClose={() => (editorOpen = false)}
        />
      {:else if selected}
        {@render details(selected)}
      {/if}
    </Sheet.Content>
  </Sheet.Root>
{/if}

<!-- Seat walk-in -->
<Dialog.Root bind:open={walkInOpen}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{m.tables_layout_walk_in_title({ table: walkIn?.name ?? '' })}</Dialog.Title>
      <Dialog.Description>{m.tables_layout_walk_in_body()}</Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>{m.tables_guests()}</Field.Label>
      <QuantityStepper
        label={m.tables_guests()}
        value={guests}
        min={1}
        max={walkIn?.capacity ? Math.max(walkIn.capacity, 1) : 50}
        size="touch"
        onValueChange={(v) => (guests = v)}
      />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (walkInOpen = false)}>{m.common_cancel()}</Button>
      <Button onclick={seatWalkInNow}>{m.tables_seat()}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Set status -->
<Dialog.Root bind:open={statusOpen}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{m.tables_layout_status_title({ table: statusFor?.name ?? '' })}</Dialog.Title>
      <Dialog.Description>{m.tables_layout_status_body()}</Dialog.Description>
    </Dialog.Header>
    <RadioGroup
      aria-label={m.tables_layout_status()}
      bind:value={statusValue}
      options={[
        { value: 'available', label: m.tables_status_available() },
        {
          value: 'maintenance',
          label: m.tables_status_maintenance(),
          description: m.tables_layout_maintenance_hint(),
        },
        {
          value: 'out_of_service',
          label: m.tables_status_out_of_service(),
          description: m.tables_layout_out_hint(),
        },
      ]}
    />
    {#if statusValue !== 'available'}
      <Field.Root>
        <Field.Label
          >{m.common_note()}
          <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
          ></Field.Label
        >
        <Input
          bind:value={statusNote}
          maxlength={200}
          placeholder={m.tables_layout_note_placeholder()}
        />
      </Field.Root>
    {/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (statusOpen = false)}>{m.common_cancel()}</Button>
      <Button
        variant={statusValue === 'out_of_service' ? 'destructive' : 'primary'}
        onclick={saveStatus}>{m.tables_layout_set_status()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#if a.endSessionUnpaid}
  <ConfirmDialog
    bind:open={endOpen}
    title={m.tables_layout_free_title({ table: ending?.table.name ?? '' })}
    description={m.tables_layout_free_body({
      order: ending?.order ?? '',
      amount: ending ? tileMoney(ending.due, t.currency) : '',
    })}
    confirmLabel={m.tables_details_free_table()}
    cancelLabel={m.tables_layout_keep_table()}
    tone="destructive"
    onConfirm={() => {
      endOpen = false;
      const e = ending;
      if (e)
        void act(
          e.table,
          // A manager confirmed: the bill stays open on the till (QA P1-4).
          () => endTableSession(w.client, t.businessId, e.table.id, { confirmUnpaid: true }),
          m.tables_layout_is_free({ table: e.table.name }),
        );
    }}
  />
{:else}
  <!-- STAFF: a table with an unpaid bill frees when it is paid (QA P1-4). -->
  <Dialog.Root bind:open={endOpen}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title
          >{m.tables_layout_unpaid_title({ table: ending?.table.name ?? '' })}</Dialog.Title
        >
        <Dialog.Description>
          {m.tables_layout_unpaid_staff_body({
            amount: ending ? tileMoney(ending.due, t.currency) : '',
          })}
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button size="touch" onclick={() => (endOpen = false)}>{m.common_ok()}</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<QrDialog bind:open={qrOpen} {w} table={qrTable} onChanged={refresh} />

{#if moveOrder}
  <TableMoveSheet
    bind:open={moveOpen}
    bind:mode={moveMode}
    order={moveOrder}
    businessId={t.businessId}
    client={w.client}
    onDone={() => {
      refresh();
      selectedId = null;
    }}
  />
{/if}

{#if a.reservations.write}
  <ReservationSheet bind:open={bookingOpen} {w} tables={all} editing={null} onSaved={refresh} />
{/if}

{#if a.waitlist.write}
  <Sheet.Root bind:open={partyOpen}>
    <Sheet.Content side="right" class="flex w-[min(28rem,100%)] flex-col gap-0 p-0">
      <Sheet.Header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title>{m.tables_add_to_waitlist()}</Sheet.Title>
        <Sheet.Description>{m.tables_layout_waitlist_hint()}</Sheet.Description>
      </Sheet.Header>
      <div class="px-6 py-5"><AddPartyForm {w} onAdded={() => (partyOpen = false)} /></div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
