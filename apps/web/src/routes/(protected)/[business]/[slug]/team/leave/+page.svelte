<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    decideLeave,
    formatDayKey,
    leaveDayCount,
    monthEnd,
    monthStart,
    shiftDayKey,
    type LeaveRequest,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { isOwnerRole, LEAVE_STATUSES, type LeaveStatus } from '@ocopus/domain/browser';
  import {
    Avatar,
    Button,
    ConfirmDialog,
    DataTable,
    ErrorState,
    FilterBar,
    Icon,
    PageEmpty,
    SegmentedControl,
    Select,
    TableSkeleton,
    createDataTable,
    renderSnippet,
    toast,
    cn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { errorCode, teamErrorMessage } from '$lib/team/errors';
  import { dayLabel, displayName, requestedAgo, roleLabel } from '$lib/team/format';
  import LeaveSheet from '$lib/team/LeaveSheet.svelte';
  import {
    leaveMeta,
    leaveQuery,
    leaveSpanLabel,
    leaveTypeLabel,
    refreshSchedule,
  } from '$lib/team/schedule';
  import { getTeamWorkspace, teamListQuery } from '$lib/team/workspace';

  /**
   * Leave (team-brief §8, TEAM-FR-40/-41): everyone with a membership asks
   * for leave and withdraws a pending request; managers and owners see
   * everyone's, filtered by status and an overlap date range, and approve or
   * reject behind a confirm — never their own. A request decided meanwhile
   * (409 `LEAVE_NOT_PENDING`) refreshes in place with the reason on the row.
   */
  const w = getTeamWorkspace();
  const access = $derived(w.page.access.schedule);
  const queryClient = useQueryClient();
  const readOnly = $derived(access.graceReadOnly);

  const params = $derived(page.url.searchParams);
  const KEY = /^\d{4}-\d{2}-\d{2}$/;
  const statusParam = $derived(params.get('status') ?? '');
  const status = $derived<LeaveStatus | 'all'>(
    statusParam === 'all' ? 'all' : (LEAVE_STATUSES as readonly string[]).includes(statusParam) ? (statusParam as LeaveStatus) : access.decideLeave ? 'pending' : 'all',
  );
  const from = $derived(KEY.test(params.get('from') ?? '') ? (params.get('from') as string) : '');
  const to = $derived(KEY.test(params.get('to') ?? '') ? (params.get('to') as string) : '');

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }

  const allowed = $derived(access.leave);
  const filters = $derived({
    ...(status !== 'all' ? { status } : {}),
    ...(from ? { startDate: from } : {}),
    ...(to ? { endDate: to } : {}),
  });
  const list = createQuery(() => leaveQuery(w, filters, allowed));
  const pending = createQuery(() => leaveQuery(w, { status: 'pending' }, allowed && access.decideLeave));
  const team = createQuery(() => ({ ...teamListQuery(w), enabled: allowed && access.decideLeave, notifyOnChangeProps: 'all' as const }));

  const rows = $derived.by(() => {
    const data = [...(list.data ?? [])];
    if (status === 'pending') data.sort((a, b) => a.startDate.localeCompare(b.startDate));
    return data;
  });
  const userName = (userId: string | null) => {
    if (!userId) return null;
    const mb = (team.data?.members ?? []).find((x) => x.userId === userId);
    return mb ? displayName(mb.user.name, mb.user.email) : null;
  };
  const isMine = (l: LeaveRequest) => l.businessUser.user.id === w.page.userId;

  // ── Decide ──
  type Pending = { leave: LeaveRequest; decision: 'approve' | 'reject' | 'cancel' };
  let acting = $state<Pending | null>(null);
  let confirmOpen = $state(false);
  let busy = $state(false);
  let rowNotice = $state<Record<string, string>>({});

  function ask(leave: LeaveRequest, decision: Pending['decision']) {
    acting = { leave, decision };
    confirmOpen = true;
  }

  async function confirm() {
    if (!acting || busy) return;
    busy = true;
    const { leave, decision } = acting;
    const name = displayName(leave.businessUser.user.name);
    try {
      await decideLeave(w.client, w.page.businessId, leave.id, decision);
      toast.success(
        decision === 'approve'
          ? m.team_leave_approved_toast({ name })
          : decision === 'reject'
            ? m.team_leave_rejected_toast({ name })
            : m.team_leave_withdrawn_toast(),
        { description: `${leaveTypeLabel(leave.type)} · ${leaveSpanLabel(leave)}` },
      );
      rowNotice = Object.fromEntries(Object.entries(rowNotice).filter(([k]) => k !== leave.id));
    } catch (failure) {
      if (errorCode(failure) === 'LEAVE_NOT_PENDING' || errorCode(failure) === 'LEAVE_SELF_APPROVAL') {
        rowNotice = { ...rowNotice, [leave.id]: teamErrorMessage(failure) };
      } else {
        toast.error(m.team_leave_update_error(), { description: teamErrorMessage(failure) });
      }
    } finally {
      busy = false;
      confirmOpen = false;
      await refreshSchedule(queryClient, w.page.businessId);
    }
  }

  const confirmCopy = $derived.by(() => {
    if (!acting) return { title: '', body: '', label: '' };
    const l = acting.leave;
    const name = displayName(l.businessUser.user.name);
    const span = `${leaveTypeLabel(l.type)} · ${leaveSpanLabel(l)} · ${m.team_days_count({ count: leaveDayCount(l) })}`;
    if (acting.decision === 'approve')
      return {
        title: m.team_leave_approve_title({ name }),
        body: m.team_leave_approve_body({ span }),
        label: m.team_perm_action_approve(),
      };
    if (acting.decision === 'reject')
      return {
        title: m.team_leave_reject_title({ name }),
        body: m.team_leave_reject_body({ span, first: name.split(' ')[0] ?? name }),
        label: m.team_perm_action_reject(),
      };
    return {
      title: m.team_leave_withdraw_title(),
      body: m.team_leave_withdraw_body({ span }),
      label: m.team_leave_withdraw(),
    };
  });

  /** "Approved by Asha on Mon 6 Oct" for a decided request. */
  function decidedLine(status: string, by: string | null, day: string): string {
    if (status === 'approved')
      return by ? m.team_leave_approved_by_on({ name: by, day }) : m.team_leave_approved_on({ day });
    return by ? m.team_leave_rejected_by_on({ name: by, day }) : m.team_leave_rejected_on({ day });
  }

  // The overlap range as a few plain periods (no browser date fields).
  const today = $derived(w.today());
  const periods = $derived.by(() => {
    const next = shiftDayKey(monthEnd(today), 1);
    const threeBack = monthStart(shiftDayKey(monthStart(shiftDayKey(monthStart(today), -1)), -32));
    return [
      { value: 'any', label: m.team_leave_when_any(), from: '', to: '' },
      { value: 'upcoming', label: m.team_leave_when_upcoming(), from: today, to: '' },
      { value: 'this', label: m.team_leave_when_this_month(), from: monthStart(today), to: monthEnd(today) },
      { value: 'next', label: m.team_leave_when_next_month(), from: next, to: monthEnd(next) },
      { value: 'last3', label: m.team_leave_when_last_3(), from: threeBack, to: today },
    ];
  });
  const period = $derived(periods.find((p) => p.from === from && p.to === to)?.value ?? 'custom');
  const periodOptions = $derived([
    ...periods.map((p) => ({ value: p.value, label: p.label })),
    ...(period === 'custom' ? [{ value: 'custom', label: m.team_leave_when_custom({ from: from ? formatDayKey(from) : '…', to: to ? formatDayKey(to) : '…' }) }] : []),
  ]);
  function onPeriod(v: string) {
    const p = periods.find((x) => x.value === v);
    if (p) setParams({ from: p.from || null, to: p.to || null });
  }

  const columns = $derived<ColumnDef<LeaveRequest>[]>([
    {
      id: 'who',
      accessorFn: (l) => displayName(l.businessUser.user.name),
      header: access.decideLeave ? m.team_att_member() : m.team_leave_col_leave(),
      meta: { primary: true, label: access.decideLeave ? m.team_att_member() : m.team_leave_col_leave() },
      cell: ({ row }) => renderSnippet(whoCell, row.original),
    },
    {
      id: 'status',
      accessorFn: (l) => l.status,
      header: m.team_status(),
      meta: { label: m.team_status() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    {
      id: 'decide',
      header: () => '',
      enableSorting: false,
      meta: { label: m.team_actions(), align: 'end' },
      cell: ({ row }) => renderSnippet(decideCell, row.original),
    },
  ]);
  const table = createDataTable<LeaveRequest>({
    get data() {
      return rows;
    },
    get columns() {
      return columns;
    },
    getRowId: (l) => l.id,
  });

  let requestOpen = $state(false);
  const ownerLink = $derived(isOwnerRole(w.page.access.role) ? `${w.page.tenant}/settings/features` : null);
  const segments = $derived([
    { value: 'pending', label: m.team_leave_status_pending(), count: pending.data ? pending.data.length : null },
    { value: 'approved', label: m.team_leave_status_approved() },
    { value: 'rejected', label: m.team_leave_status_rejected() },
    { value: 'all', label: m.common_all() },
  ]);
</script>

{#snippet whoCell(l: LeaveRequest)}
  {@const mine = isMine(l)}
  {@const name = displayName(l.businessUser.user.name)}
  {@const decider = userName(l.approvedBy)}
  <span class="flex min-w-0 items-start gap-3 py-1">
    <Avatar {name} size="sm" />
    <span class="flex min-w-0 flex-col gap-0.5">
      <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
        {#if access.decideLeave}
          <span class="font-medium text-foreground">{name}</span>
          {#if mine}<span class="text-xs text-muted-foreground">{m.team_you()}</span>{/if}
        {:else}
          <span class="font-medium text-foreground"
            >{m.team_leave_type_leave({ type: leaveTypeLabel(l.type) })}</span
          >
        {/if}
      </span>
      <span class="text-xs text-muted-foreground tabular-nums"
        >{[
          access.decideLeave ? leaveTypeLabel(l.type) : null,
          leaveSpanLabel(l),
          m.team_days_count({ count: leaveDayCount(l) }),
          l.approvedAt && (l.status === 'approved' || l.status === 'rejected')
            ? decidedLine(l.status, decider, dayLabel(l.approvedAt, w.page.timezone))
            : requestedAgo(l.createdAt),
        ]
          .filter(Boolean)
          .join(' · ')}</span
      >
      {#if l.reason}<span class="line-clamp-1 text-xs text-muted-foreground">{l.reason}</span>{/if}
      {#if rowNotice[l.id]}<span class="text-xs font-medium text-warning-ink" role="status"
          >{rowNotice[l.id]}</span
        >{/if}
    </span>
  </span>
{/snippet}

{#snippet statusCell(l: LeaveRequest)}
  {@const meta = leaveMeta(l.status)}
  <span
    class={cn('inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap', meta.text)}
  >
    <span class={cn('size-1.5 rounded-full', meta.dot)} aria-hidden="true"></span>{meta.label}
  </span>
{/snippet}

{#snippet decideCell(l: LeaveRequest)}
  {@const mine = isMine(l)}
  {#if l.status === 'pending'}
    <span class="flex flex-wrap items-center justify-end gap-2">
      {#if access.decideLeave && !mine}
        <Button size="sm" variant="outline" disabled={readOnly} onclick={() => ask(l, 'reject')}
          >{m.team_perm_action_reject()}</Button
        >
        <Button size="sm" disabled={readOnly} onclick={() => ask(l, 'approve')}
          ><Icon name="check" size={16} />{m.team_perm_action_approve()}</Button
        >
      {:else if mine}
        {#if access.decideLeave}
          <span class="text-xs text-muted-foreground">{m.team_leave_other_decides()}</span>
        {/if}
        <Button size="sm" variant="ghost" disabled={readOnly} onclick={() => ask(l, 'cancel')}
          >{m.team_leave_withdraw()}</Button
        >
      {/if}
    </span>
  {/if}
{/snippet}

{#if !allowed}
  {#if access.leaveReason === 'feature_disabled' || access.leaveReason === 'feature_unavailable_for_type'}
    <PageEmpty
      kind="locked"
      icon="leave"
      title={m.team_leave_off_title()}
      description={ownerLink ? m.team_leave_off_body_owner() : m.team_leave_off_body()}
      action={ownerLink ? { label: m.section_open_settings(), href: ownerLink } : null}
    />
  {:else if access.leaveReason === 'plan'}
    <PageEmpty
      kind="locked"
      title={m.team_plan_title()}
      description={m.team_plan_scheduling_body()}
      action={{ label: m.section_see_plans(), href: '/dashboard/billing' }}
    />
  {:else}
    <PageEmpty
      kind="restricted"
      title={m.team_leave_forbidden_title()}
      description={m.team_leave_forbidden_body()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-6">
    <FilterBar>
      {#snippet filters()}
        {#if access.decideLeave}
          <SegmentedControl
            value={status}
            options={segments}
            onValueChange={(v) => setParams({ status: v === 'pending' ? null : v })}
            aria-label={m.team_status()}
          />
          <Select
            value={period}
            options={periodOptions}
            onValueChange={onPeriod}
            aria-label={`${m.team_leave_dates()}: ${periodOptions.find((o) => o.value === period)?.label ?? ''}`}
            class="w-full sm:w-52"
          />
        {:else}
          <h2 class="text-[0.9375rem] font-semibold text-foreground">{m.team_leave_yours()}</h2>
        {/if}
      {/snippet}
      {#snippet end()}
        {#if access.requestLeave}
          <Button disabled={readOnly} onclick={() => (requestOpen = true)}
            ><Icon name="plus" size={16} />{m.team_leave_request()}</Button
          >
        {/if}
      {/snippet}
    </FilterBar>
    {#if readOnly}<p class="-mt-2 text-[0.8125rem] text-muted-foreground">
        {m.team_leave_grace()}
      </p>{/if}

    {#if list.isPending}
      <TableSkeleton
        label={m.team_leave_loading()}
        columns={[{ label: m.team_att_member() }, { label: m.team_status() }, {}]}
        rows={5}
      />
    {:else if list.isError && !list.data}
      <ErrorState
        title={m.team_leave_load_error()}
        message={teamErrorMessage(list.error)}
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if rows.length === 0}
      {#if access.decideLeave && (status !== 'pending' || from || to)}
        <PageEmpty
          kind="filtered"
          title={m.team_leave_empty_filtered()}
          description={m.team_leave_empty_filtered_body()}
          onClear={() => setParams({ status: null, from: null, to: null })}
        />
      {:else}
        <PageEmpty
          kind="first-run"
          icon="leave"
          title={access.decideLeave ? m.team_leave_empty_pending() : m.team_leave_empty_own()}
          description={access.decideLeave
            ? m.team_leave_empty_pending_body()
            : m.team_leave_empty_own_body()}
        />
      {/if}
    {:else}
      <DataTable model={table} label={m.team_leave_requests()} stickyFirstColumn />
    {/if}
  </div>

  <ConfirmDialog
    bind:open={confirmOpen}
    title={confirmCopy.title}
    description={confirmCopy.body}
    confirmLabel={confirmCopy.label}
    cancelLabel={m.common_back()}
    tone={acting?.decision === 'reject' ? 'destructive' : 'primary'}
    {busy}
    onConfirm={confirm}
  />
  {#if access.requestLeave}<LeaveSheet bind:open={requestOpen} {w} />{/if}
{/if}
