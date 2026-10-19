<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { decideLeave, leaveDayCount, type LeaveRequest } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { isOwnerRole, LEAVE_STATUSES, type LeaveStatus } from '@ocopus/domain/browser';
  import {
    Avatar,
    Button,
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    SegmentedControl,
    Skeleton,
    toast,
    cn,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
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

  let requestOpen = $state(false);
  const ownerLink = $derived(isOwnerRole(w.page.access.role) ? `${w.page.tenant}/settings/features` : null);
  const segments = $derived([
    { value: 'pending', label: m.team_leave_status_pending(), count: pending.data ? pending.data.length : null },
    { value: 'approved', label: m.team_leave_status_approved() },
    { value: 'rejected', label: m.team_leave_status_rejected() },
    { value: 'all', label: m.common_all() },
  ]);
</script>

{#if !allowed}
  {#if access.leaveReason === 'feature_disabled' || access.leaveReason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="leave"
      title={m.team_leave_off_title()}
      body={ownerLink ? m.team_leave_off_body_owner() : m.team_leave_off_body()}
      href={ownerLink}
      action={m.section_open_settings()}
    />
  {:else if access.leaveReason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.team_plan_title()}
      body={m.team_plan_scheduling_body()}
      href="/dashboard/billing"
      action={m.section_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.team_leave_forbidden_title()}
      body={m.team_leave_forbidden_body()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      {#if access.decideLeave}
        <SegmentedControl
          value={status}
          options={segments}
          onValueChange={(v) => setParams({ status: v === 'pending' ? null : v })}
          aria-label={m.team_status()}
        />
        <div class="flex items-center gap-1.5" role="group" aria-label={m.team_leave_dates()}>
          <Input type="date" value={from} aria-label={m.team_leave_from()} class="w-40" onchange={(e) => setParams({ from: (e.currentTarget as HTMLInputElement).value || null })} />
          <span class="text-muted-foreground" aria-hidden="true">–</span>
          <Input type="date" value={to} min={from || undefined} aria-label={m.team_leave_to()} class="w-40" onchange={(e) => setParams({ to: (e.currentTarget as HTMLInputElement).value || null })} />
          {#if from || to}<Button variant="ghost" size="sm" onclick={() => setParams({ from: null, to: null })}>{m.common_clear()}</Button>{/if}
        </div>
      {:else}
        <h2 class="text-[0.9375rem] font-semibold text-foreground">{m.team_leave_yours()}</h2>
      {/if}
      {#if access.requestLeave}
        <Button class="ml-auto" disabled={readOnly} onclick={() => (requestOpen = true)}><Icon name="plus" size={16} />{m.team_leave_request()}</Button>
      {/if}
    </div>
    {#if readOnly}<p class="-mt-2 text-[0.8125rem] text-muted-foreground">{m.team_leave_grace()}</p>{/if}

    {#if list.isPending}
      <div class="divide-y border-y" aria-busy="true">
        <span class="sr-only">{m.team_leave_loading()}</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="size-8 rounded-full" />
            <div class="flex flex-1 flex-col gap-1.5"><Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-56" /></div>
            <Skeleton class="h-4 w-16" /><Skeleton class="h-9 w-40 max-sm:hidden" />
          </div>
        {/each}
      </div>
    {:else if list.isError && !list.data}
      <ErrorState title={m.team_leave_load_error()} message={teamErrorMessage(list.error)} onRetry={() => list.refetch()} class="items-start text-left" />
    {:else if rows.length === 0}
      <EmptyState
        icon="leave"
        title={access.decideLeave
          ? status === 'pending'
            ? m.team_leave_empty_pending()
            : m.team_leave_empty_filtered()
          : m.team_leave_empty_own()}
        description={access.decideLeave
          ? status === 'pending'
            ? m.team_leave_empty_pending_body()
            : m.team_leave_empty_filtered_body()
          : m.team_leave_empty_own_body()}
        align="start"
      />
    {:else}
      <ul class="divide-y border-y" aria-label={m.team_leave_requests()}>
        {#each rows as l (l.id)}
          {@const meta = leaveMeta(l.status)}
          {@const mine = isMine(l)}
          {@const name = displayName(l.businessUser.user.name)}
          {@const decider = userName(l.approvedBy)}
          <li class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 py-3.5 lg:grid-cols-[auto_minmax(0,1fr)_7rem_18rem] lg:items-center">
            <Avatar {name} size="sm" class="row-span-3 lg:row-span-1" />
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="flex flex-wrap items-baseline gap-x-2 text-[0.9375rem]">
                {#if access.decideLeave}
                  <span class="font-medium text-foreground">{name}</span>
                  {#if mine}<span class="text-[0.75rem] text-muted-foreground">{m.team_you()}</span>{/if}
                  <span class="text-[0.75rem] text-muted-foreground">{roleLabel(l.businessUser.role)}</span>
                {:else}
                  <span class="font-medium text-foreground"
                    >{m.team_leave_type_leave({ type: leaveTypeLabel(l.type) })}</span
                  >
                {/if}
              </p>
              <p class="text-[0.8125rem] text-foreground tabular-nums">
                {#if access.decideLeave}<span class="font-medium">{leaveTypeLabel(l.type)}</span>{/if}{`${access.decideLeave ? ' · ' : ''}${leaveSpanLabel(l)} · ${m.team_days_count({ count: leaveDayCount(l) })}`}
              </p>
              {#if l.reason}<p class="line-clamp-2 text-[0.8125rem] text-muted-foreground">{l.reason}</p>{/if}
              <p class="text-[0.75rem] text-muted-foreground">
                {[
                  requestedAgo(l.createdAt),
                  l.approvedAt && (l.status === 'approved' || l.status === 'rejected')
                    ? decidedLine(l.status, decider, dayLabel(l.approvedAt, w.page.timezone))
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {#if rowNotice[l.id]}<p class="text-[0.8125rem] font-medium text-warning-soft-foreground" role="status">{rowNotice[l.id]}</p>{/if}
            </div>
            <span class={cn('col-start-2 inline-flex items-center gap-1.5 text-[0.8125rem] font-medium lg:col-start-3', meta.text)}>
              <span class={cn('size-1.5 rounded-full', meta.dot)} aria-hidden="true"></span>{meta.label}
            </span>
            <div class="col-start-2 flex flex-wrap items-center gap-2 lg:col-start-4 lg:justify-end">
              {#if l.status === 'pending'}
                {#if access.decideLeave && !mine}
                  <Button size="sm" variant="outline" disabled={readOnly} onclick={() => ask(l, 'reject')}>{m.team_perm_action_reject()}</Button>
                  <Button size="sm" disabled={readOnly} onclick={() => ask(l, 'approve')}><Icon name="check" size={16} />{m.team_perm_action_approve()}</Button>
                {:else if mine}
                  {#if access.decideLeave}
                    <span class="text-[0.75rem] text-muted-foreground">{m.team_leave_other_decides()}</span>
                  {/if}
                  <Button size="sm" variant="ghost" disabled={readOnly} onclick={() => ask(l, 'cancel')}>{m.team_leave_withdraw()}</Button>
                {/if}
              {/if}
            </div>
          </li>
        {/each}
      </ul>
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
