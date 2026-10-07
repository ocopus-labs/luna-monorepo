<script lang="ts">
  import {
    browserStorage,
    createTable,
    deleteTable,
    endTableSession,
    fetchOrder,
    findFreePosition,
    moveTable,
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
  import { nextTableNumber } from '@ocopus/domain';
  import {
    Button,
    ConfirmDialog,
    ConnectionIndicator,
    Dialog,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Field,
    FloorPlan,
    Icon,
    IconButton,
    Input,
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
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import TableMoveSheet from '$lib/orders/detail/TableMoveSheet.svelte';
  import AddPartyForm from '$lib/tables/AddPartyForm.svelte';
  import { writeMessage } from '$lib/tables/errors';
  import { floorTable, tileFacts, tileMoney } from '$lib/tables/format';
  import HostRail, { type RailParty } from '$lib/tables/HostRail.svelte';
  import { inField, useMedia } from '$lib/tables/media.svelte';
  import QrDialog from '$lib/tables/QrDialog.svelte';
  import ReservationSheet from '$lib/tables/ReservationSheet.svelte';
  import TableDetails from '$lib/tables/TableDetails.svelte';
  import TableEditor from '$lib/tables/TableEditor.svelte';
  import {
    dayReservationsQuery,
    getTablesWorkspace,
    refreshFloor,
    tableStatsQuery,
    tablesQuery,
    waitlistQuery,
  } from '$lib/tables/workspace';
  import { formatSeated } from '@ocopus/client-core';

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

  const wide = useMedia('(min-width: 1280px)');
  const desk = useMedia('(min-width: 1024px)');
  const tablet = useMedia('(min-width: 768px)');
  const hostView = $derived(page.data.shellFocus === true);

  const tables = createQuery(() => tablesQuery(w));
  const stats = createQuery(() => tableStatsQuery(w));
  const today = $derived(w.today());
  const bookings = createQuery(() => dayReservationsQuery(w, today));
  const queue = createQuery(() => waitlistQuery(w));

  // ── View state ──────────────────────────────────────────────────────
  let view = $state<'plan' | 'cards'>(readFloorView(storage, typeof window === 'undefined' ? 1280 : window.innerWidth));
  let sort = $state<TablesSort>(readTablesSort(storage));
  const all = $derived(tables.data ?? []);
  const sections = $derived(tableSections(all));
  let section = $state<string | null>(readTablesSection(storage));
  const currentSection = $derived(section && sections.includes(section) ? section : (sections[0] ?? null));
  const inSection = $derived(all.filter((x) => x.section === currentSection));
  let highlight = $state<'free' | 'seated' | 'booked' | 'out' | null>(null);
  let selectedId = $state<string | null>(page.url.searchParams.get('table'));
  const selected = $derived(all.find((x) => x.id === selectedId) ?? null);
  let railFolded = $state(readFlag(storage, 'tablesRailFolded'));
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
  const seatParty = $derived(seating ? (seating.kind === 'booking' ? seating.booking.partySize : seating.entry.partySize) : 0);
  const seatName = $derived(seating ? (seating.kind === 'booking' ? seating.booking.name : seating.entry.name) : '');
  const seatPurpose = $derived(seating?.kind === 'booking' ? ('seat-booking' as const) : ('seat-waitlist' as const));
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
      if (seating.kind === 'booking') await seatReservation(w.client, t.businessId, seating.booking.id, target.id);
      else await seatWaitlistEntry(w.client, t.businessId, seating.entry.id, target.id);
      toast.success(`${seatName} seated at ${target.name}`, {
        description: 'No order yet.',
        action: a.startOrder ? { label: 'Start order', onClick: () => startOrder(target) } : undefined,
      });
      const id = target.id;
      stopSeating();
      selectedId = id;
    } catch (failure) {
      toast.error("Couldn't seat them", { description: writeMessage(failure) });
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

  async function act(x: TableView, run: () => Promise<unknown>, success: string, undo?: () => Promise<unknown>) {
    busy = x.id;
    try {
      await run();
      toast.success(success, undo ? { action: { label: 'Undo', onClick: () => void undo().then(refresh, (e) => toast.error("Couldn't undo", { description: writeMessage(e) })) }, duration: 5000 } : undefined);
    } catch (failure) {
      toast.error("Couldn't do that", { description: writeMessage(failure) });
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
    await act(x, () => seatWalkIn(w.client, t.businessId, x.id, guests), `${x.name} seated · ${guests} guests`);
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
      `${x.name} is free`,
      x.session?.orderId ? undefined : () => seatWalkIn(w.client, t.businessId, x.id, x.session?.guests ?? null),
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
    await act(x, () => setTableStatus(w.client, t.businessId, x.id, v, statusNote || undefined), `${x.name}: ${v === 'available' ? 'free' : v === 'maintenance' ? 'maintenance' : 'out of service'}`);
  }
  const setAvailable = (x: TableView) =>
    act(x, () => setTableStatus(w.client, t.businessId, x.id, 'available'), `${x.name} is free`);

  async function seatBooking(x: TableView, reservationId: string) {
    await act(x, () => seatReservation(w.client, t.businessId, reservationId, x.id), `Seated at ${x.name}`);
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
      toast.error("Couldn't load the order", { description: writeMessage(failure) });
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
  type Move = { x: number; y: number; state: 'saving' | 'failed' };
  let moves = $state<Record<string, Move>>({});
  const failedMoves = $derived(Object.entries(moves).filter(([, m]) => m.state === 'failed'));
  let leaveOpen = $state(false);

  function startEditing() {
    editing = true;
    stopSeating();
    selectedId = null;
    railFolded = true;
  }
  function stopEditing(force = false) {
    if (!force && failedMoves.length) {
      leaveOpen = true;
      return;
    }
    editing = false;
    editorOpen = false;
    moves = {};
    railFolded = readFlag(storage, 'tablesRailFolded');
  }
  async function saveMove(id: string, x: number, y: number) {
    const table = all.find((v) => v.id === id);
    if (!table) return;
    moves = { ...moves, [id]: { x, y, state: 'saving' } };
    try {
      await moveTable(w.client, t.businessId, table, x, y);
      await queryClient.invalidateQueries({ queryKey: tablesKeys.list(t.businessId) });
      const { [id]: _done, ...rest } = moves;
      void _done;
      moves = rest;
    } catch {
      moves = { ...moves, [id]: { x, y, state: 'failed' } };
    }
  }
  function revertMove(id: string) {
    const { [id]: _gone, ...rest } = moves;
    void _gone;
    moves = rest;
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
        toast.success(`${input.displayName.trim()} saved`);
      } else {
        await createTable(w.client, t.businessId, input);
        toast.success(`${input.displayName.trim()} added`);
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
      toast.success(`${editorTable.name} deleted`);
      editorOpen = false;
      selectedId = null;
      refresh();
    } finally {
      editorBusy = false;
    }
  }

  // ── Plan data ───────────────────────────────────────────────────────
  const planTables = $derived(
    inSection.map((x) => {
      const m = moves[x.id];
      const base = floorTable(x, now.current, t.timezone, t.currency);
      return {
        ...base,
        ...(m ? { x: m.x, y: m.y, save: m.state } : {}),
        fits: seating ? fitsFor(x) : undefined,
        dimmed: !editing && !seating && highlight !== null && base.tone !== highlight,
      };
    }),
  );
  const planMode = $derived(editing ? ('edit' as const) : seating ? ('seat' as const) : ('view' as const));

  function onPlanSelect(id: string) {
    if (editing) {
      const x = all.find((v) => v.id === id);
      if (x) openEditor(x);
      return;
    }
    if (seating) {
      seatTarget = id;
      return;
    }
    select(selectedId === id ? null : id);
  }

  // ── Cards ───────────────────────────────────────────────────────────
  const sortedCards = $derived(
    [...all].sort((p, q) => {
      if (sort === 'seated') return (tileFacts(q, now.current, t.timezone).minutes ?? -1) - (tileFacts(p, now.current, t.timezone).minutes ?? -1);
      if (sort === 'bill') return Number((q.session?.totalMinor ?? -1n) - (p.session?.totalMinor ?? -1n));
      return p.number.localeCompare(q.number, undefined, { numeric: true });
    }),
  );
  let find = $state('');
  const cardsShown = $derived(
    find.trim()
      ? sortedCards.filter((x) => `${x.name} ${x.number}`.toLowerCase().includes(find.trim().toLowerCase()))
      : sortedCards,
  );

  // ── Find a table (`/`) ──────────────────────────────────────────────
  let findEl = $state<HTMLInputElement | null>(null);
  let findError = $state<string | null>(null);
  function jump(event: SubmitEvent) {
    event.preventDefault();
    const q = find.trim().toLowerCase();
    if (!q) return;
    const hit = all.find((x) => x.number.toLowerCase() === q || x.name.toLowerCase() === q || x.number.toLowerCase().replace(/^\D+/, '') === q);
    if (!hit) {
      findError = `No table ${find.trim()}`;
      return;
    }
    findError = null;
    find = '';
    setSection(hit.section);
    select(hit.id);
    queueMicrotask(() => (document.querySelector(`[data-table-id="${hit.id}"]`) as HTMLElement | null)?.focus());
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
    } else if ((event.key === 'e' || event.key === 'E') && a.editLayout && tablet.matches && view === 'plan') {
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
    { key: 'free' as const, label: 'Free', count: counts?.available, swatch: 'border border-border bg-card' },
    { key: 'seated' as const, label: 'Seated', count: counts?.occupied, swatch: 'border-[1.5px] border-primary bg-primary/10' },
    { key: 'booked' as const, label: 'Booked', count: counts?.reserved, swatch: 'border border-info/60 bg-info-soft' },
    { key: 'out' as const, label: 'Out', count: counts?.out, swatch: 'border border-border bg-muted floor-hatch' },
  ]);
  const sectionFree = (s: string) => {
    const xs = all.filter((x) => x.section === s);
    return `${xs.filter((x) => x.status === 'available').length}/${xs.length}`;
  };
  const panelOpen = $derived(!seating && (editorOpen || !!selected));
</script>

<svelte:window onkeydown={onKey} />

<div
  class={cn(
    'flex min-h-0 flex-col gap-4',
    hostView ? 'h-dvh bg-background p-4' : 'h-[calc(100dvh-14.5rem)] min-h-[34rem] max-lg:h-auto',
  )}
>
  {#if hostView}
    <div class="flex h-14 shrink-0 items-center gap-3">
      <IconButton label="Leave host view" icon="arrow-left" onclick={toggleHost} />
      <h1 class="text-[1.25rem] font-semibold text-foreground">Floor</h1>
      <span class="flex-1"></span>
      <ConnectionIndicator state={w.floor.indicator} pollSeconds={30} />
    </div>
  {/if}

  <!-- Toolbar: sections, legend with counts, view, edit -->
  {#if editing}
    <div class="flex min-h-14 flex-wrap items-center gap-3 rounded-2xl bg-muted/60 px-4 py-2" role="region" aria-label="Editing layout">
      <Icon name="layout-edit" size={20} class="text-muted-foreground" />
      <p class="text-[0.9375rem] font-medium text-foreground">Editing layout{currentSection ? ` · ${currentSection}` : ''}</p>
      <p class="text-[0.8125rem] text-muted-foreground max-md:hidden">Drag tables, or focus one and press Space, then the arrow keys.</p>
      <span class="flex-1"></span>
      {#if failedMoves.length}
        <span class="text-[0.8125rem] font-medium text-warning-soft-foreground">{failedMoves.length} not saved</span>
      {/if}
      {#if a.manage}
        <Button variant="outline" onclick={() => openEditor(null)}><Icon name="plus" size={16} /> Add table</Button>
      {/if}
      <Button onclick={() => stopEditing()}>Done</Button>
    </div>
  {/if}
  <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
    {#if sections.length > 1}
      <SegmentedControl
        aria-label="Section"
        size="touch"
        value={currentSection ?? ''}
        onValueChange={setSection}
        options={sections.map((s) => ({ value: s, label: `${s}`, count: null }))}
        class="max-w-full overflow-x-auto"
      />
    {/if}
    <ul class="flex flex-wrap items-center gap-1" aria-label="Table status">
      {#each legend as l (l.key)}
        <li>
          <Button
            variant="ghost"
            size="sm"
            class={cn('h-10 gap-2 px-2.5 font-normal', highlight === l.key && 'bg-muted')}
            aria-pressed={highlight === l.key}
            disabled={editing || view !== 'plan'}
            onclick={() => (highlight = highlight === l.key ? null : l.key)}
          >
            <span aria-hidden="true" class={cn('size-3.5 rounded-[4px]', l.swatch)}></span>
            <span class="text-[0.8125rem] text-muted-foreground">{l.label}</span>
            <span class="text-[0.8125rem] font-semibold text-foreground tabular-nums">{stats.isError ? '—' : (l.count ?? '·')}</span>
          </Button>
        </li>
      {/each}
    </ul>
    <span class="flex-1"></span>
    <form class="flex flex-col gap-1" role="search" aria-label="Find a table" onsubmit={jump}>
      <div class="relative">
        <Icon name="hash" class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          bind:ref={findEl}
          bind:value={find}
          aria-label="Find table"
          placeholder="Find table"
          autocomplete="off"
          class="h-11 w-full pl-9 sm:w-40"
          oninput={() => (findError = null)}
        />
      </div>
      {#if findError}<p class="text-[0.8125rem] text-destructive">{findError}</p>{/if}
    </form>
    <SegmentedControl
      aria-label="View"
      value={view}
      onValueChange={(v) => setView(v as 'plan' | 'cards')}
      options={[
        { value: 'plan', label: 'Plan', icon: 'floor-plan' },
        { value: 'cards', label: 'Cards', icon: 'columns' },
      ]}
    />
    {#if a.editLayout && view === 'plan' && !editing}
      {#if tablet.matches}
        <Button variant="outline" disabled={a.graceReadOnly} onclick={startEditing}><Icon name="layout-edit" size={16} /> Edit layout</Button>
      {/if}
    {/if}
    {#if (a.manage || a.qrView || desk.matches) && !editing}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton {...props} label="More floor actions" icon="more" variant="outline" />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {#if a.manage}
            <DropdownMenu.Item onSelect={() => openEditor(null)}><Icon name="plus" size={16} /> Add table</DropdownMenu.Item>
          {/if}
          {#if a.qrView}
            <DropdownMenu.Item onSelect={() => goto(`${t.tenant}/tables/qr`)}><Icon name="qr" size={16} /> QR codes</DropdownMenu.Item>
          {/if}
          {#if desk.matches}
            <DropdownMenu.Item onSelect={toggleHost}><Icon name="fullscreen" size={16} /> {hostView ? 'Leave host view' : 'Host view'}</DropdownMenu.Item>
          {/if}
          {#if !tablet.matches && a.editLayout}
            <DropdownMenu.Item disabled>Arrange tables on a tablet or computer</DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  </div>

  {#if a.graceReadOnly}
    <p class="rounded-xl bg-warning-soft px-4 py-2.5 text-[0.875rem] text-warning-soft-foreground">
      Your plan is in its grace period: the floor is read-only. <a href="/dashboard/billing" class="font-medium underline">Open billing</a>
    </p>
  {/if}

  <!-- Body -->
  <div class="flex min-h-0 flex-1 overflow-hidden rounded-[20px] border bg-card max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent">
    {#if showRail && !editing}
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
        seatingId={seating ? (seating.kind === 'booking' ? seating.booking.id : seating.entry.id) : null}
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

    <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {#if seating}
        <div class="flex flex-wrap items-center gap-3 border-b bg-accent px-4 py-3" role="region" aria-label="Seating">
          <Icon name="seat" size={20} class="text-accent-foreground" />
          <p class="text-[0.9375rem] font-medium text-accent-foreground">
            {#if seatTarget}
              Seat {seatName} · {seatParty} at {all.find((x) => x.id === seatTarget)?.name}?
            {:else if anyFits}
              Seating {seatName} · {seatParty} guests: pick a table
            {:else}
              No free table fits {seatParty}
            {/if}
          </p>
          <span class="flex-1"></span>
          <Button variant="ghost" size="sm" aria-pressed={seatShowAll} onclick={() => (seatShowAll = !seatShowAll)}>
            {seatShowAll ? 'Only tables that fit' : 'Show all tables'}
          </Button>
          <Button variant="outline" onclick={stopSeating}>Cancel</Button>
          {#if seatTarget}
            <Button disabled={seatBusy} aria-busy={seatBusy} onclick={confirmSeat}>{seatBusy ? 'Seating…' : 'Seat'}</Button>
          {/if}
        </div>
      {/if}

      {#if tables.isPending}
        <div class="grid flex-1 grid-cols-4 content-start gap-6 p-8" aria-busy="true">
          <span class="sr-only">Loading tables…</span>
          {#each Array.from({ length: 12 }, (_, i) => i) as i (i)}<Skeleton class="aspect-square w-full max-w-28 rounded-xl" />{/each}
        </div>
      {:else if tables.isError && !tables.data}
        <div class="p-6">
          <ErrorState title="Couldn't load the tables" message="Check the connection and try again." onRetry={() => tables.refetch()} class="items-start text-left" />
        </div>
      {:else if all.length === 0}
        <div class="p-6">
          <EmptyState
            icon="tables"
            title="No tables yet"
            description={a.manage ? 'Add the tables you serve at; you can arrange them on the plan after.' : 'Ask a manager to add the tables.'}
          >
            {#snippet actions()}
              {#if a.manage}<Button onclick={() => openEditor(null)}><Icon name="plus" size={16} /> Add table</Button>{/if}
            {/snippet}
          </EmptyState>
        </div>
      {:else if view === 'plan'}
        <div class="relative min-h-0 flex-1 p-4 max-lg:h-[28rem] max-md:h-[22rem]">
          <FloorPlan
            tables={planTables}
            mode={planMode}
            selectedId={seating ? seatTarget : editing ? (editorOpen ? editorTable?.id ?? null : null) : selectedId}
            label="{currentSection ?? 'Floor'} floor plan"
            onselect={onPlanSelect}
            onmove={saveMove}
          />
        </div>
        {#if tables.isError}
          <p class="px-4 pb-3 text-[0.8125rem] text-warning-soft-foreground">Not updated since the last load. Retrying.</p>
        {/if}
      {:else}
        <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 max-lg:p-0">
          <div class="flex flex-wrap items-center gap-2">
            <Select
              value={sort}
              aria-label="Sort tables"
              onValueChange={(v) => {
                sort = v as TablesSort;
                writeTablesSort(storage, sort);
              }}
              options={[
                { value: 'number', label: 'By number' },
                { value: 'seated', label: 'Longest seated' },
                { value: 'bill', label: 'Highest bill' },
              ]}
              class="w-44"
            />
          </div>
          {#each sections as s (s)}
            {@const xs = cardsShown.filter((x) => x.section === s)}
            {#if xs.length}
              <section class="flex flex-col gap-3" aria-label={s}>
                <h2 class="text-[0.9375rem] font-semibold text-foreground">
                  {s} <span class="font-normal text-muted-foreground">· {sectionFree(s).split('/')[0]} of {sectionFree(s).split('/')[1]} free</span>
                </h2>
                <div class="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
                  {#each xs as x (x.id)}
                    {@const f = tileFacts(x, now.current, t.timezone)}
                    <TableTile
                      name={x.name}
                      status={x.status === 'available' ? 'free' : x.status === 'occupied' ? 'occupied' : x.status === 'reserved' ? 'reserved' : 'unavailable'}
                      selectable
                      detail={x.status === 'occupied'
                        ? f.noOrder
                          ? 'No order yet'
                          : tileMoney(x.session?.totalMinor ?? null, t.currency)
                        : x.status === 'reserved'
                          ? `${f.next?.time ?? 'Booked'}${f.next ? ` · ${f.next.name.split(' ')[0]} · ${f.next.partySize}` : ''}`
                          : x.status === 'available'
                            ? `${x.capacity} seats`
                            : x.status === 'maintenance'
                              ? 'Maintenance'
                              : 'Out of service'}
                      elapsed={f.minutes !== null ? formatSeated(f.minutes) : null}
                      turn={f.turn}
                      warn={f.over}
                      note={x.status === 'available' && f.next ? `Booked ${f.next.time}` : null}
                      selected={selectedId === x.id}
                      onclick={() => select(selectedId === x.id ? null : x.id)}
                    />
                  {/each}
                </div>
              </section>
            {/if}
          {/each}
          {#if cardsShown.length === 0}<p class="text-sm text-muted-foreground">No table matches "{find}".</p>{/if}
        </div>
      {/if}
    </div>

    {#if panelOpen && wide.matches}
      <aside class="w-[25rem] shrink-0 border-l" aria-label="Table details">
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

  {#if editing && failedMoves.length}
    <ul class="flex flex-wrap gap-2" aria-label="Moves that didn't save">
      {#each failedMoves as [id, m] (id)}
        {@const x = all.find((v) => v.id === id)}
        <li class="flex items-center gap-2 rounded-full bg-warning-soft py-1 pr-1 pl-3 text-[0.8125rem] text-warning-soft-foreground">
          {x?.name ?? 'Table'} not saved
          <Button size="sm" variant="ghost" class="h-8" onclick={() => saveMove(id, m.x, m.y)}>Retry</Button>
          <Button size="sm" variant="ghost" class="h-8" onclick={() => revertMove(id)}>Revert</Button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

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
    onEdit={a.manage ? (v) => {
        if (view === 'plan' && tablet.matches && a.editLayout) startEditing();
        openEditor(v);
      } : null}
    onMove={openMove}
    onPay={pay}
    onAddItems={addItems}
    onOpenOrder={openOrder}
  />
{/snippet}

<!-- Below 1280 the panel is a sheet (a bottom sheet on phones) -->
{#if !wide.matches}
  <Sheet.Root
    open={panelOpen}
    onOpenChange={(o) => {
      if (!o) {
        selectedId = null;
        editorOpen = false;
      }
    }}
  >
    <Sheet.Content
      side={tablet.matches ? 'right' : 'bottom'}
      showClose={false}
      class={cn('gap-0 p-0', tablet.matches ? 'w-[min(25rem,100%)]' : 'h-[88dvh]')}
    >
      <Sheet.Title class="sr-only">{editorOpen ? 'Table editor' : (selected?.name ?? 'Table')}</Sheet.Title>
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
      <Dialog.Title>Seat a walk-in at {walkIn?.name}</Dialog.Title>
      <Dialog.Description>The table shows as seated with no order until someone starts one.</Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>Guests</Field.Label>
      <QuantityStepper label="Guests" value={guests} min={1} max={walkIn?.capacity ? Math.max(walkIn.capacity, 1) : 50} size="touch" onValueChange={(v) => (guests = v)} />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (walkInOpen = false)}>Cancel</Button>
      <Button onclick={seatWalkInNow}>Seat</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Set status -->
<Dialog.Root bind:open={statusOpen}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Set {statusFor?.name} status</Dialog.Title>
      <Dialog.Description>Out of service and maintenance keep guests from being seated here.</Dialog.Description>
    </Dialog.Header>
    <RadioGroup
      aria-label="Status"
      bind:value={statusValue}
      options={[
        { value: 'available', label: 'Free' },
        { value: 'maintenance', label: 'Maintenance', description: 'Being cleaned or fixed for a while' },
        { value: 'out_of_service', label: 'Out of service', description: 'Not in use until set free again' },
      ]}
    />
    {#if statusValue !== 'available'}
      <Field.Root>
        <Field.Label>Note <span class="font-normal text-muted-foreground">(optional)</span></Field.Label>
        <Input bind:value={statusNote} maxlength={200} placeholder="Wobbly leg, booked for repair" />
      </Field.Root>
    {/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (statusOpen = false)}>Cancel</Button>
      <Button variant={statusValue === 'out_of_service' ? 'destructive' : 'primary'} onclick={saveStatus}>Set status</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={endOpen}
  title="Free {ending?.table.name} anyway?"
  description="Order {ending?.order ?? ''} still has {ending ? tileMoney(ending.due, t.currency) : ''} due. It stays open in Orders."
  confirmLabel="Free table"
  cancelLabel="Keep table"
  tone="destructive"
  onConfirm={() => {
    endOpen = false;
    const e = ending;
    if (e) void act(e.table, () => endTableSession(w.client, t.businessId, e.table.id), `${e.table.name} is free`);
  }}
/>

<ConfirmDialog
  bind:open={leaveOpen}
  title="{failedMoves.length} {failedMoves.length === 1 ? "move didn't" : "moves didn't"} save"
  description="Leave the layout editor and put those tables back?"
  confirmLabel="Discard moves"
  cancelLabel="Stay"
  onConfirm={() => {
    leaveOpen = false;
    stopEditing(true);
  }}
/>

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
        <Sheet.Title>Add to waitlist</Sheet.Title>
        <Sheet.Description>They show up in the queue on every device.</Sheet.Description>
      </Sheet.Header>
      <div class="px-6 py-5"><AddPartyForm {w} onAdded={() => (partyOpen = false)} /></div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
