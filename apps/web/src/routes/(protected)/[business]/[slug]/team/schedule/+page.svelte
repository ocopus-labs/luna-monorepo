<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    ErrorState,
    PageEmpty,
    Section,
    Icon,
    IconButton,
    SegmentedControl,
    Skeleton,
    toast,
    cn,
  } from '@ocopus/ui';
  import { GanttChart, type GanttLane, type GanttTask } from '@ocopus/ui/charts';
  import { cloudImage } from '$lib/media/image';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { MediaQuery } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ApplyTemplateDialog from '$lib/team/ApplyTemplateDialog.svelte';
  import BulkResultSheet from '$lib/team/BulkResultSheet.svelte';
  import { teamErrorMessage } from '$lib/team/errors';
  import { clockTime, displayName, roleLabel } from '$lib/team/format';
  import RosterGrid, { type ChipAttendance, type RosterRow } from '$lib/team/RosterGrid.svelte';
  import {
    hoursLabel,
    leaveQuery,
    leaveSpanLabel,
    leaveTypeLabel,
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
  const goWeek = (mb: string) => setParams({ week: mb === weekStartKey(today) ? null : mb, day: null });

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
      .filter((mb) => mb.status === 'active')
      .sort((a, b) => getRoleRank(b.role) - getRoleRank(a.role) || displayName(a.user.name, a.user.email).localeCompare(displayName(b.user.name, b.user.email))),
  );
  const me = $derived(members.find((mb) => mb.userId === w.page.userId) ?? null);
  const nameOf = (id: string) => {
    const mb = (team.data?.members ?? []).find((x) => x.id === id);
    return mb ? displayName(mb.user.name, mb.user.email) : m.team_former_member();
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
    return members.map((mb) => {
      const entry = byMember.get(mb.id);
      const shifts: Record<string, RosterShift[]> = {};
      for (const s of entry?.shifts ?? []) (shifts[s.date] ??= []).push(s);
      const bands: RosterRow['leave'] = {};
      const mine = visibleLeave.filter((l) => l.businessUserId === mb.id);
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
      const inAt = firstIn.get(mb.userId);
      return {
        id: mb.id,
        name: displayName(mb.user.name, mb.user.email),
        image: mb.user.image ?? null,
        roleLabel: roleLabel(mb.role),
        minutes: minutes.get(mb.id) ?? 0,
        mine: mb.userId === w.page.userId,
        shifts,
        leave: bands,
        inAt: inAt ? clockTime(inAt, tz) : null,
      };
    });
  });

  /**
   * The selected day as a Gantt: who is on when, a lane per person with a
   * shift that day (times are the business's own clock: the day's start in
   * its zone plus the shift's wall-clock minutes; overnight runs past
   * midnight). The week grid above stays the editor.
   */
  const toMinutes = (hhmm: string) => {
    const [h, mm] = hhmm.split(':').map(Number);
    return (h ?? 0) * 60 + (mm ?? 0);
  };
  const ganttLanes = $derived<GanttLane[]>(
    rows.filter((r) => (r.shifts[day] ?? []).length > 0).map((r) => ({ id: r.id, label: r.name })),
  );
  const ganttTasks = $derived.by<GanttTask[]>(() => {
    const start = Date.parse(zonedDayRange(day, day, tz).from);
    return rows.flatMap((r) =>
      (r.shifts[day] ?? []).map((sh) => {
        const a = toMinutes(sh.startTime);
        let b = toMinutes(sh.endTime);
        if (b <= a) b += 24 * 60;
        return {
          id: sh.id,
          lane: r.id,
          label: `${sh.startTime}–${sh.endTime}`,
          start: start + a * 60_000,
          end: start + b * 60_000,
          detail: sh.notes ?? undefined,
        } satisfies GanttTask;
      }),
    );
  });


  const nowWall = $derived(wallNow(tz, now.current));
  function attendanceOf(row: RosterRow, shift: RosterShift): ChipAttendance {
    if (!showAttendance || shift.date !== today || clock.isPending || clock.isError) return null;
    if (row.inAt) return { kind: 'in', at: row.inAt };
    return startHasPassed(shift.startTime, nowWall) ? { kind: 'not-in' } : null;
  }

  // Totals over the rows on screen (active members), not the raw roster.
  const totalShifts = $derived(rows.reduce((n, r) => n + Object.values(r.shifts).reduce((mb, l) => mb + l.length, 0), 0));
  const totalMinutes = $derived(rows.reduce((n, r) => n + r.minutes, 0));
  const onLeave = $derived(new Set(visibleLeave.map((l) => l.businessUserId)).size);

  // ── Shift sheet ──
  let sheetOpen = $state(false);
  let draft = $state<ShiftDraft | null>(null);
  const memberOptions = $derived(members.map((mb) => ({ value: mb.id, label: displayName(mb.user.name, mb.user.email), hint: roleLabel(mb.role) })));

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
      toast.success(
        memberId !== shift.businessUserId
          ? m.team_moved_to_person({ day: formatDayKey(date), name: nameOf(memberId) })
          : m.team_moved_to({ day: formatDayKey(date) }),
        {
        description: shiftTimesLong(shift.startTime, shift.endTime),
        action: {
          label: m.common_undo(),
          onClick: async () => {
            try {
              await updateShift(w.client, w.page.businessId, shift.id, before);
            } catch (failure) {
              toast.error(m.team_move_undo_error(), { description: teamErrorMessage(failure) });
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
        toast.error(m.team_move_error(), { description: teamErrorMessage(failure) });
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
      copyPlan = copyWeekPayload(source, prevMonday, monday, new Set(members.map((mb) => mb.id)));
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
      showResult(m.team_copied_from({ week: weekRangeLabel(prevMonday) }), r, copyPlan.shifts, copyPlan.skipped);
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
    <PageEmpty
      kind="locked"
      icon="rota"
      title={m.team_rota_off_title()}
      description={ownerLink ? m.team_rota_off_body_owner() : m.team_rota_off_body()}
      action={ownerLink ? { label: m.section_open_settings(), href: ownerLink } : null}
    />
  {:else if access.rotaReason === 'plan'}
    <PageEmpty
      kind="locked"
      title={m.team_plan_title()}
      description={m.team_plan_scheduling_body()}
      action={{ label: m.section_see_plans(), href: '/dashboard/billing' }}
    />
  {:else}
    <PageEmpty
      kind="restricted"
      title={m.team_rota_forbidden_title()}
      description={m.team_rota_forbidden_body()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-4">
    <!-- Toolbar -->
    <div class="@container">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      {#if view === 'week'}
        {#if phone.current}
          <DateStepper value={day} {today} format={(k) => formatDayKey(k)} onchange={(k) => setParams({ day: k === today ? null : k, week: null })} />
        {:else}
          <div class="flex items-center gap-1" role="group" aria-label={m.team_att_week()}>
            <IconButton label={m.team_prev_week()} title={m.team_prev_week_key()} aria-keyshortcuts="[" icon="chevron-left" variant="ghost" onclick={() => goWeek(shiftDayKey(monday, -7))} />
            <span class="min-w-[9.5rem] text-center text-[0.9375rem] font-semibold text-foreground tabular-nums" aria-live="polite">{weekRangeLabel(monday)}</span>
            <IconButton label={m.team_next_week()} title={m.team_next_week_key()} aria-keyshortcuts="]" icon="chevron-right" variant="ghost" onclick={() => goWeek(shiftDayKey(monday, 7))} />
            {#if weekStartKey(today) !== monday}
              <Button variant="outline" size="sm" class="ml-1" onclick={() => goWeek(weekStartKey(today))} title={m.team_this_week_key()} aria-keyshortcuts="T">{m.team_this_week()}</Button>
            {/if}
          </div>
        {/if}
      {:else}
        <h2 class="text-[0.9375rem] font-semibold text-foreground">{m.team_rota_next_four()}</h2>
      {/if}

      {#if me}
        <SegmentedControl
          value={view}
          options={[
            { value: 'week', label: phone.current ? m.team_shift_day() : m.team_att_week() },
            { value: 'mine', label: m.team_rota_my_shifts() },
          ]}
          onValueChange={(v) => setParams({ view: v === 'mine' ? 'mine' : null })}
          aria-label={m.team_att_view()}
        />
      {/if}

      {#if access.manage && view === 'week'}
        <div class="ml-auto flex items-center gap-2">
          {#if access.templates}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button {...props} variant="outline" class="max-sm:w-11 max-sm:px-0">
                    <Icon name="template" size={16} /><span class="max-sm:sr-only">{m.team_tpl_list()}</span>
                    <Icon name="chevron-down" size={16} class="-mr-1 text-muted-foreground max-sm:hidden" />
                  </Button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" class="w-60">
                <DropdownMenu.Item disabled={!manage || (templates.data ?? []).length === 0 || members.length === 0} onSelect={() => (applyOpen = true)}>
                  <Icon name="calendar-add" size={16} />{m.team_rota_apply_template()}
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => (templatesOpen = true)}><Icon name="edit" size={16} />{m.team_rota_edit_templates()}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
          <Button variant="outline" disabled={!manage} class="@max-[58rem]:hidden" onclick={prepareCopy}><Icon name="copy-week" size={16} />{m.team_rota_copy_prev()}</Button>
          <IconButton label={m.team_rota_copy_prev()} icon="copy-week" variant="outline" disabled={!manage} class="@min-[58rem]:hidden" onclick={prepareCopy} />
          <Button disabled={!manage || members.length === 0} onclick={() => openAdd()} aria-keyshortcuts="N" title={m.team_rota_add_key()} class="max-sm:hidden">
            <Icon name="plus" size={16} />{m.team_shift_add()}
          </Button>
          <IconButton label={m.team_shift_add()} icon="plus" variant="primary" disabled={!manage || members.length === 0} class="sm:hidden" onclick={() => openAdd()} />
        </div>
      {/if}
    </div>
    </div>

    {#if access.graceReadOnly}
      <p class="text-[0.8125rem] text-muted-foreground">{m.team_rota_grace()}</p>
    {/if}

    {#if view === 'week'}
      {#if !loading && !roster.isError && !team.isError && totalShifts > 0}
        <p class="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground tabular-nums">
          <span
            ><RichText text={m.team_rota_sum_shifts({ count: totalShifts, n: slot('n') })}
              >{#snippet part()}<span class="font-medium text-foreground">{totalShifts}</span>{/snippet}</RichText
            ></span
          >
          <span aria-hidden="true">·</span>
          <span
            ><RichText text={m.team_rota_sum_scheduled({ hours: slot('hours') })}
              >{#snippet part()}<span class="font-medium text-foreground">{hoursLabel(totalMinutes)}</span
                >{/snippet}</RichText
            ></span
          >
          {#if onLeave > 0}
            <span aria-hidden="true">·</span><span
              ><RichText text={m.team_rota_sum_on_leave({ n: slot('n') })}
                >{#snippet part()}<span class="font-medium text-foreground">{onLeave}</span>{/snippet}</RichText
              ></span
            >
          {/if}
        </p>
      {/if}

      {#if team.isError && !team.data}
        <ErrorState title={m.team_rota_members_error()} message={teamErrorMessage(team.error)} onRetry={() => team.refetch()} class="items-start text-left" />
      {:else if roster.isError && !roster.data}
        <ErrorState title={m.team_rota_error()} message={teamErrorMessage(roster.error)} onRetry={() => roster.refetch()} class="items-start text-left" />
      {:else if loading}
        {#if phone.current}
          <div class="divide-y border-y" aria-busy="true">
            <span class="sr-only">{m.team_rota_loading()}</span>
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex gap-3 py-3">
                <Skeleton class="size-8 rounded-full" />
                <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-28" /><Skeleton class="h-12 w-full rounded-xl" /></div>
              </div>
            {/each}
          </div>
        {:else}
          <div class="overflow-hidden border-y" aria-busy="true">
            <span class="sr-only">{m.team_rota_loading()}</span>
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
              {m.team_rota_empty_week()}
              <span class="text-muted-foreground"
                >{manage ? m.team_rota_empty_week_manage() : m.team_rota_empty_week_staff()}</span
              >
            </p>
          </div>
        {/if}

        {#if phone.current}
          <!-- Day view (D9) -->
          {#if dayRows.length === 0}
            <PageEmpty
              kind="first-run"
              icon="rota"
              title={m.team_rota_day_empty({ day: formatDayKey(day) })}
              description={manage ? m.team_rota_day_empty_manage() : m.team_rota_day_empty_staff()}
            />
          {:else}
            <ul class="divide-y border-y" aria-label={m.team_rota_day_list({ day: formatDayKey(day) })}>
              {#each dayRows as row (row.id)}
                {@const band = row.leave[day]}
                <li class="flex gap-3 py-3">
                  <Avatar name={row.name} src={cloudImage(row.image, 'avatar')} size="sm" />
                  <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p class="flex items-baseline justify-between gap-2">
                      <span class="truncate text-[0.9375rem] font-medium text-foreground">{row.name}{#if row.mine}<span class="ml-1.5 text-[0.75rem] font-normal text-muted-foreground">{m.team_you()}</span>{/if}</span>
                      <span class="shrink-0 text-[0.75rem] text-muted-foreground">{row.roleLabel}</span>
                    </p>
                    {#if band}
                      <p class={cn('hatch flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[0.8125rem]', band.leave.status === 'pending' ? 'bg-warning-soft/70 text-warning/45' : 'bg-muted text-muted-foreground/25')}>
                        <span class="inline-flex items-center gap-1.5 rounded-md bg-card/90 px-1.5 py-0.5 font-medium text-foreground shadow-xs">
                          <Icon name="leave" size={16} class="text-muted-foreground" />{m.team_leave_type_leave({ type: leaveTypeLabel(band.leave.type) })}{#if band.leave.status === 'pending'}<span class="text-warning-soft-foreground">· {m.team_leave_status_pending()}</span>{/if}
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
              {m.team_rota_off_list({ names: offToday.map((r) => r.name.split(' ')[0]).join(', ') })}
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
          {#if ganttTasks.length > 0}
            <Section
              title={day === today
                ? m.team_rota_gantt_today()
                : m.team_rota_gantt_day({ day: formatDayKey(day) })}
              description={m.team_rota_gantt_lead()}
            >
              <GanttChart
                label={day === today
                  ? m.team_rota_gantt_today()
                  : m.team_rota_gantt_day({ day: formatDayKey(day) })}
                lanes={ganttLanes}
                tasks={ganttTasks}
                timeZone={tz}
                now={day === today ? now.current : undefined}
                laneLabel={m.team_att_member()}
              />
            </Section>
          {/if}
        {/if}
        {#if leave.isError}
          <p class="text-[0.8125rem] text-muted-foreground">
            {m.team_rota_leave_error()}
            <Button variant="link" class="h-auto p-0" onclick={() => leave.refetch()}>{m.common_retry()}</Button>
          </p>
        {/if}
      {/if}
    {:else}
      <!-- My shifts -->
      {#if mineRoster.isPending}
        <div class="divide-y border-y" aria-busy="true">
          <span class="sr-only">{m.team_rota_mine_loading()}</span>
          {#each [0, 1, 2, 3, 4] as i (i)}<div class="flex items-center gap-4 py-3"><Skeleton class="h-4 w-24" /><Skeleton class="h-12 w-56 rounded-xl" /></div>{/each}
        </div>
      {:else if mineRoster.isError}
        <ErrorState title={m.team_rota_mine_error()} message={teamErrorMessage(mineRoster.error)} onRetry={() => mineRoster.refetch()} class="items-start text-left" />
      {:else if myShifts.length === 0 && myLeave.length === 0}
        <PageEmpty
          kind="first-run"
          icon="rota"
          title={m.team_rota_mine_empty()}
          description={m.team_rota_mine_empty_body()}
        />
      {:else}
        {#if myLeave.length > 0}
          <ul class="flex flex-col gap-1" aria-label={m.team_rota_your_leave()}>
            {#each myLeave as l (l.id)}
              <li class="flex items-center gap-2 text-[0.8125rem] text-foreground">
                <Icon name="leave" size={16} class="text-muted-foreground" />
                <span class="font-medium">{m.team_leave_type_leave({ type: leaveTypeLabel(l.type) })}</span>
                <span class="text-muted-foreground tabular-nums">{leaveSpanLabel(l)}</span>
                {#if l.status === 'pending'}<span class="text-warning-soft-foreground">· {m.team_leave_status_pending()}</span>{/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#each myWeeks as [wk, list] (wk)}
          <section aria-labelledby="wk-{wk}" class="flex flex-col">
            <h3 id="wk-{wk}" class="flex items-baseline justify-between border-b pt-3 pb-1.5 text-[0.75rem] font-medium text-muted-foreground">
              <span
                >{wk === weekStartKey(today)
                  ? m.team_this_week()
                  : wk === shiftDayKey(weekStartKey(today), 7)
                    ? m.team_next_week()
                    : weekRangeLabel(wk)}</span
              >
              <span class="tabular-nums">{hoursLabel(list.reduce((n, s) => n + scheduledMinutes(s), 0))}</span>
            </h3>
            <ul class="divide-y">
              {#each list as s (s.id)}
                <li class="grid grid-cols-[5.5rem_1fr] items-center gap-3 py-2 sm:grid-cols-[7rem_minmax(0,22rem)_1fr]">
                  <span class={cn('text-[0.875rem] tabular-nums', s.date === today ? 'font-semibold text-primary' : 'text-foreground')}>{s.date === today ? m.common_today() : formatDayKey(s.date)}</span>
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
      onresult={(r, rowsSent) => showResult(m.team_rota_template_applied(), r, rowsSent)}
    />
    <ConfirmDialog
      bind:open={copyOpen}
      title={m.team_rota_copy_title()}
      description={copyError
        ? copyError
        : !copyPlan
          ? m.team_rota_copy_reading({ week: weekRangeLabel(prevMonday) })
          : copyPlan.shifts.length === 0
            ? m.team_rota_copy_none({ week: weekRangeLabel(prevMonday) })
            : [
                m.team_rota_copy_body({
                  count: copyPlan.shifts.length,
                  from: weekRangeLabel(prevMonday),
                  to: weekRangeLabel(monday),
                }),
                copyPlan.skipped
                  ? m.team_rota_copy_skipped({ count: copyPlan.skipped })
                  : m.team_rota_copy_suspended(),
                m.team_rota_copy_clashes(),
              ].join(' ')}
      confirmLabel={copyPlan?.shifts.length
        ? m.team_rota_copy_n({ count: copyPlan.shifts.length })
        : m.common_copy()}
      busy={copyBusy}
      confirmDisabled={!copyPlan || copyPlan.shifts.length === 0}
      onConfirm={runCopy}
    />
    <BulkResultSheet bind:open={resultOpen} title={resultTitle} {result} {sent} {nameOf} {skipped} />
  {/if}
{/if}
