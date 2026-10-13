<script lang="ts">
  import {
    browserStorage,
    cancelReservation,
    completeReservation,
    confirmReservation,
    deleteReservation,
    fetchReservations,
    formatDayKey,
    markReservationNoShow,
    minutesOfDay,
    nextDateKey,
    prevDateKey,
    readReservationsView,
    reservationStartMs,
    seatReservation,
    tablesKeys,
    writeReservationsView,
    type ReservationFilters,
    type ReservationPreset,
    type ReservationView,
    type TableView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    RESERVATION_STATUSES,
    RESERVATION_STATUS_META,
    lateMinutes,
    primaryReservationAction,
    reservationActions,
    statusLabel,
    statusTone,
    type ReservationAction,
  } from '@ocopus/domain/browser';
  import {
    Button,
    ConfirmDialog,
    DateStepper,
    Dialog,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    IconButton,
    OptionGroup,
    SegmentedControl,
    Select,
    Skeleton,
    StatStrip,
    StatusBadge,
    Textarea,
    Timeline,
    cn,
    toast,
    type TimelineBar,
    type TimelineRow,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { writeMessage } from '$lib/tables/errors';
  import { nowTime } from '$lib/tables/format';
  import { inField, useMedia } from '$lib/tables/media.svelte';
  import ReservationSheet from '$lib/tables/ReservationSheet.svelte';
  import SeatPicker from '$lib/tables/SeatPicker.svelte';
  import {
    dayReservationsQuery,
    getTablesWorkspace,
    refreshReservations,
    reservationStatsQuery,
    tablesQuery,
  } from '$lib/tables/workspace';

  /**
   * Reservations (tables-brief §5; PRD 05 TBL-FR-21..30, -46). Day-first: Today
   * with a date stepper, a Next up card, stats, then a list grouped by time
   * slot (covers per slot) or a timeline by table for one day (D6). Filters
   * run on the server and live in the URL. Each row offers its one legal
   * verb; the rest sit in ⋯. Every write refetches (TBL-FR-28).
   */
  const w = getTablesWorkspace();
  const t = $derived(w.page);
  const a = $derived(t.access);
  const r = $derived(a.reservations);
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const desk = useMedia('(min-width: 1024px)');
  const storage = browserStorage();
  const refresh = () => refreshReservations(queryClient, t.businessId);
  const today = $derived(w.today());

  // ── URL state ───────────────────────────────────────────────────────
  const params = $derived(page.url.searchParams);
  const preset = $derived(
    (['day', 'upcoming', 'past', 'all'].includes(params.get('view') ?? '')
      ? params.get('view')
      : 'day') as ReservationPreset,
  );
  const date = $derived(
    /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date')! : today,
  );
  const status = $derived(params.get('status') || null);
  const statusOptions = [
    { value: 'any', label: 'Any status' },
    { value: 'pending,confirmed', label: 'Still to come' },
    ...RESERVATION_STATUSES.map((s) => ({
      value: s,
      label: statusLabel(RESERVATION_STATUS_META, s),
    })),
  ];
  const pageNo = $derived(Math.max(0, Number(params.get('page') ?? '0') || 0));
  const SIZE = 20;

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (!('page' in next)) url.searchParams.delete('page');
    void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
  }

  let layout = $state<'list' | 'timeline'>(readReservationsView(storage));
  const timelineOn = $derived(layout === 'timeline' && preset === 'day' && desk.matches);

  const filters = $derived<ReservationFilters>({
    preset,
    date,
    status,
    search: null,
    limit: SIZE,
    offset: pageNo * SIZE,
  });
  const list = createQuery(() => ({
    queryKey: tablesKeys.reservationList(t.businessId, filters),
    queryFn: () => fetchReservations(w.client, t.businessId, filters, today),
    refetchInterval: preset === 'day' ? 60_000 : false,
    refetchOnWindowFocus: true,
    enabled: r.read && !timelineOn,
  }));
  const stats = createQuery(() => reservationStatsQuery(w));
  const todayList = createQuery(() => dayReservationsQuery(w, today));
  const day = createQuery(() => ({
    ...dayReservationsQuery(w, date),
    enabled: r.read && timelineOn,
  }));
  const tables = createQuery(() => tablesQuery(w));

  // ── Next up (TBL-FR-46) ─────────────────────────────────────────────
  const nextUp = $derived.by(() => {
    const nowT = nowTime(t.timezone, now.current);
    const upcoming = (todayList.data ?? []).filter(
      (b) => b.status === 'pending' || b.status === 'confirmed',
    );
    return upcoming.find((b) => b.time >= nowT) ?? upcoming[0] ?? null;
  });
  const relative = (b: ReservationView) => {
    const late = lateMinutes(b.status, reservationStartMs(b, t.timezone), now.current);
    if (late !== null) return { text: `Late ${late} min`, late: true };
    const diff = Math.round((reservationStartMs(b, t.timezone) - now.current) / 60_000);
    if (diff <= 0) return { text: 'now', late: false };
    if (diff < 60) return { text: `in ${diff} min`, late: false };
    return {
      text: `in ${Math.floor(diff / 60)} h ${diff % 60 ? `${diff % 60} min` : ''}`.trim(),
      late: false,
    };
  };

  // ── Rows and slots ──────────────────────────────────────────────────
  const rows = $derived(list.data?.reservations ?? []);
  const groups = $derived.by(() => {
    const out: { key: string; label: string; rows: ReservationView[] }[] = [];
    for (const row of rows) {
      const key = preset === 'day' ? row.time : row.date;
      let g = out.find((x) => x.key === key);
      if (!g) {
        g = { key, label: preset === 'day' ? row.time : formatDayKey(row.date), rows: [] };
        out.push(g);
      }
      g.rows.push(row);
    }
    return out;
  });
  const covers = (rs: readonly ReservationView[]) =>
    rs
      .filter((x) => x.status !== 'cancelled' && x.status !== 'no_show')
      .reduce((n, x) => n + x.partySize, 0);
  let expanded = $state<string | null>(null);

  // ── Actions ─────────────────────────────────────────────────────────
  let busy = $state<string | null>(null);
  const verbLabel: Record<ReservationAction, string> = {
    confirm: 'Confirm',
    seat: 'Seat',
    complete: 'Complete',
    cancel: 'Cancel…',
    no_show: 'No-show',
  };

  async function run(
    b: ReservationView,
    fn: () => Promise<unknown>,
    success: string,
    action?: { label: string; onClick: () => void },
  ) {
    busy = b.id;
    try {
      await fn();
      toast.success(success, action ? { action } : undefined);
    } catch (failure) {
      toast.error("Couldn't update the booking", { description: writeMessage(failure) });
    } finally {
      busy = null;
      refresh();
    }
  }

  // Seat (TBL-FR-24, -26)
  let seatFor = $state<ReservationView | null>(null);
  let seatOpen = $state(false);
  let seatBusy = $state(false);
  let seatFailure = $state<string | null>(null);
  async function seatAt(table: TableView) {
    const b = seatFor;
    if (!b) return;
    seatBusy = true;
    seatFailure = null;
    try {
      await seatReservation(w.client, t.businessId, b.id, table.id);
      seatOpen = false;
      toast.success(`${b.name} seated at ${table.name}`, {
        description: 'No order yet.',
        action: a.startOrder
          ? { label: 'Start order', onClick: () => goto(`${t.tenant}/pos?table=${table.id}`) }
          : undefined,
      });
    } catch (failure) {
      seatFailure = writeMessage(failure);
    } finally {
      seatBusy = false;
      refresh();
    }
  }

  // Cancel with a reason; No-show confirm
  let cancelFor = $state<ReservationView | null>(null);
  let cancelOpen = $state(false);
  let reason = $state('');
  let reasonChip = $state('');
  const REASONS = ['Guest cancelled', 'No reply', 'Restaurant closed', 'Other'];
  let noShowFor = $state<ReservationView | null>(null);
  let noShowOpen = $state(false);
  let deleteFor = $state<ReservationView | null>(null);
  let deleteOpen = $state(false);

  function doAction(b: ReservationView, act: ReservationAction) {
    if (act === 'confirm')
      void run(
        b,
        () => confirmReservation(w.client, t.businessId, b.id),
        `Confirmed ${b.name} · ${b.time}`,
      );
    else if (act === 'complete')
      void run(b, () => completeReservation(w.client, t.businessId, b.id), `Completed ${b.name}`);
    else if (act === 'seat') {
      seatFor = b;
      seatFailure = null;
      seatOpen = true;
    } else if (act === 'cancel') {
      cancelFor = b;
      reason = '';
      reasonChip = '';
      cancelOpen = true;
    } else if (act === 'no_show') {
      noShowFor = b;
      noShowOpen = true;
    }
  }

  // New / edit
  let sheetOpen = $state(false);
  let editing = $state<ReservationView | null>(null);
  let prefill = $state<{ date?: string; time?: string; tableId?: string | null } | null>(null);
  function newBooking(p: typeof prefill = null) {
    editing = null;
    prefill = p ?? { date: preset === 'day' ? date : today };
    sheetOpen = true;
  }
  function edit(b: ReservationView) {
    editing = b;
    prefill = null;
    sheetOpen = true;
  }

  // ── Timeline (brief §5.2) ───────────────────────────────────────────
  const dayRows = $derived(timelineOn ? (day.data ?? []) : []);
  const tl = $derived.by(() => {
    const ts = tables.data ?? [];
    const visible = dayRows.filter((b) => b.status !== 'cancelled' && b.status !== 'no_show');
    const rowsOut: TimelineRow[] = [];
    const unassigned = visible.filter((b) => !b.tableId || !ts.some((x) => x.id === b.tableId));
    rowsOut.push({
      id: 'none',
      label: 'No table',
      sub: `${unassigned.length} ${unassigned.length === 1 ? 'booking' : 'bookings'}`,
    });
    const secs = [...new Set(ts.map((x) => x.section))];
    for (const s of secs) {
      const here = ts.filter((x) => x.section === s);
      const c = covers(visible.filter((b) => here.some((x) => x.id === b.tableId)));
      rowsOut.push({ id: `sec:${s}`, label: s, sub: `${c} covers`, header: true });
      for (const x of here) rowsOut.push({ id: x.id, label: x.name, sub: `${x.capacity} seats` });
    }
    const bars: TimelineBar[] = [];
    const isToday = date === today;
    const nowMin = minutesOfDay(nowTime(t.timezone, now.current));
    const sessions: { tableId: string; start: number; end: number }[] = [];
    if (isToday) {
      for (const x of ts) {
        if (x.status !== 'occupied' || !x.session?.startedAt) continue;
        const startedMin = Math.max(
          0,
          nowMin - Math.floor((now.current - Date.parse(x.session.startedAt)) / 60_000),
        );
        if (x.session.reservationId && visible.some((b) => b.id === x.session?.reservationId))
          continue;
        const end = Math.max(nowMin + 15, startedMin + x.turnMin);
        sessions.push({ tableId: x.id, start: startedMin, end });
      }
    }
    for (const b of visible) {
      const start = minutesOfDay(b.time);
      const end = start + b.durationMin;
      const rowId = b.tableId && ts.some((x) => x.id === b.tableId) ? b.tableId : 'none';
      const overlap = sessions.find(
        (s) => s.tableId === rowId && s.end > start && s.start < end && b.status !== 'seated',
      );
      const tone =
        b.status === 'pending'
          ? 'pending'
          : b.status === 'confirmed'
            ? 'confirmed'
            : b.status === 'seated'
              ? 'seated'
              : 'done';
      bars.push({
        id: b.id,
        rowId,
        start,
        end,
        label: `${b.name} · ${b.partySize}`,
        tone,
        alert: !!overlap,
        description: `${b.name}, ${b.partySize} guests, ${b.time}, ${statusLabel(RESERVATION_STATUS_META, b.status).toLowerCase()}${overlap ? ', overlaps a party still seated' : ''}`,
      });
    }
    for (const s of sessions) {
      const x = ts.find((v) => v.id === s.tableId)!;
      const clash = bars.some((b) => b.rowId === s.tableId && b.alert);
      bars.push({
        id: `session:${s.tableId}`,
        rowId: s.tableId,
        start: s.start,
        end: s.end,
        label: `Seated · ${Math.max(0, nowMin - s.start)} m`,
        tone: 'session',
        passive: true,
        alert: clash,
        description: `${x.name} seated now${clash ? ', may overrun the next booking' : ''}`,
      });
    }
    const earliest = Math.min(17 * 60, ...bars.map((b) => Math.floor(b.start / 60) * 60));
    const latest = Math.max(23 * 60, ...bars.map((b) => Math.ceil(b.end / 60) * 60));
    return {
      rows: rowsOut,
      bars,
      start: Math.max(
        0,
        Math.min(earliest, isToday ? Math.floor(nowMin / 60) * 60 - 60 : earliest),
      ),
      end: Math.min(24 * 60, latest),
      now: isToday ? nowMin : null,
    };
  });
  const dayBooking = (id: string) => dayRows.find((b) => b.id === id) ?? null;
  let barFor = $state<ReservationView | null>(null);
  let barOpen = $state(false);

  function onKey(event: KeyboardEvent) {
    if (inField(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.key === 'n' || event.key === 'N') && r.write) {
      event.preventDefault();
      newBooking();
    } else if (event.key === 't' || event.key === 'T') setParams({ view: null, date: null });
    else if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      preset === 'day' &&
      !timelineOn
    ) {
      const next = event.key === 'ArrowRight' ? nextDateKey(date) : prevDateKey(date);
      setParams({ date: next === today ? null : next });
    } else if ((event.key === 'l' || event.key === 'L') && preset === 'day') setLayout('list');
    else if ((event.key === 'g' || event.key === 'G') && preset === 'day' && desk.matches)
      setLayout('timeline');
  }
  function setLayout(v: 'list' | 'timeline') {
    layout = v;
    writeReservationsView(storage, v);
  }

  const statsView = $derived(
    [
      {
        id: 'today',
        label: 'Today',
        value: stats.data ? String(stats.data.today) : stats.isError ? null : '·',
        loading: stats.isPending,
      },
      {
        id: 'upcoming',
        label: 'Upcoming',
        value: stats.data ? String(stats.data.upcoming) : stats.isError ? null : '·',
        loading: stats.isPending,
      },
      {
        id: 'pending',
        label: 'Pending',
        value: stats.data ? String(stats.data.pending) : stats.isError ? null : '·',
        loading: stats.isPending,
      },
      {
        id: 'confirmed',
        label: 'Confirmed',
        value: stats.data ? String(stats.data.confirmed) : stats.isError ? null : '·',
        loading: stats.isPending,
      },
      {
        id: 'cancelled',
        label: 'Cancelled',
        value: stats.data ? String(stats.data.cancelled) : stats.isError ? null : '·',
        loading: stats.isPending,
      },
    ].map((s) => ({ ...s, onRetry: stats.isError ? () => stats.refetch() : null })),
  );
  const total = $derived(list.data?.total ?? 0);
  const filtered = $derived(!!status || preset !== 'day' || date !== today);
</script>

<svelte:window onkeydown={onKey} />

{#if !r.read}
  <EmptyState
    icon="lock"
    align="start"
    title={r.reason === 'feature_disabled'
      ? 'Reservations are turned off'
      : "You can't open reservations"}
    description={r.reason === 'feature_disabled'
      ? 'An owner can turn on Reservations in Settings.'
      : 'Your role doesn’t include reservations.'}
  />
{:else}
  <div class="flex flex-col gap-6 pb-24 lg:pb-8">
    <!-- Next up -->
    {#if todayList.isPending}
      <Skeleton class="h-[4.5rem] w-full rounded-2xl" />
    {:else if todayList.isError}
      <div
        class="flex items-center gap-3 rounded-2xl border px-5 py-4 text-sm text-muted-foreground"
      >
        Couldn't load today's bookings. <Button
          variant="ghost"
          size="sm"
          onclick={() => todayList.refetch()}>Retry</Button
        >
      </div>
    {:else if nextUp}
      {@const rel = relative(nextUp)}
      <section
        class="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border bg-card px-5 py-4"
        aria-label="Next up"
      >
        <div class="flex flex-col">
          <span class="text-[0.75rem] font-medium tracking-wide text-muted-foreground uppercase"
            >Next up</span
          >
          <span class="flex items-baseline gap-2">
            <span class="text-[1.5rem] leading-8 font-semibold tabular-nums">{nextUp.time}</span>
            <span
              class={cn(
                'text-[0.875rem] tabular-nums',
                rel.late ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
              )}>{rel.text}</span
            >
          </span>
        </div>
        <div class="flex min-w-0 flex-1 flex-col">
          <span class="truncate text-[1rem] font-semibold text-foreground">{nextUp.name}</span>
          <span class="truncate text-[0.875rem] text-muted-foreground">
            {nextUp.partySize} guests · {nextUp.tableName ?? 'No table'} · {statusLabel(
              RESERVATION_STATUS_META,
              nextUp.status,
            )}{#if nextUp.notes}
              · {nextUp.notes}{/if}
          </span>
        </div>
        {#if r.write && !a.graceReadOnly}
          <div class="flex gap-2">
            {#if nextUp.status === 'pending'}
              <Button
                variant="outline"
                size="touch"
                disabled={busy === nextUp.id}
                onclick={() => doAction(nextUp!, 'confirm')}>Confirm</Button
              >
            {/if}
            <Button size="touch" onclick={() => doAction(nextUp!, 'seat')}>Seat</Button>
          </div>
        {/if}
      </section>
    {:else}
      <p class="rounded-2xl border border-dashed px-5 py-4 text-[0.9375rem] text-muted-foreground">
        No more bookings today.
      </p>
    {/if}

    <StatStrip stats={statsView} />

    <!-- Filters -->
    <div class="flex flex-wrap items-center gap-3">
      <SegmentedControl
        aria-label="Bookings to show"
        value={preset}
        onValueChange={(v) => setParams({ view: v === 'day' ? null : v, date: null })}
        options={[
          { value: 'day', label: date === today || preset !== 'day' ? 'Today' : 'Day' },
          { value: 'upcoming', label: 'Upcoming' },
          { value: 'past', label: 'Past' },
          { value: 'all', label: 'All' },
        ]}
      />
      {#if preset === 'day'}
        <DateStepper
          value={date}
          {today}
          format={formatDayKey}
          onchange={(k) => setParams({ date: k === today ? null : k })}
        />
      {/if}
      <!-- The name holds the visible choice too (WCAG 2.5.3, label in name). -->
      <Select
        aria-label="Status: {statusOptions.find((o) => o.value === (status ?? 'any'))?.label ??
          'Any status'}"
        value={status ?? 'any'}
        onValueChange={(v) => setParams({ status: v === 'any' ? null : v })}
        options={statusOptions}
        class="w-44"
      />
      <span class="flex-1"></span>
      {#if preset === 'day' && desk.matches}
        <SegmentedControl
          aria-label="Layout"
          value={layout}
          onValueChange={(v) => setLayout(v as 'list' | 'timeline')}
          options={[
            { value: 'list', label: 'List', icon: 'list' },
            { value: 'timeline', label: 'Timeline', icon: 'timeline' },
          ]}
        />
      {/if}
      {#if r.write}
        <Button disabled={a.graceReadOnly} onclick={() => newBooking()} class="max-lg:hidden"
          ><Icon name="calendar-add" size={16} /> New booking</Button
        >
      {/if}
    </div>

    {#if timelineOn}
      {#if day.isPending || tables.isPending}
        <Skeleton class="h-96 w-full rounded-[20px]" />
      {:else if day.isError}
        <ErrorState
          title="Couldn't load the day"
          message="Check the connection and try again."
          onRetry={() => day.refetch()}
          class="items-start text-left"
        />
      {:else}
        <Timeline
          class="h-[min(36rem,calc(100dvh-24rem))] min-h-80"
          label="Bookings on {formatDayKey(date)}"
          rows={tl.rows}
          bars={tl.bars}
          start={tl.start}
          end={tl.end}
          now={tl.now}
          scrollTo={tl.now !== null ? tl.now - 60 : null}
          onbar={(id) => {
            barFor = dayBooking(id);
            if (barFor) barOpen = true;
          }}
          oncell={r.write && !a.graceReadOnly
            ? (rowId, minute) =>
                newBooking({
                  date,
                  time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
                  tableId: rowId === 'none' ? null : rowId,
                })
            : undefined}
        />
        {#if dayRows.length === 0}<p class="text-sm text-muted-foreground">
            Nothing booked on {formatDayKey(date)}. Click a time on a table to add one.
          </p>{/if}
      {/if}
    {:else if list.isPending}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">Loading bookings…</span>
        {#each [0, 1, 2, 3, 4, 5] as i (i)}
          <div class="flex items-center gap-4 py-4">
            <Skeleton class="h-5 w-12" /><Skeleton class="h-5 w-48" /><Skeleton
              class="h-5 w-10"
            /><Skeleton class="ml-auto h-9 w-24" />
          </div>
        {/each}
      </div>
    {:else if list.isError}
      <ErrorState
        title="Couldn't load bookings"
        message="Check the connection and try again."
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if rows.length === 0}
      <EmptyState
        icon="reservations"
        align="start"
        title={filtered
          ? preset === 'day'
            ? `Nothing booked for ${date === today ? 'today' : formatDayKey(date)}`
            : 'No bookings match'
          : 'No bookings yet'}
        description={filtered
          ? 'Try another day or status.'
          : 'Phone and walk-up bookings you add show up here.'}
      >
        {#snippet actions()}
          {#if r.write}<Button onclick={() => newBooking()}
              ><Icon name="calendar-add" size={16} /> New booking</Button
            >{/if}
        {/snippet}
      </EmptyState>
    {:else}
      <div class="flex flex-col gap-6">
        {#each groups as g (g.key)}
          <section aria-label={g.label} class="flex flex-col">
            <h2 class="border-b pb-2 text-[0.8125rem] text-muted-foreground">
              <span class="font-semibold text-foreground tabular-nums">{g.label}</span>
              · {g.rows.length}
              {g.rows.length === 1 ? 'booking' : 'bookings'} · {covers(g.rows)} guests
            </h2>
            <ul class="divide-y">
              {#each g.rows as b (b.id)}
                {@const verb = primaryReservationAction(b.status)}
                {@const late = lateMinutes(
                  b.status,
                  reservationStartMs(b, t.timezone),
                  now.current,
                )}
                {@const more = reservationActions(b.status).filter((x) => x !== verb)}
                <li
                  class={cn(
                    b.status === 'cancelled' || b.status === 'no_show'
                      ? 'text-muted-foreground'
                      : '',
                  )}
                >
                  <div
                    class="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 py-2.5 sm:flex-nowrap"
                  >
                    <Button
                      variant="ghost"
                      class="h-auto min-w-0 flex-1 justify-start gap-4 px-0 py-1 text-left font-normal hover:bg-transparent"
                      aria-expanded={expanded === b.id}
                      onclick={() => (expanded = expanded === b.id ? null : b.id)}
                    >
                      <span
                        class={cn(
                          'w-12 shrink-0 text-[1.0625rem] font-semibold tabular-nums',
                          b.status === 'cancelled' && 'line-through',
                        )}>{b.time}</span
                      >
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate text-[0.9375rem] font-medium text-foreground"
                          >{b.name}</span
                        >
                        <span class="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
                          {b.partySize} guests · {b.tableName ??
                            (b.tableId ? 'Table removed' : 'No table')}{#if b.phone}
                            · {b.phone}{/if}{#if b.notes}
                            · “{b.notes}”{/if}
                        </span>
                      </span>
                      {#if late !== null}
                        <span
                          class="flex shrink-0 items-center gap-1 text-[0.8125rem] font-medium text-warning-soft-foreground"
                          ><Icon name="late" size={16} />Late {late} min</span
                        >
                      {/if}
                      <StatusBadge
                        class="shrink-0"
                        tone={statusTone(RESERVATION_STATUS_META, b.status)}
                        label={statusLabel(RESERVATION_STATUS_META, b.status)}
                      />
                    </Button>
                    {#if r.write && !a.graceReadOnly}
                      <div class="flex shrink-0 items-center gap-1">
                        {#if verb}
                          <Button
                            variant={verb === 'seat' ? 'primary' : 'outline'}
                            size="sm"
                            class="h-10 min-w-24"
                            disabled={busy === b.id}
                            aria-busy={busy === b.id}
                            onclick={() => doAction(b, verb)}>{verbLabel[verb]}</Button
                          >
                        {/if}
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger>
                            {#snippet child({ props })}
                              <IconButton {...props} label="More for {b.name}" icon="more" />
                            {/snippet}
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Content align="end">
                            {#each more as m (m)}
                              <DropdownMenu.Item onSelect={() => doAction(b, m)}
                                >{verbLabel[m]}</DropdownMenu.Item
                              >
                            {/each}
                            {#if b.status === 'pending' || b.status === 'confirmed'}
                              <DropdownMenu.Item onSelect={() => edit(b)}>Edit</DropdownMenu.Item>
                            {/if}
                            {#if r.remove}
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item
                                class="text-destructive"
                                onSelect={() => {
                                  deleteFor = b;
                                  deleteOpen = true;
                                }}>Delete</DropdownMenu.Item
                              >
                            {/if}
                          </DropdownMenu.Content>
                        </DropdownMenu.Root>
                      </div>
                    {/if}
                  </div>
                  {#if expanded === b.id}
                    <dl
                      class="mb-3 ml-16 grid grid-cols-[8rem_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-muted/50 px-4 py-3 text-[0.8125rem]"
                    >
                      {#if b.notes}<dt class="text-muted-foreground">Notes</dt>
                        <dd>{b.notes}</dd>{/if}
                      {#if b.specialRequests}<dt class="text-muted-foreground">Requests</dt>
                        <dd>{b.specialRequests}</dd>{/if}
                      {#if b.email}<dt class="text-muted-foreground">Email</dt>
                        <dd>{b.email}</dd>{/if}
                      <dt class="text-muted-foreground">Length</dt>
                      <dd>{b.durationMin} min</dd>
                      {#if b.source}<dt class="text-muted-foreground">Source</dt>
                        <dd class="capitalize">{b.source}</dd>{/if}
                      {#if b.cancellationReason}<dt class="text-muted-foreground">Cancelled</dt>
                        <dd>{b.cancellationReason}</dd>{/if}
                    </dl>
                  {/if}
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
      {#if total > SIZE}
        <nav
          class="flex items-center justify-between gap-3 border-t pt-4 text-[0.875rem] text-muted-foreground"
          aria-label="Pages"
        >
          <span class="tabular-nums"
            >Showing {pageNo * SIZE + 1}–{Math.min(total, (pageNo + 1) * SIZE)} of {total}</span
          >
          <span class="flex gap-2">
            <Button
              variant="outline"
              disabled={pageNo === 0}
              onclick={() => setParams({ page: String(pageNo - 1) })}>Previous</Button
            >
            <Button
              variant="outline"
              disabled={(pageNo + 1) * SIZE >= total}
              onclick={() => setParams({ page: String(pageNo + 1) })}>Next</Button
            >
          </span>
        </nav>
      {/if}
    {/if}
  </div>

  {#if r.write}
    <div class="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 lg:hidden">
      <Button size="touch" class="shadow-lg" disabled={a.graceReadOnly} onclick={() => newBooking()}
        ><Icon name="calendar-add" size={20} /> New booking</Button
      >
    </div>
  {/if}
{/if}

<ReservationSheet
  bind:open={sheetOpen}
  {w}
  tables={tables.data ?? []}
  {editing}
  {prefill}
  onSaved={refresh}
/>

{#if seatFor}
  <SeatPicker
    bind:open={seatOpen}
    title="Seat {seatFor.name}"
    subtitle="{seatFor.partySize} guests · {seatFor.time}"
    partySize={seatFor.partySize}
    purpose="seat-booking"
    tables={tables.data}
    loading={tables.isPending}
    error={tables.error}
    preselect={seatFor.tableId}
    busy={seatBusy}
    failure={seatFailure}
    onRetry={() => tables.refetch()}
    onPick={seatAt}
  />
{/if}

<Dialog.Root bind:open={cancelOpen}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Cancel {cancelFor?.name}'s booking?</Dialog.Title>
      <Dialog.Description
        >{cancelFor?.partySize} guests · {cancelFor ? formatDayKey(cancelFor.date) : ''} at {cancelFor?.time}.
        Their table is freed.</Dialog.Description
      >
    </Dialog.Header>
    <Field.Root>
      <Field.Label
        >Reason <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
      >
      <OptionGroup
        mode="single"
        aria-label="Reason"
        value={reasonChip}
        options={REASONS.map((x) => ({ value: x, label: x }))}
        onChange={(v: string) => {
          reasonChip = v;
          if (v !== 'Other') reason = v;
          else reason = '';
        }}
      />
      <Textarea bind:value={reason} rows={2} maxlength={500} class="mt-2" />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (cancelOpen = false)}>Keep booking</Button>
      <Button
        variant="destructive"
        onclick={() => {
          const b = cancelFor;
          cancelOpen = false;
          if (b)
            void run(
              b,
              () => cancelReservation(w.client, t.businessId, b.id, reason.trim() || null),
              `Cancelled ${b.name}`,
            );
        }}>Cancel booking</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={noShowOpen}
  title="Mark {noShowFor?.name} as a no-show?"
  description="This frees {noShowFor?.tableName ?? 'their table'} for the rest of the day."
  confirmLabel="No-show"
  cancelLabel="Back"
  tone="destructive"
  onConfirm={() => {
    const b = noShowFor;
    noShowOpen = false;
    if (b)
      void run(
        b,
        () => markReservationNoShow(w.client, t.businessId, b.id),
        `${b.name} marked as a no-show`,
      );
  }}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title="Delete {deleteFor?.name}'s booking?"
  description="It's removed from the book for good. Cancel it instead to keep a record."
  confirmLabel="Delete"
  tone="destructive"
  onConfirm={() => {
    const b = deleteFor;
    deleteOpen = false;
    if (b) void run(b, () => deleteReservation(w.client, t.businessId, b.id), 'Booking deleted');
  }}
/>

<Dialog.Root bind:open={barOpen}>
  <Dialog.Content class="max-w-md">
    {#if barFor}
      {@const b = barFor}
      <Dialog.Header>
        <Dialog.Title>{b.name} · {b.time}</Dialog.Title>
        <Dialog.Description>
          {b.partySize} guests · {b.tableName ?? 'No table'} · {b.durationMin} min · {statusLabel(
            RESERVATION_STATUS_META,
            b.status,
          )}
        </Dialog.Description>
      </Dialog.Header>
      {#if b.notes}<p class="text-sm text-muted-foreground">“{b.notes}”</p>{/if}
      {#if b.phone}<p class="text-sm tabular-nums">{b.phone}</p>{/if}
      <Dialog.Footer>
        {#if r.write && !a.graceReadOnly}
          {#if b.status === 'pending' || b.status === 'confirmed'}
            <Button
              variant="outline"
              onclick={() => {
                barOpen = false;
                edit(b);
              }}>Edit</Button
            >
          {/if}
          {#each reservationActions(b.status) as m (m)}
            <Button
              variant={m === primaryReservationAction(b.status) ? 'primary' : 'outline'}
              onclick={() => {
                barOpen = false;
                doAction(b, m);
              }}>{verbLabel[m]}</Button
            >
          {/each}
        {:else}
          <Button variant="outline" onclick={() => (barOpen = false)}>Close</Button>
        {/if}
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
