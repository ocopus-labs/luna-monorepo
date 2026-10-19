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
    Badge,
    Button,
    DateStepper,
    DropdownMenu,
    EmptyState,
    ErrorState,
    IconButton,
    SegmentedControl,
    Select,
    Skeleton,
    Tooltip,
    cn,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import CorrectionDialog from '$lib/team/CorrectionDialog.svelte';
  import { clockTime, displayName, formatDuration, nextDayMark } from '$lib/team/format';
  import { clockHistoryQuery, getTeamWorkspace, onDutyQuery, teamListQuery } from '$lib/team/workspace';
  import type { PageProps } from './$types';

  /**
   * Attendance (team-brief §6.2, TEAM-FR-30/-54; MANAGER+): clock history for
   * a business day or week, in the business timezone, with who is on duty
   * now. The week view sums the server's per-row minutes per member — display
   * arithmetic, never pay. Managers correct an entry with a reason (D7).
   */
  let { data }: PageProps = $props();
  const w = getTeamWorkspace();
  const tz = $derived(w.page.timezone);
  const now = useNow(60_000);

  const params = $derived(page.url.searchParams);
  const today = $derived(w.today());
  const day = $derived(/^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? (params.get('date') as string) : today);
  const mode = $derived(params.get('view') === 'week' ? 'week' : 'day');
  const memberFilter = $derived(params.get('member') ?? '');
  const monday = $derived(weekStartKey(day));
  const days = $derived(weekKeys(monday));

  const range = $derived(mode === 'week' ? zonedDayRange(monday, shiftDayKey(monday, 6), tz) : zonedDayRange(day, day, tz));
  const allowed = $derived(data.attendanceAllowed);
  const team = createQuery(() => ({ ...teamListQuery(w), enabled: allowed }));
  const onDuty = createQuery(() => ({ ...onDutyQuery(w), enabled: allowed }));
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
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }

  const shifts = $derived([...(history.data?.shifts ?? [])].sort((a, b) => Date.parse(a.clockInAt) - Date.parse(b.clockInAt)));
  const memberOptions = $derived([
    { value: '', label: m.team_att_everyone() },
    ...(team.data?.members ?? [])
      .filter((mb) => mb.status !== 'removed')
      .map((mb) => ({ value: mb.id, label: displayName(mb.user.name, mb.user.email) })),
  ]);
  const nameOf = (s: ClockShift) => displayName(s.user?.name);
  const worked = (s: ClockShift) => (s.status === 'active' ? minutesBetween(s.clockInAt, now.current) : (s.durationMins ?? 0));

  /** Week grid: one row per member who has entries, minutes per business day. */
  const week = $derived.by(() => {
    const rows: Record<string, { key: string; name: string; image: string | null; perDay: Record<string, number>; total: number }> = {};
    for (const s of shifts) {
      const key = s.businessUserId ?? s.userId;
      const row = (rows[key] ??= { key, name: nameOf(s), image: s.user?.image ?? null, perDay: {}, total: 0 });
      const d = dateKey(s.clockInAt, { timeZone: tz });
      const mins = worked(s);
      row.perDay[d] = (row.perDay[d] ?? 0) + mins;
      row.total += mins;
    }
    return Object.values(rows).sort((a, b) => a.name.localeCompare(b.name));
  });

  let correcting = $state<ClockShift | null>(null);
  let correctOpen = $state(false);

  const weekLabel = $derived.by(() => {
    const a = formatDateKey(monday);
    const b = formatDateKey(shiftDayKey(monday, 6));
    const sameMonth = a.split(' ')[1] === b.split(' ')[1];
    return sameMonth ? `${a.split(' ')[0]} – ${b}` : `${a.replace(/ \d{4}$/, '')} – ${b}`;
  });
</script>

{#if !allowed}
  <StateNotice
    icon="forbidden"
    title={m.team_att_forbidden_title()}
    body={m.team_att_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-3">
      {#if mode === 'day'}
        <DateStepper value={day} {today} format={(k) => formatDayKey(k)} onchange={(k) => setParams({ date: k === today ? null : k })} />
      {:else}
        <div class="flex items-center gap-1">
          <IconButton label={m.team_prev_week()} icon="chevron-left" variant="ghost" onclick={() => setParams({ date: shiftDayKey(monday, -7) })} />
          <span class="min-w-40 text-center text-[0.9375rem] font-medium text-foreground tabular-nums">{weekLabel}</span>
          <IconButton label={m.team_next_week()} icon="chevron-right" variant="ghost" onclick={() => setParams({ date: shiftDayKey(monday, 7) })} />
          {#if weekStartKey(today) !== monday}
            <Button variant="outline" size="sm" class="ml-1" onclick={() => setParams({ date: null })}>{m.team_this_week()}</Button>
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
      {#if onDuty.data}
        <p class="text-[0.8125rem] text-muted-foreground sm:ml-auto" role="status">
          <RichText text={m.team_att_on_duty_now({ count: slot('count') })}
            >{#snippet part()}<span
                class={cn(
                  'font-medium tabular-nums',
                  onDuty.data && onDuty.data.count > 0 ? 'text-primary' : 'text-foreground',
                )}>{onDuty.data?.count}</span
              >{/snippet}</RichText
          >
        </p>
      {/if}
    </div>

    {#if history.isPending && mode === 'week'}
      <div aria-busy="true" class="flex flex-col divide-y border-y">
        <span class="sr-only">{m.team_att_loading()}</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="size-8 rounded-full" /><Skeleton class="h-4 w-32" />
            {#each [0, 1, 2, 3, 4, 5, 6, 7] as j (j)}<Skeleton class="ml-auto h-4 w-10" />{/each}
          </div>
        {/each}
      </div>
    {:else if history.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">{m.team_att_loading()}</span>
        {#each [0, 1, 2, 3, 4, 5] as i (i)}
          <div class="flex items-center gap-4 py-3.5"><Skeleton class="size-8 rounded-full" /><Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-28" /><Skeleton class="ml-auto h-4 w-16" /></div>
        {/each}
      </div>
    {:else if history.isError && !history.data}
      <ErrorState title={m.team_att_error()} message={history.error.message} onRetry={() => history.refetch()} class="items-start text-left" />
    {:else if shifts.length === 0}
      <EmptyState
        icon="attendance"
        title={mode === 'day'
          ? m.team_att_empty_day({ day: formatDayKey(day) })
          : m.team_att_empty_week()}
        description={m.team_att_empty_body()}
        align="start"
      />
    {:else if mode === 'day'}
      <ul class="divide-y border-y" aria-label={m.team_att_entries_for({ day: formatDayKey(day) })}>
        {#each shifts as s (s.id)}
          {@const open = s.status === 'active'}
          {@const mine = s.userId === w.page.userId}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 sm:flex-nowrap">
            <span class="flex min-w-0 flex-1 items-center gap-3 sm:w-56 sm:flex-none">
              <Avatar name={nameOf(s)} src={cloudImage(s.user?.image, 'avatar')} size="sm" />
              <span class="truncate text-[0.9375rem] font-medium text-foreground">{nameOf(s)}</span>
            </span>
            <span class="text-[0.875rem] text-foreground tabular-nums sm:w-40">
              {clockTime(s.clockInAt, tz)} – {open ? m.team_now() : s.clockOutAt ? `${clockTime(s.clockOutAt, tz)}${nextDayMark(s.clockInAt, s.clockOutAt, tz)}` : ''}
            </span>
            <span class="flex flex-1 flex-wrap items-center gap-2 text-[0.875rem] tabular-nums">
              {#if open}
                <span class="inline-flex items-center gap-1.5 font-medium text-primary"><span class="size-2 rounded-full bg-primary-ink" aria-hidden="true"></span>{m.team_att_on_duty_for({ duration: formatDuration(worked(s)) })}</span>
              {:else}
                <span class="font-medium text-foreground">{formatDuration(s.durationMins)}</span>
              {/if}
              {#if s.autoClosed && !s.edited}<Badge tone="warning">{m.team_auto_closed_check()}</Badge>{/if}
              {#if s.edited}
                <Tooltip
                  content={s.originalClockInAt
                    ? s.editReason
                      ? m.team_att_was_reason({
                          from: clockTime(s.originalClockInAt, tz),
                          to: s.originalClockOutAt ? clockTime(s.originalClockOutAt, tz) : m.team_att_open(),
                          reason: s.editReason,
                        })
                      : m.team_att_was({
                          from: clockTime(s.originalClockInAt, tz),
                          to: s.originalClockOutAt ? clockTime(s.originalClockOutAt, tz) : m.team_att_open(),
                        })
                    : m.team_att_corrected()}
                >
                  {#snippet trigger(props)}
                    <Button {...props} variant="link" size="sm" class="h-auto px-0 text-[0.8125rem] font-normal text-muted-foreground underline decoration-dotted">
                      {s.editedBy?.name ? m.team_att_edited_by({ name: s.editedBy.name }) : m.team_att_edited()}
                    </Button>
                  {/snippet}
                </Tooltip>
              {/if}
            </span>
            {#if w.page.access.correct && !mine}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton {...props} label={m.team_att_entry_actions({ name: nameOf(s) })} icon="more" variant="ghost" />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item
                    disabled={w.page.access.graceReadOnly}
                    onSelect={() => {
                      correcting = s;
                      correctOpen = true;
                    }}>{m.team_att_correct_times()}</DropdownMenu.Item
                  >
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            {:else}
              <span class="w-11" aria-hidden="true"></span>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-ring" tabindex="0" role="region" aria-label={m.team_att_week_table({ week: weekLabel })}>
        <table class="w-full min-w-[44rem] border-collapse text-[0.875rem]">
          <caption class="sr-only">{m.team_att_week_table({ week: weekLabel })}</caption>
          <thead>
            <tr class="border-b text-left text-[0.75rem] font-medium text-muted-foreground">
              <th scope="col" class="py-2 pr-4 font-medium">{m.team_att_member()}</th>
              {#each days as d (d)}
                <th scope="col" class={cn('px-2 py-2 text-right font-medium', d === today && 'text-primary')}>
                  {formatDayKey(d).split(' ').slice(0, 2).join(' ')}
                </th>
              {/each}
              <th scope="col" class="py-2 pl-3 text-right font-medium">{m.team_att_week()}</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each week as row (row.key)}
              <tr>
                <th scope="row" class="py-3 pr-4 text-left font-medium text-foreground">
                  <span class="flex items-center gap-2.5">
                    <Avatar name={row.name} src={cloudImage(row.image, 'avatar')} size="sm" />
                    <span class="truncate">{row.name}</span>
                  </span>
                </th>
                {#each days as d (d)}
                  {@const mins = row.perDay[d]}
                  <td class={cn('px-2 py-3 text-right tabular-nums', d === today && 'bg-primary/5', mins ? 'text-foreground' : 'text-muted-foreground')}>
                    {mins ? formatDuration(mins) : '—'}
                  </td>
                {/each}
                <td class="py-3 pl-3 text-right font-semibold text-foreground tabular-nums">{formatDuration(row.total)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
  <CorrectionDialog bind:open={correctOpen} {w} shift={correcting} />
{/if}
