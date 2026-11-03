<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    formatDayKey,
    minutesBetween,
    shiftDayKey,
    weekKeys,
    weekStartKey,
    zonedDayRange,
    dateKey,
    formatDateKey,
    type ClockShift,
  } from '@ocopus/client-core';
  import { createQuery, useNow } from '@ocopus/client-core/svelte';
  import {
    Avatar,
    Button,
    DataTable,
    DateStepper,
    ErrorState,
    FilterBar,
    IconButton,
    PageEmpty,
    Section,
    SegmentedControl,
    Select,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { GanttChart, type GanttLane, type GanttTask } from '@ocopus/ui/charts';
  import { cloudImage } from '$lib/media/image';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import CorrectionDialog from '$lib/team/CorrectionDialog.svelte';
  import { clockTime, displayName, formatDuration, nextDayMark } from '$lib/team/format';
  import { clockHistoryQuery, getTeamWorkspace, teamListQuery } from '$lib/team/workspace';
  import type { PageProps } from './$types';

  /**
   * Attendance (team-brief §6.2, TEAM-FR-30/-54; MANAGER+): clock history for
   * a business day or week, in the business timezone. How many are on duty
   * is said once, in the Team header. The day opens with a Gantt of who was
   * on when (open entries hatched, a "now" line today), then the entries
   * table; the week is one table of worked time per member and day. The
   * week sums the server's per-row minutes per member: display arithmetic,
   * never pay. Managers correct an entry with a reason (D7).
   */
  let { data }: PageProps = $props();
  const w = getTeamWorkspace();
  const tz = $derived(w.page.timezone);
  const now = useNow(60_000);

  const params = $derived(page.url.searchParams);
  const today = $derived(w.today());
  const day = $derived(
    /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? (params.get('date') as string) : today,
  );
  const mode = $derived(params.get('view') === 'week' ? 'week' : 'day');
  const memberFilter = $derived(params.get('member') ?? '');
  const monday = $derived(weekStartKey(day));
  const days = $derived(weekKeys(monday));

  const range = $derived(
    mode === 'week'
      ? zonedDayRange(monday, shiftDayKey(monday, 6), tz)
      : zonedDayRange(day, day, tz),
  );
  const allowed = $derived(data.attendanceAllowed);
  const team = createQuery(() => ({ ...teamListQuery(w), enabled: allowed }));
  const history = createQuery(() =>
    clockHistoryQuery(
      w,
      { from: range.from, to: range.to, businessUserId: memberFilter || undefined, limit: 200 },
      allowed,
    ),
  );

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const shifts = $derived(
    [...(history.data?.shifts ?? [])].sort(
      (a, b) => Date.parse(a.clockInAt) - Date.parse(b.clockInAt),
    ),
  );
  const memberOptions = $derived([
    { value: '', label: m.team_att_everyone() },
    ...(team.data?.members ?? [])
      .filter((mb) => mb.status !== 'removed')
      .map((mb) => ({ value: mb.id, label: displayName(mb.user.name, mb.user.email) })),
  ]);
  const nameOf = (s: ClockShift) => displayName(s.user?.name);
  const worked = (s: ClockShift) =>
    s.status === 'active' ? minutesBetween(s.clockInAt, now.current) : (s.durationMins ?? 0);
  const keyOf = (s: ClockShift) => s.businessUserId ?? s.userId;

  // ── Day: who was on when (Gantt) + the entries table ───────────────────
  const lanes = $derived.by<GanttLane[]>(() => {
    const seen = new Map<string, string>();
    for (const s of shifts) if (!seen.has(keyOf(s))) seen.set(keyOf(s), nameOf(s));
    return [...seen].map(([id, label]) => ({ id, label }));
  });
  const tasks = $derived<GanttTask[]>(
    shifts.map((s) => {
      const open = s.status === 'active';
      const end = open ? now.current : s.clockOutAt ? Date.parse(s.clockOutAt) : now.current;
      return {
        id: s.id,
        lane: keyOf(s),
        label: formatDuration(worked(s)),
        start: Date.parse(s.clockInAt),
        end: Math.max(end, Date.parse(s.clockInAt) + 60_000),
        pending: open,
        detail: `${clockTime(s.clockInAt, tz)} – ${
          open
            ? m.team_now()
            : s.clockOutAt
              ? `${clockTime(s.clockOutAt, tz)}${nextDayMark(s.clockInAt, s.clockOutAt, tz)}`
              : ''
        }`,
      };
    }),
  );

  /** Edited or auto-closed: the entry's one exception, in words. */
  function noteOf(s: ClockShift): string | null {
    if (s.edited) {
      const by = s.editedBy?.name ? m.team_att_edited_by({ name: s.editedBy.name }) : m.team_att_edited();
      if (!s.originalClockInAt) return by;
      const was = {
        from: clockTime(s.originalClockInAt, tz),
        to: s.originalClockOutAt ? clockTime(s.originalClockOutAt, tz) : m.team_att_open(),
      };
      return `${by} · ${s.editReason ? m.team_att_was_reason({ ...was, reason: s.editReason }) : m.team_att_was(was)}`;
    }
    if (s.autoClosed) return m.team_auto_closed_check();
    return null;
  }

  let correcting = $state<ClockShift | null>(null);
  let correctOpen = $state(false);

  const entryColumns = $derived<ColumnDef<ClockShift>[]>([
    {
      id: 'member',
      accessorFn: (s) => nameOf(s),
      header: m.team_att_member(),
      meta: { primary: true, label: m.team_att_member() },
      cell: ({ row }) => renderSnippet(personCell, { name: nameOf(row.original), image: row.original.user?.image ?? null }),
    },
    textColumn<ClockShift>({
      id: 'time',
      header: m.team_att_times(),
      value: (s) =>
        `${clockTime(s.clockInAt, tz)} – ${
          s.status === 'active'
            ? m.team_now()
            : s.clockOutAt
              ? `${clockTime(s.clockOutAt, tz)}${nextDayMark(s.clockInAt, s.clockOutAt, tz)}`
              : ''
        }`,
      sub: noteOf,
    }),
    {
      id: 'worked',
      accessorFn: (s) => worked(s),
      header: m.team_att_worked(),
      meta: { numeric: true, label: m.team_att_worked() },
      cell: ({ row }) => renderSnippet(workedCell, row.original),
    },
    actionsColumn<ClockShift>({
      label: (s) => nameOf(s),
      actions: (s) =>
        w.page.access.correct && s.userId !== w.page.userId && !w.page.access.graceReadOnly
          ? [
              {
                label: m.team_att_correct_times(),
                icon: 'edit',
                onSelect: () => {
                  correcting = s;
                  correctOpen = true;
                },
              },
            ]
          : [],
    }),
  ]);
  const entryTable = createDataTable<ClockShift>({
    get data() {
      return shifts;
    },
    get columns() {
      return entryColumns;
    },
    getRowId: (s) => s.id,
  });

  // ── Week: worked time per member and business day ──────────────────────
  interface WeekRow {
    key: string;
    name: string;
    image: string | null;
    perDay: Record<string, number>;
    total: number;
  }
  const week = $derived.by<WeekRow[]>(() => {
    const rows: Record<string, WeekRow> = {};
    for (const s of shifts) {
      const key = keyOf(s);
      const row = (rows[key] ??= {
        key,
        name: nameOf(s),
        image: s.user?.image ?? null,
        perDay: {},
        total: 0,
      });
      const d = dateKey(s.clockInAt, { timeZone: tz });
      const mins = worked(s);
      row.perDay[d] = (row.perDay[d] ?? 0) + mins;
      row.total += mins;
    }
    return Object.values(rows).sort((a, b) => a.name.localeCompare(b.name));
  });
  const shortDay = (d: string) => formatDayKey(d).split(' ').slice(0, 2).join(' ');
  const weekColumns = $derived<ColumnDef<WeekRow>[]>([
    {
      id: 'member',
      accessorFn: (r) => r.name,
      header: m.team_att_member(),
      meta: { primary: true, label: m.team_att_member() },
      cell: ({ row }) => renderSnippet(personCell, { name: row.original.name, image: row.original.image }),
    },
    ...days.map(
      (d): ColumnDef<WeekRow> => ({
        id: `d-${d}`,
        accessorFn: (r) => r.perDay[d] ?? 0,
        header: shortDay(d),
        meta: { numeric: true, label: formatDayKey(d) },
        cell: ({ row }) => (row.original.perDay[d] ? formatDuration(row.original.perDay[d]) : '—'),
      }),
    ),
    {
      id: 'total',
      accessorFn: (r) => r.total,
      header: m.team_att_week(),
      meta: { numeric: true, label: m.team_att_week() },
      cell: ({ row }) => renderSnippet(totalCell, row.original.total),
    },
  ]);
  const weekTable = createDataTable<WeekRow>({
    get data() {
      return week;
    },
    get columns() {
      return weekColumns;
    },
    getRowId: (r) => r.key,
  });

  const weekLabel = $derived.by(() => {
    const a = formatDateKey(monday);
    const b = formatDateKey(shiftDayKey(monday, 6));
    const sameMonth = a.split(' ')[1] === b.split(' ')[1];
    return sameMonth ? `${a.split(' ')[0]} – ${b}` : `${a.replace(/ \d{4}$/, '')} – ${b}`;
  });
  const filtered = $derived(!!memberFilter);
</script>

{#snippet personCell(p: { name: string; image: string | null })}
  <span class="flex min-w-0 items-center gap-3">
    <Avatar name={p.name} src={cloudImage(p.image, 'avatar')} size="sm" />
    <span class="truncate text-sm font-medium text-foreground">{p.name}</span>
  </span>
{/snippet}

{#snippet workedCell(s: ClockShift)}
  {#if s.status === 'active'}
    <span class="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap text-primary tabular-nums"
      ><span class="size-2 rounded-full bg-primary-ink" aria-hidden="true"></span>{m.team_att_on_duty_for({
        duration: formatDuration(worked(s)),
      })}</span
    >
  {:else}
    <span class="text-sm font-medium whitespace-nowrap text-foreground tabular-nums"
      >{formatDuration(s.durationMins)}</span
    >
  {/if}
{/snippet}

{#snippet totalCell(total: number)}
  <span class="text-sm font-semibold whitespace-nowrap text-foreground tabular-nums">{formatDuration(total)}</span>
{/snippet}

{#if !allowed}
  <PageEmpty
    kind="restricted"
    title={m.team_att_forbidden_title()}
    description={m.team_att_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-8">
    <FilterBar>
      {#snippet filters()}
        {#if mode === 'day'}
          <DateStepper
            value={day}
            {today}
            format={(k) => formatDayKey(k)}
            onchange={(k) => setParams({ date: k === today ? null : k })}
          />
        {:else}
          <div class="flex items-center gap-1">
            <IconButton
              label={m.team_prev_week()}
              icon="chevron-left"
              variant="ghost"
              onclick={() => setParams({ date: shiftDayKey(monday, -7) })}
            />
            <span class="min-w-40 text-center text-[0.9375rem] font-medium text-foreground tabular-nums"
              >{weekLabel}</span
            >
            <IconButton
              label={m.team_next_week()}
              icon="chevron-right"
              variant="ghost"
              onclick={() => setParams({ date: shiftDayKey(monday, 7) })}
            />
            {#if weekStartKey(today) !== monday}
              <Button variant="outline" size="sm" class="ml-1" onclick={() => setParams({ date: null })}
                >{m.team_this_week()}</Button
              >
            {/if}
          </div>
        {/if}
        <SegmentedControl
          value={mode}
          options={[
            { value: 'day', label: m.team_shift_day() },
            { value: 'week', label: m.team_att_week() },
          ]}
          onValueChange={(v) => setParams({ view: v === 'week' ? 'week' : null })}
          aria-label={m.team_att_view()}
        />
        <Select
          value={memberFilter}
          options={memberOptions}
          onValueChange={(v) => setParams({ member: v || null })}
          aria-label={m.team_att_member()}
          class="w-full sm:w-52"
        />
      {/snippet}
    </FilterBar>

    {#if history.isPending}
      <TableSkeleton
        label={m.team_att_loading()}
        columns={mode === 'week'
          ? [{ label: m.team_att_member() }, ...days.map((d) => ({ label: shortDay(d), numeric: true })), { label: m.team_att_week(), numeric: true }]
          : [{ label: m.team_att_member() }, { label: m.team_att_times() }, { label: m.team_att_worked(), numeric: true }, {}]}
        rows={5}
      />
    {:else if history.isError && !history.data}
      <ErrorState
        title={m.team_att_error()}
        message={history.error.message}
        onRetry={() => history.refetch()}
        class="items-start text-left"
      />
    {:else if shifts.length === 0}
      {#if filtered}
        <PageEmpty
          kind="filtered"
          title={mode === 'day'
            ? m.team_att_empty_day({ day: formatDayKey(day) })
            : m.team_att_empty_week()}
          onClear={() => setParams({ member: null })}
        />
      {:else if mode === 'day' && day !== today}
        <PageEmpty
          kind="filtered"
          title={m.team_att_empty_day({ day: formatDayKey(day) })}
          description={m.team_att_empty_body()}
          actions={backToday}
        />
      {:else}
        <PageEmpty
          kind="first-run"
          icon="attendance"
          title={mode === 'day'
            ? m.team_att_empty_day({ day: formatDayKey(day) })
            : m.team_att_empty_week()}
          description={m.team_att_empty_body()}
        />
      {/if}
    {:else if mode === 'day'}
      <Section title={m.team_att_who_when()} description={m.team_att_who_when_lead()}>
        <GanttChart
          label={m.team_att_who_when()}
          {lanes}
          {tasks}
          timeZone={tz}
          now={day === today ? now.current : undefined}
          pendingLabel={m.team_att_still_on()}
          laneLabel={m.team_att_member()}
        />
      </Section>
      <Section title={m.team_att_entries_for({ day: formatDayKey(day) })} count={shifts.length}>
        <DataTable model={entryTable} label={m.team_att_entries_for({ day: formatDayKey(day) })} stickyFirstColumn />
      </Section>
    {:else}
      <DataTable model={weekTable} label={m.team_att_week_table({ week: weekLabel })} stickyFirstColumn />
    {/if}
  </div>
  <CorrectionDialog bind:open={correctOpen} {w} shift={correcting} />
{/if}

{#snippet backToday()}
  <Button variant="outline" size="sm" onclick={() => setParams({ date: null })}>{m.team_att_back_today()}</Button>
{/snippet}
