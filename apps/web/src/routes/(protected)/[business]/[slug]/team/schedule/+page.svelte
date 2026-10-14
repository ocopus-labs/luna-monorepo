<script lang="ts">
  import {
    bulkCreateShifts,
    copyWeekPayload,
    formatDayKey,
    leaveCovers,
    scheduledByMember,
    scheduledMinutes,
    shiftConflictsOf,
    shiftDayKey,
    shiftTimesLong,
    startHasPassed,
    updateShift,
    weekKeys,
    weekStartKey,
    zonedDayRange,
    type BulkShiftResult,
    type LeaveRequest,
    type RosterShift,
    type ShiftInput,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { getRoleRank, isOwnerRole } from '@ocopus/domain/browser';
  import {
    Avatar,
    Button,
    ConfirmDialog,
    DateStepper,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    SegmentedControl,
    Skeleton,
    toast,
    cn,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { MediaQuery } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import ApplyTemplateDialog from '$lib/team/ApplyTemplateDialog.svelte';
  import BulkResultSheet from '$lib/team/BulkResultSheet.svelte';
  import { teamErrorMessage } from '$lib/team/errors';
  import { clockTime, displayName, roleLabel } from '$lib/team/format';
  import RosterGrid, { type ChipAttendance, type RosterRow } from '$lib/team/RosterGrid.svelte';
  import {
    hoursLabel,
    leaveQuery,
    leaveSpanLabel,
    refreshSchedule,
    rosterQuery,
    templatesQuery,
    wallNow,
    weekRange,
    weekRangeLabel,
  } from '$lib/team/schedule';
  import ShiftChip from '$lib/team/ShiftChip.svelte';
  import ShiftSheet, { type ShiftDraft } from '$lib/team/ShiftSheet.svelte';
  import TemplatesDialog from '$lib/team/TemplatesDialog.svelte';
  import { clockHistoryQuery, getTeamWorkspace, teamListQuery } from '$lib/team/workspace';

  /**
   * The rota (team-brief §7, PRD 11 TEAM-FR-31..44): a week of people in the
   * business timezone (`?week=` Monday), shifts as chips, leave as hatched
   * bands, today's attendance on today's column; a day view on phones (D9).
   * Managers add, edit, drag to move and cancel shifts, keep templates, copy
   * last week and apply a template in one request each. Everyone with a
   * membership also gets "My shifts", their next four weeks as a list.
   */
  const w = getTeamWorkspace();
  const access = $derived(w.page.access.schedule);
  const manage = $derived(access.manage && !access.graceReadOnly);
  const tz = $derived(w.page.timezone);
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const phone = new MediaQuery('max-width: 767px', false);

  const KEY = /^\d{4}-\d{2}-\d{2}$/;
  const params = $derived(page.url.searchParams);
  const today = $derived(w.today());
  const anchor = $derived.by(() => {
    const day = params.get('day');
    const week = params.get('week');
    return KEY.test(day ?? '') ? (day as string) : KEY.test(week ?? '') ? (week as string) : today;
  });
  const monday = $derived(weekStartKey(anchor));
  const days = $derived(weekKeys(monday));
  /** The phone day view's day: `?day=`, else today when this week has it, else the Monday. */
  const day = $derived(KEY.test(params.get('day') ?? '') ? anchor : days.includes(today) ? today : monday);
  const view = $derived(params.get('view') === 'mine' ? 'mine' : 'week');

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }
  const goWeek = (m: string) => setParams({ week: m === weekStartKey(today) ? null : m, day: null });

  // ── Data ──
  const allowed = $derived(access.rota);
  const team = createQuery(() => ({ ...teamListQuery(w), enabled: allowed, notifyOnChangeProps: 'all' as const }));
  const range = $derived(weekRange(monday));
  const roster = createQuery(() => rosterQuery(w, range, allowed && view === 'week'));
  const templates = createQuery(() => templatesQuery(w, allowed));
  const leave = createQuery(() => leaveQuery(w, { startDate: range.startDate, endDate: range.endDate }, allowed && access.leave && view === 'week'));
  const todayRange = $derived(zonedDayRange(today, today, tz));
  const showAttendance = $derived(w.page.access.attendance && days.includes(today) && view === 'week');
  const clock = createQuery(() => ({
    ...clockHistoryQuery(w, { ...todayRange, limit: 200 }, allowed && showAttendance),
    notifyOnChangeProps: 'all' as const,
  }));

  const members = $derived(
    (team.data?.members ?? [])
      .filter((m) => m.status === 'active')
      .sort((a, b) => getRoleRank(b.role) - getRoleRank(a.role) || displayName(a.user.name, a.user.email).localeCompare(displayName(b.user.name, b.user.email))),
  );
  const me = $derived(members.find((m) => m.userId === w.page.userId) ?? null);
  const nameOf = (id: string) => {
    const m = (team.data?.members ?? []).find((x) => x.id === id);
    return m ? displayName(m.user.name, m.user.email) : 'Former member';
  };

  const firstIn = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- built and read inside one derivation
    const out = new Map<string, string>();
    for (const s of clock.data?.shifts ?? []) {
      const prev = out.get(s.userId);
      if (!prev || Date.parse(s.clockInAt) < Date.parse(prev)) out.set(s.userId, s.clockInAt);
    }
    return out;
  });

  const visibleLeave = $derived((leave.data ?? []).filter((l) => l.status === 'pending' || l.status === 'approved'));

  const rows = $derived.by<RosterRow[]>(() => {
    const byMember = new Map((roster.data ?? []).map((e) => [e.businessUserId, e]));
    const minutes = scheduledByMember(roster.data ?? []);
    return members.map((m) => {
      const entry = byMember.get(m.id);
      const shifts: Record<string, RosterShift[]> = {};
      for (const s of entry?.shifts ?? []) (shifts[s.date] ??= []).push(s);
      const bands: RosterRow['leave'] = {};
      const mine = visibleLeave.filter((l) => l.businessUserId === m.id);
      for (const [i, d] of days.entries()) {
        const l = mine.find((x) => leaveCovers(x, d));
        if (l) {
          (bands as Record<string, { leave: LeaveRequest; first: boolean; last: boolean }>)[d] = {
            leave: l,
            first: l.startDate === d || i === 0,
            last: l.endDate === d || i === 6,
          };
        }
      }
      const inAt = firstIn.get(m.userId);
      return {
        id: m.id,
        name: displayName(m.user.name, m.user.email),
        image: m.user.image ?? null,
        roleLabel: roleLabel(m.role),
        minutes: minutes.get(m.id) ?? 0,
        mine: m.userId === w.page.userId,
        shifts,
        leave: bands,
        inAt: inAt ? clockTime(inAt, tz) : null,
      };
    });
  });

  const nowWall = $derived(wallNow(tz, now.current));
  function attendanceOf(row: RosterRow, shift: RosterShift): ChipAttendance {
    if (!showAttendance || shift.date !== today || clock.isPending || clock.isError) return null;
    if (row.inAt) return { kind: 'in', at: row.inAt };
    return startHasPassed(shift.startTime, nowWall) ? { kind: 'not-in' } : null;
  }

  // Totals over the rows on screen (active members), not the raw roster.
  const totalShifts = $derived(rows.reduce((n, r) => n + Object.values(r.shifts).reduce((m, l) => m + l.length, 0), 0));
  const totalMinutes = $derived(rows.reduce((n, r) => n + r.minutes, 0));
  const onLeave = $derived(new Set(visibleLeave.map((l) => l.businessUserId)).size);

  // ── Shift sheet ──
  let sheetOpen = $state(false);
  let draft = $state<ShiftDraft | null>(null);
  const memberOptions = $derived(members.map((m) => ({ value: m.id, label: displayName(m.user.name, m.user.email), hint: roleLabel(m.role) })));

  function openAdd(memberId?: string, date?: string) {
    if (!manage) return;
    draft = { kind: 'new', memberId, date: date ?? (days.includes(today) ? today : monday) };
    sheetOpen = true;
  }
  function openShift(shift: RosterShift, memberName: string) {
    draft = { kind: 'edit', shift, memberName };
    sheetOpen = true;
  }

  async function move(shift: RosterShift, memberId: string, date: string) {
    if (!manage) return;
    const before = { businessUserId: shift.businessUserId, date: shift.date };
    try {
      await updateShift(w.client, w.page.businessId, shift.id, { businessUserId: memberId, date });
      await refreshSchedule(queryClient, w.page.businessId);
      toast.success(`Moved to ${formatDayKey(date)}${memberId !== shift.businessUserId ? ` · ${nameOf(memberId)}` : ''}`, {
        description: shiftTimesLong(shift.startTime, shift.endTime),
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              await updateShift(w.client, w.page.businessId, shift.id, before);
            } catch (failure) {
              toast.error('Couldn’t undo the move', { description: teamErrorMessage(failure) });
            }
            await refreshSchedule(queryClient, w.page.businessId);
          },
        },
      });
    } catch (failure) {
      if (shiftConflictsOf(failure).length > 0) {
        // Show the clash where it was made: the shift, at its new place, in the sheet.
        draft = { kind: 'edit', shift: { ...shift, businessUserId: memberId, date }, memberName: nameOf(memberId) };
        sheetOpen = true;
      } else {
        toast.error('Couldn’t move the shift', { description: teamErrorMessage(failure) });
        await refreshSchedule(queryClient, w.page.businessId);
      }
    }
  }

  // ── Templates, bulk ──
  let templatesOpen = $state(false);
  let applyOpen = $state(false);
  let resultOpen = $state(false);
  let result = $state<BulkShiftResult | null>(null);
  let resultTitle = $state('');
  let sent = $state<readonly ShiftInput[]>([]);
  let skipped = $state(0);

  function showResult(title: string, r: BulkShiftResult, rows: readonly ShiftInput[], skip = 0) {
    resultTitle = title;
    result = r;
    sent = rows;
    skipped = skip;
    resultOpen = true;
  }

  let copyOpen = $state(false);
  let copyBusy = $state(false);
  let copyPlan = $state<{ shifts: ShiftInput[]; skipped: number } | null>(null);
  let copyError = $state<string | null>(null);
  const prevMonday = $derived(shiftDayKey(monday, -7));

  async function prepareCopy() {
    copyError = null;
    copyPlan = null;
    copyOpen = true;
    try {
      const source = await queryClient.fetchQuery(rosterQuery(w, weekRange(prevMonday)));
      copyPlan = copyWeekPayload(source, prevMonday, monday, new Set(members.map((m) => m.id)));
    } catch (failure) {
      copyError = teamErrorMessage(failure);
    }
  }

  async function runCopy() {
    if (!copyPlan || copyPlan.shifts.length === 0 || copyBusy) return;
    copyBusy = true;
    try {
      const r = await bulkCreateShifts(w.client, w.page.businessId, copyPlan.shifts);
      copyOpen = false;
      showResult(`Copied from ${weekRangeLabel(prevMonday)}`, r, copyPlan.shifts, copyPlan.skipped);
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      copyError = teamErrorMessage(failure);
    } finally {
      copyBusy = false;
    }
  }

  // ── My shifts (next four weeks) ──
  const mineRange = $derived({ startDate: today, endDate: shiftDayKey(today, 27) });
  const mineRoster = createQuery(() => rosterQuery(w, mineRange, allowed && view === 'mine'));
  const mineLeave = createQuery(() =>
    leaveQuery(w, { startDate: mineRange.startDate, endDate: mineRange.endDate }, allowed && access.leave && view === 'mine'),
  );
  const myShifts = $derived(
    ((mineRoster.data ?? []).find((e) => e.businessUserId === me?.id)?.shifts ?? []).slice().sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)),
  );
  const myLeave = $derived((mineLeave.data ?? []).filter((l) => l.businessUserId === me?.id && (l.status === 'pending' || l.status === 'approved')));
  const myWeeks = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- built and read inside one derivation
    const groups = new Map<string, RosterShift[]>();
    for (const s of myShifts) {
      const k = weekStartKey(s.date);
      groups.set(k, [...(groups.get(k) ?? []), s]);
    }
    return [...groups.entries()];
  });

  // ── Keyboard: [ ] previous / next week, T this week, N add (§10) ──
  function onKeydown(event: KeyboardEvent) {
    if (!allowed || event.metaKey || event.ctrlKey || event.altKey || view !== 'week') return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
    if (event.key === '[') {
      event.preventDefault();
      goWeek(shiftDayKey(monday, -7));
    } else if (event.key === ']') {
      event.preventDefault();
      goWeek(shiftDayKey(monday, 7));
    } else if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      goWeek(weekStartKey(today));
    } else if ((event.key === 'n' || event.key === 'N') && manage) {
      event.preventDefault();
      openAdd();
    }
  }

  const ownerLink = $derived(isOwnerRole(w.page.access.role) ? `${w.page.tenant}/settings/features` : null);
  // Read both, never short-circuited: see NOTIFY_ALL in $lib/team/schedule.
  const loading = $derived([team.isPending, roster.isPending].some(Boolean));
  const dayRows = $derived(rows.filter((r) => (r.shifts[day]?.length ?? 0) > 0 || r.leave[day]));
  const offToday = $derived(rows.filter((r) => !(r.shifts[day]?.length ?? 0) && !r.leave[day]));
</script>

<svelte:window onkeydown={onKeydown} />

{#if !allowed}
  {#if access.rotaReason === 'feature_disabled' || access.rotaReason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="rota"
      title="The rota is turned off"
      body={ownerLink ? 'Turn on Scheduling in Settings to plan shifts and take leave requests. The time clock works either way.' : 'An owner can turn on Scheduling in Settings. The time clock works either way.'}
      href={ownerLink}
      action="Open Settings"
    />
  {:else if access.rotaReason === 'plan'}
    <StateNotice icon="lock" title="Not on your plan" body="Your plan doesn’t include shift scheduling." href="/dashboard/billing" action="See plans" />
  {:else}
    <StateNotice icon="forbidden" title="The rota isn’t part of your role" body="Accountants see the books, not the shift plan. Ask an owner if you need it." />
  {/if}
{:else}
  <div class="flex flex-col gap-3">
    <!-- Toolbar -->
    <div class="@container">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      {#if view === 'week'}
        {#if phone.current}
          <DateStepper value={day} {today} format={(k) => formatDayKey(k)} onchange={(k) => setParams({ day: k === today ? null : k, week: null })} />
        {:else}
          <div class="flex items-center gap-1" role="group" aria-label="Week">
            <IconButton label="Previous week" title="Previous week ([)" aria-keyshortcuts="[" icon="chevron-left" variant="ghost" onclick={() => goWeek(shiftDayKey(monday, -7))} />
            <span class="min-w-[9.5rem] text-center text-[0.9375rem] font-semibold text-foreground tabular-nums" aria-live="polite">{weekRangeLabel(monday)}</span>
            <IconButton label="Next week" title="Next week (])" aria-keyshortcuts="]" icon="chevron-right" variant="ghost" onclick={() => goWeek(shiftDayKey(monday, 7))} />
            {#if weekStartKey(today) !== monday}
              <Button variant="outline" size="sm" class="ml-1" onclick={() => goWeek(weekStartKey(today))} title="This week (T)" aria-keyshortcuts="T">This week</Button>
            {/if}
          </div>
        {/if}
      {:else}
        <h2 class="text-[0.9375rem] font-semibold text-foreground">Your next four weeks</h2>
      {/if}

      {#if me}
        <SegmentedControl
          value={view}
          options={[
            { value: 'week', label: phone.current ? 'Day' : 'Week' },
            { value: 'mine', label: 'My shifts' },
          ]}
          onValueChange={(v) => setParams({ view: v === 'mine' ? 'mine' : null })}
          aria-label="View"
        />
      {/if}

      {#if access.manage && view === 'week'}
        <div class="ml-auto flex items-center gap-2">
          {#if access.templates}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button {...props} variant="outline" class="max-sm:w-11 max-sm:px-0">
                    <Icon name="template" size={16} /><span class="max-sm:sr-only">Templates</span>
                    <Icon name="chevron-down" size={16} class="-mr-1 text-muted-foreground max-sm:hidden" />
                  </Button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" class="w-60">
                <DropdownMenu.Item disabled={!manage || (templates.data ?? []).length === 0 || members.length === 0} onSelect={() => (applyOpen = true)}>
                  <Icon name="calendar-add" size={16} />Apply a template…
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => (templatesOpen = true)}><Icon name="edit" size={16} />Edit templates</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
          <Button variant="outline" disabled={!manage} class="@max-[58rem]:hidden" onclick={prepareCopy}><Icon name="copy-week" size={16} />Copy previous week</Button>
          <IconButton label="Copy previous week" icon="copy-week" variant="outline" disabled={!manage} class="@min-[58rem]:hidden" onclick={prepareCopy} />
          <Button disabled={!manage || members.length === 0} onclick={() => openAdd()} aria-keyshortcuts="N" title="Add shift (N)" class="max-sm:hidden">
            <Icon name="plus" size={16} />Add shift
          </Button>
          <IconButton label="Add shift" icon="plus" variant="primary" disabled={!manage || members.length === 0} class="sm:hidden" onclick={() => openAdd()} />
        </div>
      {/if}
    </div>
    </div>

    {#if access.graceReadOnly}
      <p class="text-[0.8125rem] text-muted-foreground">The rota is read-only while the plan is in its grace period.</p>
    {/if}

    {#if view === 'week'}
      {#if !loading && !roster.isError && !team.isError}
        <p class="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground tabular-nums">
          <span><span class="font-medium text-foreground">{totalShifts}</span> {totalShifts === 1 ? 'shift' : 'shifts'}</span>
          <span aria-hidden="true">·</span>
          <span><span class="font-medium text-foreground">{hoursLabel(totalMinutes)}</span> scheduled</span>
          {#if onLeave > 0}
            <span aria-hidden="true">·</span><span><span class="font-medium text-foreground">{onLeave}</span> on leave</span>
          {/if}
          {#if manage && !phone.current}
            <span class="ml-auto hidden text-[0.75rem] lg:inline">Drag a shift to move it · arrows move · Enter opens</span>
          {/if}
        </p>
      {/if}

      {#if team.isError && !team.data}
        <ErrorState title="Couldn’t load members" message={teamErrorMessage(team.error)} onRetry={() => team.refetch()} class="items-start text-left" />
      {:else if roster.isError && !roster.data}
        <ErrorState title="Couldn’t load the rota" message={teamErrorMessage(roster.error)} onRetry={() => roster.refetch()} class="items-start text-left" />
      {:else if loading}
        {#if phone.current}
          <div class="divide-y border-y" aria-busy="true">
            <span class="sr-only">Loading the rota…</span>
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex gap-3 py-3">
                <Skeleton class="size-8 rounded-full" />
                <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-28" /><Skeleton class="h-12 w-full rounded-xl" /></div>
              </div>
            {/each}
          </div>
        {:else}
          <div class="overflow-hidden border-y" aria-busy="true">
            <span class="sr-only">Loading the rota…</span>
            {#each [-1, 0, 1, 2, 3, 4, 5, 6, 7] as r (r)}
              <div class="grid grid-cols-[8.75rem_repeat(7,minmax(0,1fr))] border-b last:border-b-0 xl:grid-cols-[11rem_repeat(7,minmax(0,1fr))] min-[90rem]:grid-cols-[13rem_repeat(7,minmax(0,1fr))]">
                {#if r < 0}
                  <div class="py-3"><Skeleton class="h-4 w-16" /></div>
                  {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}<div class="border-l px-3 py-3"><Skeleton class="h-4 w-12" /></div>{/each}
                {:else}
                  <div class="flex min-h-[4.25rem] items-center gap-3 py-2"><Skeleton class="size-8 rounded-full max-[89.99rem]:hidden" /><div class="flex flex-col gap-1.5"><Skeleton class="h-4 w-24" /><Skeleton class="h-3 w-14" /></div></div>
                  {#each [0, 1, 2, 3, 4, 5, 6] as d (d)}
                    <div class="border-l p-1.5">{#if (r + d) % 3 !== 2}<Skeleton class="h-12 w-full rounded-xl" />{/if}</div>
                  {/each}
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      {:else}
        {#if totalShifts === 0 && !phone.current}
          <div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-y py-3">
            <Icon name="rota" variant="duotone" size={20} class="text-muted-foreground" />
            <p class="text-[0.875rem] text-foreground">
              No shifts this week.
              <span class="text-muted-foreground">{manage ? 'Copy last week, apply a template or add shifts in the grid.' : 'Your manager hasn’t planned this week yet.'}</span>
            </p>
            {#if manage}
              <div class="ml-auto flex gap-2">
                <Button variant="outline" size="sm" onclick={prepareCopy}>Copy previous week</Button>
                <Button size="sm" onclick={() => openAdd()}>Add shift</Button>
              </div>
            {/if}
          </div>
        {/if}

        {#if phone.current}
          <!-- Day view (D9) -->
          {#if dayRows.length === 0}
            <EmptyState icon="rota" title="Nobody’s on for {formatDayKey(day)}" description={manage ? 'Add a shift with + above.' : 'Nothing on the rota for this day.'} align="start" />
          {:else}
            <ul class="divide-y border-y" aria-label="Shifts on {formatDayKey(day)}">
              {#each dayRows as row (row.id)}
                {@const band = row.leave[day]}
                <li class="flex gap-3 py-3">
                  <Avatar name={row.name} src={cloudImage(row.image, 'avatar')} size="sm" />
                  <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p class="flex items-baseline justify-between gap-2">
                      <span class="truncate text-[0.9375rem] font-medium text-foreground">{row.name}{#if row.mine}<span class="ml-1.5 text-[0.75rem] font-normal text-muted-foreground">You</span>{/if}</span>
                      <span class="shrink-0 text-[0.75rem] text-muted-foreground">{row.roleLabel}</span>
                    </p>
                    {#if band}
                      <p class={cn('hatch flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[0.8125rem]', band.leave.status === 'pending' ? 'bg-warning-soft/70 text-warning/45' : 'bg-muted text-muted-foreground/25')}>
                        <span class="inline-flex items-center gap-1.5 rounded-md bg-card/90 px-1.5 py-0.5 font-medium text-foreground shadow-xs">
                          <Icon name="leave" size={16} class="text-muted-foreground" />{band.leave.type} leave{#if band.leave.status === 'pending'}<span class="text-warning-soft-foreground">· Pending</span>{/if}
                        </span>
                      </p>
                    {/if}
                    {#each row.shifts[day] ?? [] as s (s.id)}
                      <ShiftChip shift={s} who={row.name} wide attendance={day === today ? attendanceOf(row, s) : null} onclick={() => openShift(s, row.name)} />
                    {/each}
                  </div>
                </li>
              {/each}
            </ul>
          {/if}
          {#if offToday.length > 0}
            <p class="text-[0.8125rem] text-muted-foreground">
              Off: {offToday.map((r) => r.name.split(' ')[0]).join(', ')}
            </p>
          {/if}
        {:else}
          <RosterGrid
            {days}
            {today}
            {rows}
            manage={manage}
            attendance={attendanceOf}
            onadd={(id, d) => openAdd(id, d)}
            onopen={(s, row) => openShift(s, row.name)}
            onmove={move}
          />
        {/if}
        {#if leave.isError}
          <p class="text-[0.8125rem] text-muted-foreground">Leave couldn’t be loaded, so it isn’t shown. <Button variant="link" class="h-auto p-0" onclick={() => leave.refetch()}>Retry</Button></p>
        {/if}
      {/if}
    {:else}
      <!-- My shifts -->
      {#if mineRoster.isPending}
        <div class="divide-y border-y" aria-busy="true">
          <span class="sr-only">Loading your shifts…</span>
          {#each [0, 1, 2, 3, 4] as i (i)}<div class="flex items-center gap-4 py-3"><Skeleton class="h-4 w-24" /><Skeleton class="h-12 w-56 rounded-xl" /></div>{/each}
        </div>
      {:else if mineRoster.isError}
        <ErrorState title="Couldn’t load your shifts" message={teamErrorMessage(mineRoster.error)} onRetry={() => mineRoster.refetch()} class="items-start text-left" />
      {:else if myShifts.length === 0 && myLeave.length === 0}
        <EmptyState icon="rota" title="No shifts in the next four weeks" description="When your manager puts you on the rota, your shifts show here." align="start" />
      {:else}
        {#if myLeave.length > 0}
          <ul class="flex flex-col gap-1" aria-label="Your leave">
            {#each myLeave as l (l.id)}
              <li class="flex items-center gap-2 text-[0.8125rem] text-foreground">
                <Icon name="leave" size={16} class="text-muted-foreground" />
                <span class="font-medium">{l.type} leave</span>
                <span class="text-muted-foreground tabular-nums">{leaveSpanLabel(l)}</span>
                {#if l.status === 'pending'}<span class="text-warning-soft-foreground">· Pending</span>{/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#each myWeeks as [wk, list] (wk)}
          <section aria-labelledby="wk-{wk}" class="flex flex-col">
            <h3 id="wk-{wk}" class="flex items-baseline justify-between border-b pt-3 pb-1.5 text-[0.75rem] font-medium text-muted-foreground">
              <span>{wk === weekStartKey(today) ? 'This week' : wk === shiftDayKey(weekStartKey(today), 7) ? 'Next week' : weekRangeLabel(wk)}</span>
              <span class="tabular-nums">{hoursLabel(list.reduce((n, s) => n + scheduledMinutes(s), 0))}</span>
            </h3>
            <ul class="divide-y">
              {#each list as s (s.id)}
                <li class="grid grid-cols-[5.5rem_1fr] items-center gap-3 py-2 sm:grid-cols-[7rem_minmax(0,22rem)_1fr]">
                  <span class={cn('text-[0.875rem] tabular-nums', s.date === today ? 'font-semibold text-primary' : 'text-foreground')}>{s.date === today ? 'Today' : formatDayKey(s.date)}</span>
                  <ShiftChip shift={s} wide onclick={() => openShift(s, me ? displayName(me.user.name, me.user.email) : '')} />
                  {#if s.notes}<span class="col-start-2 truncate text-[0.8125rem] text-muted-foreground sm:col-start-3">{s.notes}</span>{/if}
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      {/if}
    {/if}
  </div>

  <ShiftSheet bind:open={sheetOpen} {w} {draft} members={memberOptions} templates={templates.data ?? []} manage={access.manage} />
  {#if access.templates}
    <TemplatesDialog
      bind:open={templatesOpen}
      {w}
      templates={templates.data ?? []}
      loading={templates.isPending}
      error={templates.isError ? templates.error.message : null}
      onretry={() => templates.refetch()}
    />
  {/if}
  {#if access.manage}
    <ApplyTemplateDialog
      bind:open={applyOpen}
      {w}
      templates={templates.data ?? []}
      members={rows.map((r) => ({ id: r.id, name: r.name, image: r.image, roleLabel: r.roleLabel }))}
      {days}
      onresult={(r, rowsSent) => showResult('Template applied', r, rowsSent)}
    />
    <ConfirmDialog
      bind:open={copyOpen}
      title="Copy the previous week?"
      description={copyError
        ? copyError
        : !copyPlan
          ? `Reading ${weekRangeLabel(prevMonday)}…`
          : copyPlan.shifts.length === 0
            ? `${weekRangeLabel(prevMonday)} has no shifts to copy.`
            : `Copies ${copyPlan.shifts.length} ${copyPlan.shifts.length === 1 ? 'shift' : 'shifts'} from ${weekRangeLabel(prevMonday)} to ${weekRangeLabel(monday)}.${copyPlan.skipped ? ` ${copyPlan.skipped} for people no longer on the team are skipped.` : ' Shifts for suspended members are skipped.'} Clashes with shifts already here are listed, not saved.`}
      confirmLabel={copyPlan?.shifts.length ? `Copy ${copyPlan.shifts.length} ${copyPlan.shifts.length === 1 ? 'shift' : 'shifts'}` : 'Copy'}
      busy={copyBusy}
      confirmDisabled={!copyPlan || copyPlan.shifts.length === 0}
      onConfirm={runCopy}
    />
    <BulkResultSheet bind:open={resultOpen} title={resultTitle} {result} {sent} {nameOf} {skipped} />
  {/if}
{/if}
