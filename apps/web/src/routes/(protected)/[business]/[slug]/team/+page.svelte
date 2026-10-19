<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    cancelInvitation,
    daysUntil,
    resendInvitation,
    teamKeys,
    type OnDutyEntry,
    type TeamInvitation,
    type TeamMember,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Avatar,
    Badge,
    Button,
    ConfirmDialog,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Input,
    SegmentedControl,
    Select,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { teamErrorMessage } from '$lib/team/errors';
  import { clockTime, displayName, invitedAgo, roleLabel, statusMeta } from '$lib/team/format';
  import MemberSheet from '$lib/team/MemberSheet.svelte';
  import { activeOwners, memberActions } from '$lib/team/rules';
  import StatusDialogs, { type PendingAction } from '$lib/team/StatusDialogs.svelte';
  import { rosterQuery, upcomingRange } from '$lib/team/schedule';
  import {
    getTeamWorkspace,
    invitationsQuery,
    onDutyQuery,
    refreshTeam,
    teamListQuery,
  } from '$lib/team/workspace';

  /**
   * Members (team-brief §5.1): a calm table of people — avatar, name and
   * email, role, status in words, and for managers "On duty since 09:05" —
   * with search, status filters and Pending invites. Selecting a row opens
   * the member sheet (`?member=`). Rows are plain rows with hairlines, never
   * cards; at 375 they stack.
   */
  const w = getTeamWorkspace();
  const queryClient = useQueryClient();
  const access = $derived(w.page.access);
  const tz = $derived(w.page.timezone);

  const team = createQuery(() => teamListQuery(w));
  const onDuty = createQuery(() => onDutyQuery(w));
  const invites = createQuery(() => invitationsQuery(w));

  const params = $derived(page.url.searchParams);
  const view = $derived(params.get('view') === 'invites' && access.invitations ? 'invites' : 'members');
  const statusFilter = $derived(params.get('status') ?? 'all');
  const memberId = $derived(params.get('member'));
  let q = $state(page.url.searchParams.get('q') ?? '');

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    q = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setParams({ q: value.trim() || null }), 250);
  }

  const members = $derived(team.data?.members ?? []);
  const owners = $derived(activeOwners(members));
  const duty = $derived(new Map((onDuty.data?.shifts ?? []).map((s) => [s.businessUserId ?? s.userId, s])));
  const dutyOf = (mb: TeamMember): OnDutyEntry | null => duty.get(mb.id) ?? duty.get(mb.userId) ?? null;

  const needle = $derived(q.trim().toLowerCase());
  const filtered = $derived(
    members.filter((mb) => {
      if (statusFilter === 'active' && mb.status !== 'active') return false;
      if (statusFilter === 'suspended' && mb.status !== 'suspended') return false;
      if (!needle) return true;
      return (
        (mb.user.name ?? '').toLowerCase().includes(needle) || (mb.user.email ?? '').toLowerCase().includes(needle)
      );
    }),
  );
  const counts = $derived({
    all: members.length,
    active: members.filter((mb) => mb.status === 'active').length,
    suspended: members.filter((mb) => mb.status === 'suspended').length,
  });
  const pending = $derived(invites.data ?? []);

  const segments = $derived([
    { value: 'all', label: m.common_all(), count: team.data ? counts.all : null },
    { value: 'active', label: m.team_status_active(), count: team.data ? counts.active : null },
    ...(counts.suspended > 0 || statusFilter === 'suspended'
      ? [{ value: 'suspended', label: m.team_status_suspended(), count: counts.suspended }]
      : []),
    ...(access.invitations
      ? [{ value: 'invites', label: m.team_pending_invites(), count: invites.data ? pending.length : null }]
      : []),
  ]);
  const segment = $derived(view === 'invites' ? 'invites' : statusFilter);

  function onSegment(value: string) {
    if (value === 'invites') setParams({ view: 'invites', status: null });
    else setParams({ view: null, status: value === 'all' ? null : value });
  }

  const openMember = (id: string) => setParams({ member: id });
  let action = $state<PendingAction | null>(null);
  // The remove dialog states how many upcoming shifts get cancelled (BE-TEAM-11).
  const upcoming = createQuery(() => rosterQuery(w, upcomingRange(w.today()), action?.kind === 'remove'));
  const removeUpcoming = $derived(
    action?.kind === 'remove' && upcoming.data
      ? (upcoming.data.find((e) => e.businessUserId === action?.member.id)?.shifts.length ?? 0)
      : null,
  );

  // ── Invitations ──
  let cancelTarget = $state<TeamInvitation | null>(null);
  let cancelOpen = $derived(cancelTarget !== null);
  let inviteBusy = $state<string | null>(null);

  async function resend(inv: TeamInvitation) {
    inviteBusy = inv.id;
    try {
      await resendInvitation(w.client, w.page.businessId, inv.id);
      toast.success(m.team_invite_resent({ email: inv.email }), {
        description: m.team_invite_resent_desc(),
      });
    } catch (failure) {
      toast.error(teamErrorMessage(failure));
    } finally {
      inviteBusy = null;
      await queryClient.invalidateQueries({ queryKey: teamKeys.invitations(w.page.businessId) });
    }
  }

  async function cancel() {
    const inv = cancelTarget;
    if (!inv) return;
    inviteBusy = inv.id;
    try {
      await cancelInvitation(w.client, w.page.businessId, inv.id);
      toast.success(m.team_invite_cancelled({ email: inv.email }));
      cancelTarget = null;
    } catch (failure) {
      toast.error(teamErrorMessage(failure));
    } finally {
      inviteBusy = null;
      await refreshTeam(queryClient, w.page.businessId);
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== '/' || event.metaKey || event.ctrlKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(SKIP_KEYS)) return;
    event.preventDefault();
    document.getElementById('team-search')?.focus();
  }

  const SKIP_KEYS =
    'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"]';
  const rowKeyFor = (mb: TeamMember) => `member-${mb.id}`;
  const grace = $derived(access.graceReadOnly);
</script>

<svelte:window onkeydown={onKeydown} />

<div class="flex flex-col gap-4">
  <div class="flex flex-col gap-3 md:flex-row md:items-center">
    {#if view === 'members'}
      <div class="relative md:w-80">
        <Icon name="search" size={16} class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="team-search"
          type="search"
          value={q}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={access.stats ? m.team_search_name_email() : m.team_search_name()}
          aria-label={m.team_search_aria()}
          class="pl-10"
          autocomplete="off"
        />
      </div>
    {/if}
    <!-- Chips from lg; a select below, so counts never squeeze into labels. -->
    <SegmentedControl value={segment} options={segments} onValueChange={onSegment} aria-label={m.team_show()} class="max-lg:hidden lg:ml-auto" />
    <Select
      value={segment}
      options={segments.map((o) => ({ value: o.value, label: o.count === null || o.count === undefined ? o.label : m.team_segment_count({ label: o.label, count: o.count }) }))}
      onValueChange={onSegment}
      aria-label={m.team_show()}
      class="w-full md:ml-auto md:w-56 lg:hidden"
    />
  </div>

  {#if view === 'invites'}
    <!-- Pending invites (BE-TEAM-06): resend issues a new link; cancel kills it. -->
    {#if invites.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">{m.team_invites_loading()}</span>
        {#each [0, 1, 2] as i (i)}
          <div class="flex items-center gap-4 py-4"><Skeleton class="size-10 rounded-full" /><div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-48" /><Skeleton class="h-3.5 w-64" /></div><Skeleton class="h-9 w-24" /></div>
        {/each}
      </div>
    {:else if invites.isError}
      <ErrorState title={m.team_invites_error()} message={invites.error.message} onRetry={() => invites.refetch()} class="items-start text-left" />
    {:else if pending.length === 0}
      <EmptyState
        icon="invite"
        title={m.team_invites_empty_title()}
        description={m.team_invites_empty_body()}
        align="start"
      >
        {#snippet actions()}
          {#if access.invite && !grace}<Button onclick={() => w.openInvite()}><Icon name="user-add" size={16} />{m.team_invite()}</Button>{/if}
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="divide-y border-y" aria-label={m.team_pending_invitations()}>
        {#each pending as inv (inv.id)}
          {@const expired = inv.status === 'expired'}
          {@const left = daysUntil(inv.expiresAt)}
          <li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
            <div class="flex min-w-0 flex-1 items-center gap-3.5">
              <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true">
                <Icon name="invite" size={20} />
              </span>
              <div class="flex min-w-0 flex-col">
                <span class="truncate text-[0.9375rem] font-medium text-foreground">{inv.email}</span>
                <span class="text-[0.8125rem] text-muted-foreground">
                  {roleLabel(inv.role)} · {invitedAgo(inv.sentAt, inv.invitedBy?.name)}
                  ·
                  {#if expired}<span class="font-medium text-warning-soft-foreground">{m.team_invite_expired()}</span>{:else}{m.team_invite_expires_in({ count: left })}{/if}
                </span>
              </div>
            </div>
            <div class="flex items-center gap-2 pl-13.5 sm:pl-0">
              {#if inv.permissions.length > 0}<Badge tone="neutral">{m.team_custom_access()}</Badge>{/if}
              <Button variant="outline" size="sm" loading={inviteBusy === inv.id && !cancelOpen} disabled={grace} aria-label={m.team_invite_resend_aria({ email: inv.email })} onclick={() => resend(inv)}>{m.team_invite_resend()}</Button>
              <Button variant="destructive-ghost" size="sm" disabled={grace} aria-label={m.team_invite_cancel_aria({ email: inv.email })} onclick={() => (cancelTarget = inv)}>{m.common_cancel()}</Button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if team.isPending}
    <div aria-busy="true" class="divide-y border-y">
      <span class="sr-only">{m.team_loading()}</span>
      {#each [0, 1, 2, 3, 4, 5, 6, 7] as i (i)}
        <div class="flex items-center gap-4 py-3.5">
          <Skeleton class="size-10 rounded-full" />
          <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-56 max-w-full" /></div>
          <Skeleton class="hidden h-4 w-20 lg:block" />
          <Skeleton class="hidden h-4 w-16 lg:block" />
          <Skeleton class="h-8 w-8 rounded-lg" />
        </div>
      {/each}
    </div>
  {:else if team.isError && !team.data}
    <ErrorState title={m.team_load_error()} message={team.error.message} onRetry={() => team.refetch()} retrying={team.isFetching} class="items-start text-left" />
  {:else if members.length <= 1 && !needle && statusFilter === 'all'}
    <EmptyState
      icon="team"
      title={m.team_empty_title()}
      description={access.invite ? m.team_empty_body_invite() : m.team_empty_body()}
      align="start"
    >
      {#snippet actions()}
        {#if access.invite && !grace}<Button onclick={() => w.openInvite()}><Icon name="user-add" size={16} />{m.team_invite_someone()}</Button>{/if}
      {/snippet}
    </EmptyState>
    {#if members[0]}
      <div role="table" aria-label={m.team_members_aria()} class="flex flex-col">
        <div role="rowgroup" class="divide-y border-y">{@render row(members[0])}</div>
      </div>
    {/if}
  {:else if filtered.length === 0}
    <EmptyState
      icon="search"
      title={m.team_no_match_title()}
      description={needle ? m.team_no_match_name({ q: q.trim() }) : m.team_no_match_status()}
      align="start"
    >
      {#snippet actions()}
        <Button variant="outline" onclick={() => { q = ''; setParams({ q: null, status: null }); }}>{m.team_clear_filters()}</Button>
      {/snippet}
    </EmptyState>
  {:else}
    <div role="table" aria-label={m.team_members_aria()} class="flex flex-col">
      <div role="rowgroup" class="hidden border-b pb-2 text-[0.75rem] font-medium text-muted-foreground lg:block">
        <div role="row" class="grid grid-cols-[minmax(0,1fr)_9rem_8rem_12rem_2.75rem] items-center gap-4 px-2">
          <span role="columnheader">{m.common_name()}</span>
          <span role="columnheader">{m.team_invite_role()}</span>
          <span role="columnheader">{m.team_status()}</span>
          <span role="columnheader">{#if access.onDuty}{m.common_today()}{:else}<span class="sr-only">{m.team_on_duty()}</span>{/if}</span>
          <span role="columnheader"><span class="sr-only">{m.team_actions()}</span></span>
        </div>
      </div>
      <div role="rowgroup" class="divide-y border-b max-lg:border-t">
        {#each filtered as mb (mb.id)}
          {@render row(mb)}
        {/each}
      </div>
    </div>
    {#if team.isError}
      <p class="text-[0.8125rem] text-muted-foreground">
        {m.team_refresh_error()}
        <Button variant="link" class="h-auto p-0" onclick={() => team.refetch()}>{m.common_retry()}</Button>
      </p>
    {/if}
  {/if}
</div>

{#snippet row(mb: TeamMember)}
  {@const s = statusMeta(mb.status)}
  {@const a = memberActions(access, w.page.userId, mb, owners)}
  {@const d = dutyOf(mb)}
  {@const name = displayName(mb.user.name, mb.user.email)}
  <div
    role="row"
    id={rowKeyFor(mb)}
    class="group relative flex items-center gap-3 px-2 transition-colors hover:bg-muted/40 lg:grid lg:grid-cols-[minmax(0,1fr)_9rem_8rem_12rem_2.75rem] lg:gap-4"
  >
    <div role="cell" class="flex min-w-0 flex-1">
    <a
      href="?member={mb.id}"
      onclick={(e) => {
        e.preventDefault();
        openMember(mb.id);
      }}
      class="flex min-h-16 min-w-0 flex-1 items-center gap-3.5 rounded-lg py-3 outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring"
    >
      <Avatar name={name} src={cloudImage(mb.user.image, 'avatar')} size="md" />
      <span class="flex min-w-0 flex-col">
        <span class="flex items-center gap-2 truncate text-[0.9375rem] font-medium text-foreground">
          <span class="truncate">{name}</span>
          {#if a.own}<span class="text-[0.75rem] font-normal text-muted-foreground">{m.team_you()}</span>{/if}
        </span>
        {#if mb.user.email}<span class="truncate text-[0.8125rem] text-muted-foreground">{mb.user.email}</span>{/if}
        <span class="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground lg:hidden">
          {roleLabel(mb.role)}
          <span aria-hidden="true">·</span>
          <span class="inline-flex items-center gap-1.5"><span class="size-1.5 rounded-full {s.dot}" aria-hidden="true"></span>{s.label}</span>
        </span>
        {#if d}
          <span class="text-[0.8125rem] font-medium text-primary lg:hidden"
            >{m.team_member_on_duty_since({ time: clockTime(d.clockInAt, tz) })}</span
          >
        {/if}
      </span>
    </a>
    </div>
    <span role="cell" class="hidden text-[0.875rem] text-foreground lg:block">{roleLabel(mb.role)}</span>
    <span role="cell" class="hidden items-center gap-1.5 text-[0.875rem] text-foreground lg:flex">
      <span class="size-1.5 rounded-full {s.dot}" aria-hidden="true"></span>{s.label}
    </span>
    <span role="cell" class="hidden text-[0.8125rem] lg:block">
      {#if access.onDuty}
        {#if d}
          <span class="inline-flex items-center gap-1.5 font-medium text-primary tabular-nums">
            <span class="size-2 rounded-full bg-primary-ink" aria-hidden="true"></span>{m.team_member_on_duty_since({ time: clockTime(d.clockInAt, tz) })}
          </span>
        {:else if mb.status === 'active'}
          <span class="text-muted-foreground">{m.team_off()}</span>
        {/if}
      {/if}
    </span>
    <span role="cell" class="relative z-10 flex justify-end">
      {#if a.changeRole || a.editAccess || (a.suspend && !a.lastOwner) || a.reactivate || (a.remove && !a.lastOwner) || (a.leave && !a.lastOwner)}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <IconButton {...props} label={m.team_actions_for({ name })} icon="more" variant="ghost" />
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="min-w-52">
            {#if a.changeRole || a.editAccess}
              <DropdownMenu.Item onSelect={() => openMember(mb.id)}>{a.editAccess ? m.team_change_role_access() : m.team_role_change()}</DropdownMenu.Item>
            {/if}
            {#if a.suspend && !a.lastOwner}
              <DropdownMenu.Item disabled={grace} onSelect={() => (action = { kind: 'suspend', member: mb })}>{m.team_suspend()}</DropdownMenu.Item>
            {/if}
            {#if a.reactivate}
              <DropdownMenu.Item disabled={grace} onSelect={() => (action = { kind: 'reactivate', member: mb })}>{m.team_reactivate()}</DropdownMenu.Item>
            {/if}
            {#if a.remove && !a.lastOwner}
              <DropdownMenu.Separator />
              <DropdownMenu.Item class="text-destructive" disabled={grace} onSelect={() => (action = { kind: 'remove', member: mb })}>{m.team_member_remove()}</DropdownMenu.Item>
            {/if}
            {#if a.leave && !a.lastOwner}
              <DropdownMenu.Item class="text-destructive" onSelect={() => (action = { kind: 'leave', member: mb })}>{m.team_leave_business()}</DropdownMenu.Item>
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
    </span>
  </div>
{/snippet}

<MemberSheet
  {w}
  memberId={memberId}
  activeOwnerCount={owners}
  onDuty={memberId ? (members.find((mb) => mb.id === memberId) ? dutyOf(members.find((mb) => mb.id === memberId)!) : null) : null}
  onAction={(a) => (action = a)}
  onClose={() => setParams({ member: null })}
/>

<StatusDialogs
  {w}
  bind:action
  upcomingShifts={removeUpcoming}
  onDone={(kind) => {
    if (kind === 'remove') setParams({ member: null });
  }}
/>

<ConfirmDialog
  bind:open={cancelOpen}
  title={m.team_invite_cancel_title({ email: cancelTarget?.email ?? '' })}
  description={m.team_invite_cancel_desc()}
  confirmLabel={m.team_invite_cancel()}
  cancelLabel={m.team_keep_it()}
  tone="destructive"
  busy={inviteBusy !== null}
  onConfirm={cancel}
  onCancel={() => (cancelTarget = null)}
/>
