<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    statusTone,
    type ReservationAction,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    ConfirmDialog,
    DateStepper,
    Dialog,
    DropdownMenu,
    ErrorState,
    Field,
    Icon,
    IconButton,
    ListSkeleton,
    OptionGroup,
    PageEmpty,
    Section,
    SegmentedControl,
    Select,
    Skeleton,
    StatusBadge,
    Textarea,
    Timeline,
    cn,
    toast,
    type TimelineBar,
    type TimelineRow,
  } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { writeMessage } from '$lib/tables/errors';
  import { nowTime } from '$lib/tables/format';
  import { reservationStatusLabel } from '$lib/i18n/labels';
  import { inField, useMedia } from '$lib/tables/media.svelte';
  import OnlineRequests from '$lib/tables/OnlineRequests.svelte';
  import ReservationSheet from '$lib/tables/ReservationSheet.svelte';
  import SeatPicker from '$lib/tables/SeatPicker.svelte';
  import {
    dayReservationsQuery,
    getTablesWorkspace,
    refreshReservations,
    reservationStatsQuery,
    tablesQuery,
  } from '$lib/tables/workspace';

  /** A `tel:` link (MANAGER+ only get a full number to call, CX13). */
  const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;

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
  const statusOptions = $derived([
    { value: 'any', label: m.tables_res_any_status() },
    { value: 'pending,confirmed', label: m.tables_res_still_to_come() },
    ...RESERVATION_STATUSES.map((s) => ({
      value: s,
      label: reservationStatusLabel(s),
    })),
  ]);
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
    // Read behind another query's state (`a || b`): notify on every change (UI-0).
    notifyOnChangeProps: 'all',
  }));
  const tables = createQuery(() => ({
    ...tablesQuery(w),
    notifyOnChangeProps: 'all' as const,
  }));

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
    if (late !== null) return { text: m.tables_late_min({ minutes: String(late) }), late: true };
    const diff = Math.round((reservationStartMs(b, t.timezone) - now.current) / 60_000);
    if (diff <= 0) return { text: m.tables_res_now(), late: false };
    if (diff < 60) return { text: m.tables_res_in_min({ minutes: String(diff) }), late: false };
    return {
      text:
        diff % 60
          ? m.tables_res_in_h_min({
              hours: String(Math.floor(diff / 60)),
              minutes: String(diff % 60),
            })
          : m.tables_res_in_h({ hours: String(Math.floor(diff / 60)) }),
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
  const VERBS: Record<ReservationAction, () => string> = {
    confirm: m.common_confirm,
    seat: m.tables_seat,
    complete: m.tables_res_complete,
    cancel: m.tables_res_cancel_menu,
    no_show: m.tables_res_status_no_show,
  };
  const verbLabel = (act: ReservationAction) => VERBS[act]();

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
      toast.error(m.tables_res_update_failed(), { description: writeMessage(failure) });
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
      toast.success(m.tables_wait_seated_at({ name: b.name, table: table.name }), {
        description: m.tables_wait_no_order(),
        action: a.startOrder
          ? {
              label: m.tables_details_start_order(),
              onClick: () => goto(`${t.tenant}/pos?table=${table.id}`),
            }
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
  const REASON_WORDS: Record<string, () => string> = {
    'Guest cancelled': m.tables_res_reason_guest,
    'No reply': m.tables_res_reason_no_reply,
    'Restaurant closed': m.tables_res_reason_closed,
    Other: m.orders_cancel_reason_other,
  };
  const reasonLabel = (x: string) => REASON_WORDS[x]?.() ?? x;
  let noShowFor = $state<ReservationView | null>(null);
  let noShowOpen = $state(false);
  let deleteFor = $state<ReservationView | null>(null);
  let deleteOpen = $state(false);

  function doAction(b: ReservationView, act: ReservationAction) {
    if (act === 'confirm')
      void run(
        b,
        () => confirmReservation(w.client, t.businessId, b.id),
        m.tables_res_confirmed_toast({ name: b.name, time: b.time }),
      );
    else if (act === 'complete')
      void run(
        b,
        () => completeReservation(w.client, t.businessId, b.id),
        m.tables_res_completed_toast({ name: b.name }),
      );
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
      label: m.tables_no_table(),
      sub: m.tables_res_bookings_n({ count: unassigned.length }),
    });
    const secs = [...new Set(ts.map((x) => x.section))];
    for (const s of secs) {
      const here = ts.filter((x) => x.section === s);
      const c = covers(visible.filter((b) => here.some((x) => x.id === b.tableId)));
      rowsOut.push({
        id: `sec:${s}`,
        label: s,
        sub: m.tables_res_covers({ count: String(c) }),
        header: true,
      });
      for (const x of here)
        rowsOut.push({
          id: x.id,
          label: x.name,
          sub: m.tables_desc_seats({ capacity: String(x.capacity) }),
        });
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
        description: [
          b.name,
          m.tables_guests_count({ count: String(b.partySize) }),
          b.time,
          reservationStatusLabel(b.status).toLowerCase(),
          ...(overlap ? [m.tables_res_overlaps()] : []),
        ].join(', '),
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
        label: m.tables_res_session_label({ minutes: String(Math.max(0, nowMin - s.start)) }),
        tone: 'session',
        passive: true,
        alert: clash,
        description: clash
          ? m.tables_res_session_clash({ table: x.name })
          : m.tables_res_session_desc({ table: x.name }),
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

  const total = $derived(list.data?.total ?? 0);
  const filtered = $derived(!!status || preset !== 'day' || date !== today);
  /** Nothing booked ever: the page shows the first-run state instead of its toolbar. */
  const firstRun = $derived(
    stats.isSuccess && stats.data.total === 0 && !filtered && list.isSuccess && rows.length === 0,
  );

  // ── Guests by hour (UI-4d): booked (not yet, hatched) and seated against the seats ──
  const dayAll = createQuery(() => ({
    ...dayReservationsQuery(w, date),
    enabled: r.read && preset === 'day',
    notifyOnChangeProps: 'all' as const,
  }));
  const seats = $derived(
    (tables.data ?? [])
      .filter((x) => x.status !== 'out_of_service' && x.status !== 'maintenance')
      .reduce((n, x) => n + x.capacity, 0),
  );
  const hourly = $derived.by((): BarDatum[] => {
    const held = (dayAll.data ?? []).filter(
      (b) => b.status !== 'cancelled' && b.status !== 'no_show',
    );
    if (held.length === 0) return [];
    const spans = held.map((b) => {
      const start = minutesOfDay(b.time);
      return { b, start, end: start + b.durationMin };
    });
    const first = Math.min(17 * 60, ...spans.map((x) => Math.floor(x.start / 60) * 60));
    const last = Math.min(
      24 * 60,
      Math.max(23 * 60, ...spans.map((x) => Math.ceil(x.end / 60) * 60)),
    );
    const out: BarDatum[] = [];
    for (let h = first; h < last; h += 60) {
      const here = spans.filter((x) => x.start < h + 60 && x.end > h);
      const booked = here
        .filter((x) => x.b.status === 'pending' || x.b.status === 'confirmed')
        .reduce((n, x) => n + x.b.partySize, 0);
      const seated = here
        .filter((x) => x.b.status === 'seated' || x.b.status === 'completed')
        .reduce((n, x) => n + x.b.partySize, 0);
      const label = `${String(h / 60).padStart(2, '0')}:00`;
      out.push({
        id: label,
        label,
        values: { seated, booked },
        display: {
          seated: m.tables_guests_count({ count: String(seated) }),
          booked: m.tables_guests_count({ count: String(booked) }),
        },
      });
    }
    return out;
  });
</script>

<svelte:window onkeydown={onKey} />

{#if !r.read}
  <PageEmpty
    kind={r.reason === 'feature_disabled' ? 'locked' : 'restricted'}
    title={r.reason === 'feature_disabled' ? m.tables_res_off_title() : m.tables_res_role_title()}
    description={r.reason === 'feature_disabled'
      ? m.tables_res_off_body()
      : m.tables_res_role_body()}
  />
{:else if firstRun}
  <PageEmpty
    kind="first-run"
    icon="reservations"
    title={m.tables_res_none_yet()}
    description={m.tables_res_none_yet_body()}
    action={r.write && !a.graceReadOnly
      ? { label: m.tables_new_booking(), onclick: () => newBooking(), icon: 'calendar-add' }
      : null}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 lg:pb-8">
    <!-- CX12: online booking requests waiting for staff (hidden when none). -->
    <OnlineRequests
      {w}
      canConfirm={r.write}
      canReject={r.reject}
      canSpam={r.rejectSpam}
      readOnly={a.graceReadOnly}
      onChanged={refresh}
    />

    <!-- Next up: the one booking the host acts on next (TBL-FR-46). -->
    {#if todayList.isPending}
      <ListSkeleton rows={1} />
    {:else if todayList.isError && !todayList.data}
      <ErrorState
        level={3}
        title={m.tables_res_today_failed()}
        message={m.tables_check_connection()}
        onRetry={() => todayList.refetch()}
        class="items-start text-left"
      />
    {:else if nextUp}
      {@const rel = relative(nextUp)}
      <Section title={m.tables_res_next_up()} id="next-up">
        <div class="flex flex-wrap items-center gap-x-6 gap-y-3 border-y py-3">
          <span class="flex items-baseline gap-2">
            <span class="text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] tabular-nums"
              >{nextUp.time}</span
            >
            <span
              class={cn(
                'text-[0.875rem] whitespace-nowrap tabular-nums',
                rel.late ? 'font-medium text-warning-ink' : 'text-muted-foreground',
              )}>{rel.text}</span
            >
          </span>
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-[0.9375rem] font-semibold text-foreground"
              >{nextUp.name}</span
            >
            <span class="truncate text-[0.8125rem] text-muted-foreground">
              {m.tables_guests_count({ count: String(nextUp.partySize) })} · {nextUp.tableName ??
                m.tables_no_table()} · {reservationStatusLabel(nextUp.status)}{#if nextUp.notes}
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
                  onclick={() => doAction(nextUp!, 'confirm')}>{m.common_confirm()}</Button
                >
              {/if}
              <Button size="touch" onclick={() => doAction(nextUp!, 'seat')}
                >{m.tables_seat()}</Button
              >
            </div>
          {/if}
        </div>
      </Section>
    {:else if (todayList.data?.length ?? 0) > 0 && stats.data}
      <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] text-muted-foreground">
        {m.tables_no_more_bookings()}
        {#if stats.data.upcoming > 0 && preset === 'day'}
          <Button
            variant="link"
            class="h-10 px-0"
            onclick={() => setParams({ view: 'upcoming', date: null })}
            >{m.tables_u4_res_see_upcoming({ count: String(stats.data.upcoming) })}</Button
          >
        {/if}
      </p>
    {/if}

    <!-- Filters -->
    <div class="flex flex-wrap items-center gap-3">
      <SegmentedControl
        aria-label={m.tables_res_to_show()}
        value={preset}
        onValueChange={(v) => setParams({ view: v === 'day' ? null : v, date: null })}
        options={[
          {
            value: 'day',
            label: date === today || preset !== 'day' ? m.common_today() : m.tables_res_day(),
          },
          { value: 'upcoming', label: m.tables_res_upcoming() },
          { value: 'past', label: m.tables_res_past() },
          { value: 'all', label: m.common_all() },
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
        aria-label={m.tables_res_status_aria({
          status:
            statusOptions.find((o) => o.value === (status ?? 'any'))?.label ??
            m.tables_res_any_status(),
        })}
        value={status ?? 'any'}
        onValueChange={(v) => setParams({ status: v === 'any' ? null : v })}
        options={statusOptions}
        class="w-44"
      />
      <span class="flex-1"></span>
      {#if preset === 'day' && desk.matches}
        <SegmentedControl
          aria-label={m.tables_print_layout()}
          value={layout}
          onValueChange={(v) => setLayout(v as 'list' | 'timeline')}
          options={[
            { value: 'list', label: m.tables_res_list(), icon: 'list' },
            { value: 'timeline', label: m.tables_res_timeline(), icon: 'timeline' },
          ]}
        />
      {/if}
      {#if r.write}
        <Button disabled={a.graceReadOnly} onclick={() => newBooking()} class="max-lg:hidden"
          ><Icon name="calendar-add" size={16} /> {m.tables_new_booking()}</Button
        >
      {/if}
    </div>

    {#if preset === 'day' && hourly.length > 0 && seats > 0}
      <Section
        title={m.tables_u4_res_by_hour_title()}
        description={m.tables_u4_res_by_hour_lead({ seats: String(seats) })}
        id="guests-by-hour"
      >
        <BarChart
          label={m.tables_u4_res_by_hour_label({ day: formatDayKey(date) })}
          description={m.tables_u4_res_by_hour_lead({ seats: String(seats) })}
          data={hourly}
          series={[
            { key: 'seated', label: m.tables_u4_res_series_seated(), tone: 1 },
            { key: 'booked', label: m.tables_u4_res_series_booked(), tone: 2, pending: true },
          ]}
          stacked
          categories="ordered"
          marks={[
            { id: 'seats', value: seats, label: m.tables_u4_res_seats({ count: String(seats) }) },
          ]}
          scale={{ kind: 'count' }}
          categoryLabel={m.tables_u4_res_hour()}
          height="h-60"
        />
      </Section>
    {/if}

    {#if timelineOn}
      {#if day.isPending || tables.isPending}
        <Skeleton class="h-96 w-full rounded-[20px]" />
      {:else if day.isError}
        <ErrorState
          title={m.tables_res_day_failed()}
          message={m.tables_check_connection()}
          onRetry={() => day.refetch()}
          class="items-start text-left"
        />
      {:else}
        <Timeline
          class="h-[min(36rem,calc(100dvh-24rem))] min-h-80"
          label={m.tables_res_bookings_on({ day: formatDayKey(date) })}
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
            {m.tables_res_nothing_on_hint({ day: formatDayKey(date) })}
          </p>{/if}
      {/if}
    {:else if list.isPending}
      <div aria-busy="true">
        <span class="sr-only">{m.tables_res_loading()}</span>
        <ListSkeleton rows={6} />
      </div>
    {:else if list.isError}
      <ErrorState
        title={m.tables_load_bookings_failed()}
        message={m.tables_check_connection()}
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if rows.length === 0}
      <PageEmpty
        kind="filtered"
        title={preset === 'day'
          ? date === today
            ? m.tables_res_nothing_today()
            : m.tables_res_nothing_for({ day: formatDayKey(date) })
          : m.tables_res_no_match()}
        description={m.tables_res_try_another()}
        onClear={filtered ? () => setParams({ view: null, date: null, status: null }) : undefined}
        action={!filtered && (stats.data?.upcoming ?? 0) > 0
          ? {
              label: m.tables_u4_res_see_upcoming({ count: String(stats.data?.upcoming ?? 0) }),
              onclick: () => setParams({ view: 'upcoming', date: null }),
            }
          : null}
      />
    {:else}
      <div class="flex flex-col gap-6">
        {#each groups as g (g.key)}
          <section aria-label={g.label} class="flex flex-col">
            <h2 class="border-b pb-2 text-[0.8125rem] text-muted-foreground">
              <span class="font-semibold text-foreground tabular-nums">{g.label}</span>
              · {m.tables_res_bookings_n({ count: g.rows.length })} · {m.tables_guests_count({
                count: String(covers(g.rows)),
              })}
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
                        <span class="flex min-w-0 items-center gap-2">
                          <span class="truncate text-[0.9375rem] font-medium text-foreground"
                            >{b.name}</span
                          >
                          {#if b.source === 'online'}
                            <!-- CX12: booked from the guest pages. -->
                            <Badge class="shrink-0" data-testid="res-online"
                              >{m.tables_online_badge()}</Badge
                            >
                          {/if}
                        </span>
                        <span class="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
                          {m.tables_guests_count({ count: String(b.partySize) })} · {b.tableName ??
                            (b.tableId
                              ? m.tables_res_table_removed()
                              : m.tables_no_table())}{#if b.phone || b.phoneMasked}
                            · {b.phone ?? b.phoneMasked}{/if}{#if b.notes}
                            · “{b.notes}”{/if}
                        </span>
                      </span>
                      {#if late !== null}
                        <span
                          class="flex shrink-0 items-center gap-1 text-[0.8125rem] font-medium text-warning-soft-foreground"
                          ><Icon name="late" size={16} />{m.tables_late_min({
                            minutes: String(late),
                          })}</span
                        >
                      {/if}
                      <StatusBadge
                        class="shrink-0"
                        tone={statusTone(RESERVATION_STATUS_META, b.status)}
                        label={reservationStatusLabel(b.status)}
                      />
                    </Button>
                    {#if r.write && !a.graceReadOnly}
                      <div class="flex shrink-0 items-center gap-1">
                        {#if verb}
                          <Button
                            variant={verb === 'seat' ? 'primary' : 'outline'}
                            size="touch"
                            class="min-w-24"
                            disabled={busy === b.id}
                            aria-busy={busy === b.id}
                            onclick={() => doAction(b, verb)}>{verbLabel(verb)}</Button
                          >
                        {/if}
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger>
                            {#snippet child({ props })}
                              <IconButton
                                {...props}
                                label={m.tables_details_more_for({ table: b.name })}
                                icon="more"
                              />
                            {/snippet}
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Content align="end">
                            {#each more as act (act)}
                              <DropdownMenu.Item onSelect={() => doAction(b, act)}
                                >{verbLabel(act)}</DropdownMenu.Item
                              >
                            {/each}
                            {#if b.status === 'pending' || b.status === 'confirmed'}
                              <DropdownMenu.Item onSelect={() => edit(b)}
                                >{m.common_edit()}</DropdownMenu.Item
                              >
                            {/if}
                            {#if r.remove}
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item
                                class="text-destructive"
                                onSelect={() => {
                                  deleteFor = b;
                                  deleteOpen = true;
                                }}>{m.common_delete()}</DropdownMenu.Item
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
                      {#if b.notes}<dt class="text-muted-foreground">{m.tables_res_notes()}</dt>
                        <dd>{b.notes}</dd>{/if}
                      {#if b.specialRequests}<dt class="text-muted-foreground">
                          {m.tables_res_requests()}
                        </dt>
                        <dd>{b.specialRequests}</dd>{/if}
                      {#if b.phone || b.phoneMasked}<dt class="text-muted-foreground">
                          {m.common_phone()}
                        </dt>
                        <dd
                          class="flex flex-wrap items-center gap-x-3 gap-y-1"
                          data-testid="res-phone"
                        >
                          <span class="tabular-nums">{b.phone ?? b.phoneMasked}</span>
                          {#if b.phone}
                            <!-- CX13: the full number (and the call) is MANAGER+ only. -->
                            <Button
                              variant="link"
                              size="sm"
                              class="h-auto min-h-11 px-0"
                              href={telHref(b.phone)}
                              aria-label={m.tables_res_call({ name: b.name })}
                              data-testid="res-call"
                            >
                              <Icon name="phone" size={16} />{m.tables_res_call_short()}
                            </Button>
                          {:else}
                            <span class="text-muted-foreground">{m.tables_res_phone_masked()}</span>
                          {/if}
                        </dd>{/if}
                      {#if b.email || b.emailMasked}<dt class="text-muted-foreground">
                          {m.auth_email()}
                        </dt>
                        <dd>{b.email ?? b.emailMasked}</dd>{/if}
                      <dt class="text-muted-foreground">{m.tables_res_length()}</dt>
                      <dd>{m.tables_minutes({ minutes: String(b.durationMin) })}</dd>
                      {#if b.source}<dt class="text-muted-foreground">{m.tables_res_source()}</dt>
                        <dd class="capitalize">{b.source}</dd>{/if}
                      {#if b.cancellationReason}<dt class="text-muted-foreground">
                          {m.tables_res_status_cancelled()}
                        </dt>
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
          aria-label={m.tables_res_pages()}
        >
          <span class="tabular-nums"
            >{m.tables_res_showing({
              from: String(pageNo * SIZE + 1),
              to: String(Math.min(total, (pageNo + 1) * SIZE)),
              total: String(total),
            })}</span
          >
          <span class="flex gap-2">
            <Button
              variant="outline"
              disabled={pageNo === 0}
              onclick={() => setParams({ page: String(pageNo - 1) })}
              >{m.tables_res_previous()}</Button
            >
            <Button
              variant="outline"
              disabled={(pageNo + 1) * SIZE >= total}
              onclick={() => setParams({ page: String(pageNo + 1) })}>{m.tables_res_next()}</Button
            >
          </span>
        </nav>
      {/if}
    {/if}
  </div>

  {#if r.write}
    <div class="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 lg:hidden">
      <Button size="touch" class="shadow-lg" disabled={a.graceReadOnly} onclick={() => newBooking()}
        ><Icon name="calendar-add" size={20} /> {m.tables_new_booking()}</Button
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
    title={m.tables_seat_name({ name: seatFor.name })}
    subtitle="{m.tables_guests_count({ count: String(seatFor.partySize) })} · {seatFor.time}"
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
      <Dialog.Title>{m.tables_res_cancel_title({ name: cancelFor?.name ?? '' })}</Dialog.Title>
      <Dialog.Description
        >{m.tables_res_cancel_body({
          count: String(cancelFor?.partySize ?? ''),
          day: cancelFor ? formatDayKey(cancelFor.date) : '',
          time: cancelFor?.time ?? '',
        })}</Dialog.Description
      >
    </Dialog.Header>
    <Field.Root>
      <Field.Label
        >{m.common_reason()}
        <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
        ></Field.Label
      >
      <OptionGroup
        mode="single"
        aria-label={m.common_reason()}
        value={reasonChip}
        options={REASONS.map((x) => ({ value: x, label: reasonLabel(x) }))}
        onChange={(v: string) => {
          reasonChip = v;
          if (v !== 'Other') reason = reasonLabel(v);
          else reason = '';
        }}
      />
      <Textarea bind:value={reason} rows={2} maxlength={500} class="mt-2" />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (cancelOpen = false)}>{m.tables_res_keep()}</Button>
      <Button
        variant="destructive"
        onclick={() => {
          const b = cancelFor;
          cancelOpen = false;
          if (b)
            void run(
              b,
              () => cancelReservation(w.client, t.businessId, b.id, reason.trim() || null),
              m.tables_res_cancelled_toast({ name: b.name }),
            );
        }}>{m.tables_res_cancel_confirm()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={noShowOpen}
  title={m.tables_res_no_show_title({ name: noShowFor?.name ?? '' })}
  description={noShowFor?.tableName
    ? m.tables_res_no_show_body({ table: noShowFor.tableName })
    : m.tables_res_no_show_body_any()}
  confirmLabel={m.tables_res_status_no_show()}
  cancelLabel={m.common_back()}
  tone="destructive"
  onConfirm={() => {
    const b = noShowFor;
    noShowOpen = false;
    if (b)
      void run(
        b,
        () => markReservationNoShow(w.client, t.businessId, b.id),
        m.tables_wait_marked_no_show({ name: b.name }),
      );
  }}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.tables_res_delete_title({ name: deleteFor?.name ?? '' })}
  description={m.tables_res_delete_body()}
  confirmLabel={m.common_delete()}
  tone="destructive"
  onConfirm={() => {
    const b = deleteFor;
    deleteOpen = false;
    if (b)
      void run(b, () => deleteReservation(w.client, t.businessId, b.id), m.tables_res_deleted());
  }}
/>

<Dialog.Root bind:open={barOpen}>
  <Dialog.Content class="max-w-md">
    {#if barFor}
      {@const b = barFor}
      <Dialog.Header>
        <Dialog.Title>{b.name} · {b.time}</Dialog.Title>
        <Dialog.Description>
          {m.tables_guests_count({ count: String(b.partySize) })} · {b.tableName ??
            m.tables_no_table()} · {m.tables_minutes({ minutes: String(b.durationMin) })} · {reservationStatusLabel(
            b.status,
          )}
        </Dialog.Description>
      </Dialog.Header>
      {#if b.notes}<p class="text-sm text-muted-foreground">“{b.notes}”</p>{/if}
      {#if b.phone}
        <p class="flex flex-wrap items-center gap-x-3 text-sm">
          <span class="tabular-nums">{b.phone}</span>
          <Button
            variant="link"
            size="sm"
            class="h-auto min-h-11 px-0"
            href={telHref(b.phone)}
            aria-label={m.tables_res_call({ name: b.name })}
          >
            <Icon name="phone" size={16} />{m.tables_res_call_short()}
          </Button>
        </p>
      {:else if b.phoneMasked}
        <p class="text-sm">
          <span class="tabular-nums">{b.phoneMasked}</span> ·
          <span class="text-muted-foreground">{m.tables_res_phone_masked()}</span>
        </p>
      {/if}
      <Dialog.Footer>
        {#if r.write && !a.graceReadOnly}
          {#if b.status === 'pending' || b.status === 'confirmed'}
            <Button
              variant="outline"
              onclick={() => {
                barOpen = false;
                edit(b);
              }}>{m.common_edit()}</Button
            >
          {/if}
          {#each reservationActions(b.status) as act (act)}
            <Button
              variant={act === primaryReservationAction(b.status) ? 'primary' : 'outline'}
              onclick={() => {
                barOpen = false;
                doAction(b, act);
              }}>{verbLabel(act)}</Button
            >
          {/each}
        {:else}
          <Button variant="outline" onclick={() => (barOpen = false)}>{m.common_close()}</Button>
        {/if}
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
