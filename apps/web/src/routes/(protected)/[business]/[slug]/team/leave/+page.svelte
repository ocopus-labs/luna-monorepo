<script lang="ts">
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
  import { dayLabel, daysAgo, displayName, roleLabel } from '$lib/team/format';
  import LeaveSheet from '$lib/team/LeaveSheet.svelte';
  import { leaveMeta, leaveQuery, leaveSpanLabel, refreshSchedule } from '$lib/team/schedule';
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
    const m = (team.data?.members ?? []).find((x) => x.userId === userId);
    return m ? displayName(m.user.name, m.user.email) : null;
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
        decision === 'approve' ? `${name}’s leave approved` : decision === 'reject' ? `${name}’s leave rejected` : 'Request withdrawn',
        { description: `${leave.type} · ${leaveSpanLabel(leave)}` },
      );
      rowNotice = Object.fromEntries(Object.entries(rowNotice).filter(([k]) => k !== leave.id));
    } catch (failure) {
      if (errorCode(failure) === 'LEAVE_NOT_PENDING' || errorCode(failure) === 'LEAVE_SELF_APPROVAL') {
        rowNotice = { ...rowNotice, [leave.id]: teamErrorMessage(failure) };
      } else {
        toast.error('Couldn’t update the request', { description: teamErrorMessage(failure) });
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
    const span = `${l.type} · ${leaveSpanLabel(l)} · ${leaveDayCount(l)} ${leaveDayCount(l) === 1 ? 'day' : 'days'}`;
    if (acting.decision === 'approve') return { title: `Approve ${name}’s leave?`, body: `${span}. It shows on the rota.`, label: 'Approve' };
    if (acting.decision === 'reject') return { title: `Reject ${name}’s leave?`, body: `${span}. ${name.split(' ')[0]} sees it as rejected.`, label: 'Reject' };
    return { title: 'Withdraw this request?', body: `${span}. You can ask again later.`, label: 'Withdraw' };
  });

  let requestOpen = $state(false);
  const ownerLink = $derived(isOwnerRole(w.page.access.role) ? `${w.page.tenant}/settings/features` : null);
  const segments = $derived([
    { value: 'pending', label: 'Pending', count: pending.data ? pending.data.length : null },
    { value: 'approved', label: 'Approved' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'all', label: 'All' },
  ]);
</script>

{#if !allowed}
  {#if access.leaveReason === 'feature_disabled' || access.leaveReason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="leave"
      title="Leave requests are turned off"
      body={ownerLink ? 'Leave comes with Scheduling. Turn it on in Settings to plan shifts and take leave requests.' : 'Leave comes with Scheduling. An owner can turn it on in Settings.'}
      href={ownerLink}
      action="Open Settings"
    />
  {:else if access.leaveReason === 'plan'}
    <StateNotice icon="lock" title="Not on your plan" body="Your plan doesn’t include shift scheduling." href="/dashboard/billing" action="See plans" />
  {:else}
    <StateNotice icon="forbidden" title="Leave isn’t part of your role" body="Leave belongs to the people on the rota. Ask an owner if you need it." />
  {/if}
{:else}
  <div class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      {#if access.decideLeave}
        <SegmentedControl
          value={status}
          options={segments}
          onValueChange={(v) => setParams({ status: v === 'pending' ? null : v })}
          aria-label="Status"
        />
        <div class="flex items-center gap-1.5" role="group" aria-label="Dates">
          <Input type="date" value={from} aria-label="From" class="w-40" onchange={(e) => setParams({ from: (e.currentTarget as HTMLInputElement).value || null })} />
          <span class="text-muted-foreground" aria-hidden="true">–</span>
          <Input type="date" value={to} min={from || undefined} aria-label="To" class="w-40" onchange={(e) => setParams({ to: (e.currentTarget as HTMLInputElement).value || null })} />
          {#if from || to}<Button variant="ghost" size="sm" onclick={() => setParams({ from: null, to: null })}>Clear</Button>{/if}
        </div>
      {:else}
        <h2 class="text-[0.9375rem] font-semibold text-foreground">Your requests</h2>
      {/if}
      {#if access.requestLeave}
        <Button class="ml-auto" disabled={readOnly} onclick={() => (requestOpen = true)}><Icon name="plus" size={16} />Request leave</Button>
      {/if}
    </div>
    {#if readOnly}<p class="-mt-2 text-[0.8125rem] text-muted-foreground">Leave is read-only while the plan is in its grace period.</p>{/if}

    {#if list.isPending}
      <div class="divide-y border-y" aria-busy="true">
        <span class="sr-only">Loading leave…</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="size-8 rounded-full" />
            <div class="flex flex-1 flex-col gap-1.5"><Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-56" /></div>
            <Skeleton class="h-4 w-16" /><Skeleton class="h-9 w-40 max-sm:hidden" />
          </div>
        {/each}
      </div>
    {:else if list.isError && !list.data}
      <ErrorState title="Couldn’t load leave" message={teamErrorMessage(list.error)} onRetry={() => list.refetch()} class="items-start text-left" />
    {:else if rows.length === 0}
      <EmptyState
        icon="leave"
        title={access.decideLeave ? (status === 'pending' ? 'Nothing waiting for approval' : 'No leave here') : 'No leave requested'}
        description={access.decideLeave
          ? status === 'pending'
            ? 'New requests from the team appear here.'
            : 'Try another status or date range.'
          : 'Ask for days off here; your manager approves them.'}
        align="start"
      />
    {:else}
      <ul class="divide-y border-y" aria-label="Leave requests">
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
                  {#if mine}<span class="text-[0.75rem] text-muted-foreground">You</span>{/if}
                  <span class="text-[0.75rem] text-muted-foreground">{roleLabel(l.businessUser.role)}</span>
                {:else}
                  <span class="font-medium text-foreground">{l.type} leave</span>
                {/if}
              </p>
              <p class="text-[0.8125rem] text-foreground tabular-nums">
                {#if access.decideLeave}<span class="font-medium">{l.type}</span>{/if}{`${access.decideLeave ? ' · ' : ''}${leaveSpanLabel(l)} · ${leaveDayCount(l)} ${leaveDayCount(l) === 1 ? 'day' : 'days'}`}
              </p>
              {#if l.reason}<p class="line-clamp-2 text-[0.8125rem] text-muted-foreground">{l.reason}</p>{/if}
              <p class="text-[0.75rem] text-muted-foreground">
                {[
                  `Requested ${daysAgo(l.createdAt)}`,
                  l.approvedAt && (l.status === 'approved' || l.status === 'rejected')
                    ? `${meta.label} ${decider ? `by ${decider} ` : ''}on ${dayLabel(l.approvedAt, w.page.timezone)}`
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
                  <Button size="sm" variant="outline" disabled={readOnly} onclick={() => ask(l, 'reject')}>Reject</Button>
                  <Button size="sm" disabled={readOnly} onclick={() => ask(l, 'approve')}><Icon name="check" size={16} />Approve</Button>
                {:else if mine}
                  {#if access.decideLeave}
                    <span class="text-[0.75rem] text-muted-foreground">Another manager or an owner decides this</span>
                  {/if}
                  <Button size="sm" variant="ghost" disabled={readOnly} onclick={() => ask(l, 'cancel')}>Withdraw</Button>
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
    cancelLabel="Back"
    tone={acting?.decision === 'reject' ? 'destructive' : 'primary'}
    {busy}
    onConfirm={confirm}
  />
  {#if access.requestLeave}<LeaveSheet bind:open={requestOpen} {w} />{/if}
{/if}
