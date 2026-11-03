<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    cancelInvitation,
    daysUntil,
    formatDate,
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
    DataTable,
    ErrorState,
    FilterBar,
    Icon,
    Input,
    PageEmpty,
    SegmentedControl,
    Select,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
    type RowAction,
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
   * Members (team-brief §5.1, List archetype): the shared DataTable of
   * people — avatar, name and address, role, and for managers "On duty since
   * 09:05" only for whoever is on duty (exceptions only, never "Off" on every
   * row). Status is a tag only when it isn't active. Search and the status
   * filter sit in the FilterBar; Pending invites are the same table frame.
   * Selecting a row opens the member sheet (`?member=`); row actions are the
   * 40 px row menu.
   */
  const w = getTeamWorkspace();
  const queryClient = useQueryClient();
  const access = $derived(w.page.access);
  const tz = $derived(w.page.timezone);

  const team = createQuery(() => teamListQuery(w));
  const onDuty = createQuery(() => onDutyQuery(w));
  const invites = createQuery(() => invitationsQuery(w));

  const params = $derived(page.url.searchParams);
  const view = $derived(
    params.get('view') === 'invites' && access.invitations ? 'invites' : 'members',
  );
  const statusFilter = $derived(params.get('status') ?? 'all');
  const memberId = $derived(params.get('member'));
  let q = $state(page.url.searchParams.get('q') ?? '');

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

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    q = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setParams({ q: value.trim() || null }), 250);
  }

  const members = $derived(team.data?.members ?? []);
  const owners = $derived(activeOwners(members));
  const duty = $derived(
    new Map((onDuty.data?.shifts ?? []).map((s) => [s.businessUserId ?? s.userId, s])),
  );
  const dutyOf = (mb: TeamMember): OnDutyEntry | null =>
    duty.get(mb.id) ?? duty.get(mb.userId) ?? null;

  const needle = $derived(q.trim().toLowerCase());
  const filtered = $derived(
    members.filter((mb) => {
      if (statusFilter === 'active' && mb.status !== 'active') return false;
      if (statusFilter === 'suspended' && mb.status !== 'suspended') return false;
      if (!needle) return true;
      return (
        (mb.user.name ?? '').toLowerCase().includes(needle) ||
        (mb.user.email ?? '').toLowerCase().includes(needle)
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
      ? [
          {
            value: 'invites',
            label: m.team_pending_invites(),
            count: invites.data ? pending.length : null,
          },
        ]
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
  const upcoming = createQuery(() =>
    rosterQuery(w, upcomingRange(w.today()), action?.kind === 'remove'),
  );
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

  // ── Tables (archetypes §4): one value + one sub-line, exceptions only ──
  function rowActionsOf(mb: TeamMember): RowAction[] {
    const a = memberActions(access, w.page.userId, mb, owners);
    const out: RowAction[] = [];
    if (a.changeRole || a.editAccess)
      out.push({
        label: a.editAccess ? m.team_change_role_access() : m.team_role_change(),
        icon: 'permission',
        onSelect: () => openMember(mb.id),
      });
    if (a.suspend && !a.lastOwner && !grace)
      out.push({
        label: m.team_suspend(),
        icon: 'suspend',
        onSelect: () => (action = { kind: 'suspend', member: mb }),
      });
    if (a.reactivate && !grace)
      out.push({
        label: m.team_reactivate(),
        icon: 'reactivate',
        onSelect: () => (action = { kind: 'reactivate', member: mb }),
      });
    if (a.remove && !a.lastOwner && !grace)
      out.push({
        label: m.team_member_remove(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: out.length > 0,
        onSelect: () => (action = { kind: 'remove', member: mb }),
      });
    if (a.leave && !a.lastOwner)
      out.push({
        label: m.team_leave_business(),
        variant: 'destructive',
        separatorBefore: out.length > 0 && !out.some((x) => x.variant === 'destructive'),
        onSelect: () => (action = { kind: 'leave', member: mb }),
      });
    return out;
  }

  const memberColumns = $derived<ColumnDef<TeamMember>[]>([
    {
      id: 'name',
      accessorFn: (mb) => displayName(mb.user.name, mb.user.email),
      header: m.common_name(),
      meta: { primary: true, label: m.common_name() },
      cell: ({ row }) => renderSnippet(memberCell, row.original),
    },
    textColumn<TeamMember>({
      id: 'role',
      header: m.team_invite_role(),
      value: (mb) => roleLabel(mb.role),
      sub: (mb) => ((mb.permissions?.length ?? 0) > 0 ? m.team_custom_access() : null),
    }),
    // Only when someone is on duty: a column of blanks is a dead column.
    ...(access.onDuty && duty.size > 0
      ? [
          {
            id: 'today',
            accessorFn: (mb: TeamMember) => dutyOf(mb)?.clockInAt ?? '',
            header: m.common_today(),
            meta: { label: m.common_today() },
            cell: ({ row }) => renderSnippet(todayCell, row.original),
          } satisfies ColumnDef<TeamMember>,
        ]
      : []),
    actionsColumn<TeamMember>({
      label: (mb) => displayName(mb.user.name, mb.user.email),
      actions: rowActionsOf,
    }),
  ]);
  const memberTable = createDataTable<TeamMember>({
    get data() {
      return filtered;
    },
    get columns() {
      return memberColumns;
    },
    getRowId: (mb) => mb.id,
  });

  const inviteColumns = $derived<ColumnDef<TeamInvitation>[]>([
    {
      id: 'email',
      accessorFn: (inv) => inv.email,
      header: m.team_pending_invitations(),
      meta: { primary: true, label: m.team_pending_invitations() },
      cell: ({ row }) => renderSnippet(inviteCell, row.original),
    },
    textColumn<TeamInvitation>({
      id: 'expires',
      header: m.team_invite_expires_col(),
      value: (inv) =>
        inv.status === 'expired'
          ? m.team_invite_expired()
          : m.team_invite_expires_in({ count: daysUntil(inv.expiresAt) }),
      sub: (inv) => formatDate(inv.expiresAt),
    }),
    actionsColumn<TeamInvitation>({
      label: (inv) => inv.email,
      actions: (inv) =>
        grace || inviteBusy !== null
          ? []
          : [
              { label: m.team_invite_resend(), icon: 'send', onSelect: () => void resend(inv) },
              {
                label: m.team_invite_cancel(),
                icon: 'close',
                variant: 'destructive',
                separatorBefore: true,
                onSelect: () => (cancelTarget = inv),
              },
            ],
    }),
  ]);
  const inviteTable = createDataTable<TeamInvitation>({
    get data() {
      return pending;
    },
    get columns() {
      return inviteColumns;
    },
    getRowId: (inv) => inv.id,
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet memberCell(mb: TeamMember)}
  {@const st = statusMeta(mb.status)}
  {@const name = displayName(mb.user.name, mb.user.email)}
  <a
    href="?member={mb.id}"
    onclick={(e) => {
      e.preventDefault();
      openMember(mb.id);
    }}
    id={rowKeyFor(mb)}
    class="flex min-h-11 min-w-0 items-center gap-3 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring"
  >
    <Avatar {name} src={cloudImage(mb.user.image, 'avatar')} size="sm" />
    <!-- Not `Cell`: the address is marked private for session replay. -->
    <span class="flex min-w-0 flex-col gap-0.5">
      <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <!-- A member without a name falls back to the address: keep it out of replays. -->
        <span
          class="truncate text-sm font-medium text-foreground"
          data-private={mb.user.name ? undefined : ''}>{name}</span
        >
        {#if mb.userId === w.page.userId}<span class="text-xs font-normal text-muted-foreground"
            >{m.team_you()}</span
          >{/if}
        {#if mb.status !== 'active'}<Badge tone="warning" class="h-5 px-2">{st.label}</Badge>{/if}
      </span>
      {#if mb.user.email}<span class="truncate text-xs text-muted-foreground" data-private
          >{mb.user.email}</span
        >{/if}
    </span>
  </a>
{/snippet}

{#snippet todayCell(mb: TeamMember)}
  {@const d = dutyOf(mb)}
  {#if d}
    <span
      class="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap text-primary tabular-nums"
    >
      <span class="size-2 rounded-full bg-primary-ink" aria-hidden="true"
      ></span>{m.team_member_on_duty_since({ time: clockTime(d.clockInAt, tz) })}
    </span>
  {/if}
{/snippet}

{#snippet inviteCell(inv: TeamInvitation)}
  <span class="flex min-w-0 flex-col gap-0.5">
    <span class="flex min-w-0 flex-wrap items-center gap-x-2">
      <span class="truncate text-sm font-medium text-foreground" data-private>{inv.email}</span>
      {#if inv.permissions.length > 0}<Badge tone="neutral" class="h-5 px-2"
          >{m.team_custom_access()}</Badge
        >{/if}
    </span>
    <span class="truncate text-xs text-muted-foreground"
      >{roleLabel(inv.role)} · {invitedAgo(inv.sentAt, inv.invitedBy?.name)}</span
    >
  </span>
{/snippet}

<div class="flex flex-col gap-6">
  <FilterBar>
    {#snippet search()}
      {#if view === 'members'}
        <div class="relative w-full md:w-80">
          <Icon
            name="search"
            size={16}
            class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground"
          />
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
    {/snippet}
    {#snippet filters()}
      <!-- Chips from lg; a select below, so counts never squeeze into labels. -->
      <SegmentedControl
        value={segment}
        options={segments}
        onValueChange={onSegment}
        aria-label={m.team_show()}
        class="max-lg:hidden"
      />
      <Select
        value={segment}
        options={segments.map((o) => ({
          value: o.value,
          label:
            o.count === null || o.count === undefined
              ? o.label
              : m.team_segment_count({ label: o.label, count: o.count }),
        }))}
        onValueChange={onSegment}
        aria-label={m.team_show()}
        class="w-full md:w-56 lg:hidden"
      />
    {/snippet}
  </FilterBar>

  {#if view === 'invites'}
    <!-- Pending invites (BE-TEAM-06): resend issues a new link; cancel kills it. -->
    {#if invites.isPending}
      <TableSkeleton
        label={m.team_invites_loading()}
        columns={[
          { label: m.team_pending_invitations() },
          { label: m.team_invite_expires_col() },
          {},
        ]}
        rows={3}
      />
    {:else if invites.isError && !invites.data}
      <ErrorState
        title={m.team_invites_error()}
        message={invites.error.message}
        onRetry={() => invites.refetch()}
        class="items-start text-left"
      />
    {:else if pending.length === 0}
      <PageEmpty
        kind="first-run"
        icon="invite"
        title={m.team_invites_empty_title()}
        description={m.team_invites_empty_body()}
        action={access.invite && !grace
          ? { label: m.team_invite(), icon: 'user-add', onclick: () => w.openInvite() }
          : null}
      />
    {:else}
      <DataTable model={inviteTable} label={m.team_pending_invitations()} stickyFirstColumn />
    {/if}
  {:else if team.isPending}
    <TableSkeleton
      label={m.team_loading()}
      columns={[
        { label: m.common_name() },
        { label: m.team_invite_role() },

        {},
      ]}
      rows={8}
    />
  {:else if team.isError && !team.data}
    <ErrorState
      title={m.team_load_error()}
      message={team.error.message}
      onRetry={() => team.refetch()}
      retrying={team.isFetching}
      class="items-start text-left"
    />
  {:else if members.length <= 1 && !needle && statusFilter === 'all'}
    <PageEmpty
      kind="first-run"
      icon="team"
      title={m.team_empty_title()}
      description={access.invite ? m.team_empty_body_invite() : m.team_empty_body()}
      action={access.invite && !grace
        ? { label: m.team_invite_someone(), icon: 'user-add', onclick: () => w.openInvite() }
        : null}
    />
    {#if members[0]}
      <DataTable model={memberTable} label={m.team_members_aria()} stickyFirstColumn />
    {/if}
  {:else if filtered.length === 0}
    <PageEmpty
      kind="filtered"
      title={m.team_no_match_title()}
      description={needle ? m.team_no_match_name({ q: q.trim() }) : m.team_no_match_status()}
      onClear={() => {
        q = '';
        setParams({ q: null, status: null });
      }}
    />
  {:else}
    <DataTable model={memberTable} label={m.team_members_aria()} stickyFirstColumn />
    {#if team.isError}
      <p class="text-[0.8125rem] text-muted-foreground">
        {m.team_refresh_error()}
        <Button variant="link" class="h-auto p-0" onclick={() => team.refetch()}
          >{m.common_retry()}</Button
        >
      </p>
    {/if}
  {/if}
</div>

<MemberSheet
  {w}
  {memberId}
  activeOwnerCount={owners}
  onDuty={memberId
    ? members.find((mb) => mb.id === memberId)
      ? dutyOf(members.find((mb) => mb.id === memberId)!)
      : null
    : null}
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
