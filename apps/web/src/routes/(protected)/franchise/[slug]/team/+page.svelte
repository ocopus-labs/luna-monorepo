<script lang="ts">
  import {
    fetchBrandOutlets,
    fetchHqTeam,
    fetchMemberInvites,
    formatDate,
    hqAdminKeys,
    isBrandFounder,
    isBrandOwner,
    removeHqMember,
    revokeMemberInvite,
    toSectionState,
    updateHqMember,
    type HqMember,
    type MemberInviteRow,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Avatar,
    Button,
    Badge,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
    type RowAction,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import InviteMemberDialog from '$lib/hq/InviteMemberDialog.svelte';
  import MemberAccessDialog from '$lib/hq/MemberAccessDialog.svelte';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { hqMeta } from '$lib/hq/page';
  import { roleLabel } from '$lib/hq/format';
  import { cloudImage } from '$lib/media/image';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Team (franchise-plan §2.7, §5 "Team", RX-42). The roster comes from
   * the server already narrowed: owners see everyone with their addresses;
   * a viewer sees the active members; an area manager sees itself, the
   * owners and the area managers sharing one of its outlets, with no one
   * else's address. Owners invite (owner: founder only), change roles and
   * an area manager's outlets, suspend, restore and remove. Outlet staff
   * stay on each outlet's own Team.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const founder = $derived(!!brand && isBrandFounder(brand, data.user.id));
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const env = publicEnv();

  const team = createQuery(() => ({
    queryKey: hqAdminKeys.team(brand?.id ?? ''),
    queryFn: () => fetchHqTeam(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const invites = createQuery(() => ({
    queryKey: hqAdminKeys.invites(brand?.id ?? ''),
    queryFn: () => fetchMemberInvites(client, brand!.id),
    enabled: owner,
    gcTime: 60_000,
  }));
  const outlets = createQuery(() => ({
    queryKey: hqAdminKeys.outlets(brand?.id ?? ''),
    queryFn: () => fetchBrandOutlets(client, brand!.id),
    enabled: owner,
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(team, { isEmpty: (d) => d.length === 0 }));
  const pending = $derived((invites.data ?? []).filter((i) => i.status === 'pending'));

  let inviteOpen = $state(false);
  let editing = $state<HqMember | null>(null);
  let editOpen = $state(false);
  let confirming = $state<{ member: HqMember; kind: 'remove' | 'suspend' } | null>(null);
  let confirmOpen = $state(false);
  let busy = $state(false);
  let revoking = $state<string | null>(null);
  let failure = $state<HqWriteFailure | null>(null);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: hqAdminKeys.team(brand!.id) }),
      queryClient.invalidateQueries({ queryKey: hqAdminKeys.invites(brand!.id) }),
    ]);
  }

  /**
   * The founder and the caller's own row aren't managed here, and only the
   * founder manages other owners (the server says FOUNDING_OWNER_REQUIRED).
   */
  const manageable = (mb: HqMember) =>
    owner && !mb.you && !mb.founder && (founder || mb.role !== 'franchise_owner');
  let restoring = $state<string | null>(null);

  async function restore(mb: HqMember) {
    if (restoring) return;
    restoring = mb.userId;
    failure = null;
    try {
      await updateHqMember(client, brand!.id, mb.userId, { status: 'active' });
      toast.success(m.hq_team_restored({ name: mb.name }));
      await refresh();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      restoring = null;
    }
  }

  async function confirm() {
    if (!confirming || !brand) return;
    const { member, kind } = confirming;
    busy = true;
    failure = null;
    try {
      if (kind === 'remove') {
        await removeHqMember(client, brand.id, member.userId);
        toast.success(m.hq_team_removed({ name: member.name }));
      } else {
        await updateHqMember(client, brand.id, member.userId, { status: 'inactive' });
        toast.success(m.hq_team_suspended({ name: member.name }));
      }
      confirmOpen = false;
      confirming = null;
      await refresh();
    } catch (e) {
      failure = hqWriteFailure(e);
      confirmOpen = false;
    } finally {
      busy = false;
    }
  }

  async function revoke(id: string) {
    revoking = id;
    failure = null;
    try {
      await revokeMemberInvite(client, brand!.id, id);
      toast.success(m.hq_team_invite_revoked());
      await refresh();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      revoking = null;
    }
  }

  const writable = $derived(coverage?.writable ?? false);

  /** Exceptions on the row only: you, the founder, a suspended member. */
  function tags(mb: HqMember): string | null {
    return (
      [
        mb.you ? m.hq_team_you() : null,
        mb.founder ? m.hq_team_founder() : null,
        mb.status !== 'active' ? m.hq_team_suspended_badge() : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  }

  function memberActions(mb: HqMember): RowAction[] {
    if (!manageable(mb)) return [];
    return [
      {
        label: m.hq_team_edit(),
        icon: 'permission',
        onSelect: () => {
          editing = mb;
          editOpen = true;
        },
      },
      mb.status === 'active'
        ? {
            label: m.hq_team_suspend(),
            icon: 'suspend',
            onSelect: () => {
              confirming = { member: mb, kind: 'suspend' };
              confirmOpen = true;
            },
          }
        : {
            label: m.hq_team_restore(),
            icon: 'reactivate',
            onSelect: () => void restore(mb),
          },
      {
        label: m.hq_team_remove(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: true,
        onSelect: () => {
          confirming = { member: mb, kind: 'remove' };
          confirmOpen = true;
        },
      },
    ];
  }

  const memberColumns = $derived<ColumnDef<HqMember>[]>([
    {
      id: 'name',
      accessorFn: (mb) => mb.name,
      header: m.hq_team_col_member(),
      meta: { primary: true, label: m.hq_team_col_member() },
      cell: ({ row }) => renderSnippet(memberCell, row.original),
    },
    textColumn<HqMember>({
      id: 'role',
      header: m.hq_team_col_role(),
      value: (mb) => roleLabel(mb.role),
      sub: (mb) =>
        mb.role === 'area_manager'
          ? mb.outlets.length
            ? m.hq_team_outlets_list({ outlets: mb.outlets.map((o) => o.name).join(', ') })
            : m.hq_team_outlets_none()
          : null,
    }),
    actionsColumn<HqMember>({ label: (mb) => mb.name, actions: memberActions }),
  ]);
  const members = createDataTable<HqMember>({
    get data() {
      return team.data ?? [];
    },
    get columns() {
      return memberColumns;
    },
    getRowId: (mb) => mb.userId,
  });

  const inviteColumns = $derived<ColumnDef<MemberInviteRow>[]>([
    {
      id: 'email',
      accessorFn: (inv) => inv.email,
      header: m.hq_team_col_invite(),
      meta: { primary: true, label: m.hq_team_col_invite() },
      cell: ({ row }) => renderSnippet(inviteCell, row.original),
    },
    textColumn<MemberInviteRow>({
      id: 'expires',
      header: m.hq_team_col_expires(),
      value: (inv) => formatDate(inv.expiresAt),
    }),
    actionsColumn<MemberInviteRow>({
      label: (inv) => inv.email,
      actions: (inv) =>
        revoking === null
          ? [
              {
                label: m.hq_codes_revoke(),
                icon: 'close',
                variant: 'destructive',
                onSelect: () => void revoke(inv.id),
              },
            ]
          : [],
    }),
  ]);
  const inviteTable = createDataTable<MemberInviteRow>({
    get data() {
      return pending;
    },
    get columns() {
      return inviteColumns;
    },
    getRowId: (inv) => inv.id,
  });
</script>

{#snippet memberCell(mb: HqMember)}
  <span class="flex min-w-0 items-center gap-3">
    <Avatar name={mb.name || '?'} src={cloudImage(mb.image, 'avatar')} size="sm" />
    <!-- Not `Cell`: the address is marked private for session replay. -->
    <span class="flex min-w-0 flex-col gap-0.5">
      <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span class="truncate text-sm font-medium text-foreground">{mb.name}</span>
        {#if tags(mb)}<Badge tone="neutral" class="h-5 px-2">{tags(mb)}</Badge>{/if}
      </span>
      {#if mb.email}<span class="truncate text-xs text-muted-foreground" data-private
          >{mb.email}</span
        >{/if}
    </span>
  </span>
{/snippet}

{#snippet inviteCell(inv: MemberInviteRow)}
  <span class="flex min-w-0 flex-col">
    <span class="truncate text-sm text-foreground" data-private>{inv.email}</span>
    <span class="truncate text-xs text-muted-foreground"
      >{[
        roleLabel(inv.role),
        ...(inv.outlets.length ? [inv.outlets.map((o) => o.name).join(', ')] : []),
      ].join(' · ')}</span
    >
  </span>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_team(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_team()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.hq_team_title()}
      description={owner ? m.hq_team_lead_owner() : m.hq_team_lead_member()}
    >
      {#snippet meta()}
        {#each hqMeta(coverage) as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
      {/snippet}
      {#snippet actions()}
        {#if owner && writable}
          <Button onclick={() => (inviteOpen = true)} data-testid="hq-invite"
            ><Icon name="user-add" /> {m.hq_team_invite()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if failure}
      {#if failure.plan}
        <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
      {:else}
        <Alert tone="destructive">{failure.message}</Alert>
      {/if}
    {:else if owner && coverage && !writable}
      <PageEmpty kind="locked" {...hqLocked(owner, 'readonly')} />
    {/if}

    <SectionView
      state={section}
      noun={m.hq_noun_team()}
      onRetry={() => team.refetch()}
      retrying={team.isFetching}
    >
      {#snippet loading()}<TableSkeleton
          label={m.hq_team_list_label()}
          columns={[{ label: m.hq_team_col_member() }, { label: m.hq_team_col_role() }, {}]}
          rows={4}
        />{/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="team"
          title={m.hq_team_empty()}
          description={m.hq_team_first_run()}
        />
      {/snippet}
      {#snippet data()}
        <div data-testid="hq-team">
          <DataTable model={members} label={m.hq_team_list_label()} stickyFirstColumn />
        </div>
      {/snippet}
    </SectionView>

    {#if owner && pending.length > 0}
      <Section title={m.hq_team_invites_title()} count={pending.length}>
        <div data-testid="hq-invites">
          <DataTable model={inviteTable} label={m.hq_team_invites_title()} stickyFirstColumn />
        </div>
      </Section>
    {/if}
  </div>

  {#if owner}
    <InviteMemberDialog
      bind:open={inviteOpen}
      brandId={brand.id}
      {founder}
      outlets={outlets.data ?? []}
      onCreated={refresh}
    />
    <MemberAccessDialog
      bind:open={editOpen}
      brandId={brand.id}
      member={editing}
      {founder}
      outlets={outlets.data ?? []}
      onSaved={refresh}
    />
  {/if}

  <ConfirmDialog
    bind:open={confirmOpen}
    tone="destructive"
    title={confirming?.kind === 'remove'
      ? m.hq_team_remove_title({ name: confirming?.member.name ?? '' })
      : m.hq_team_suspend_title({ name: confirming?.member.name ?? '' })}
    description={confirming?.kind === 'remove' ? m.hq_team_remove_body() : m.hq_team_suspend_body()}
    confirmLabel={confirming?.kind === 'remove' ? m.hq_team_remove() : m.hq_team_suspend()}
    {busy}
    onConfirm={confirm}
    onCancel={() => (confirming = null)}
  />
{/if}
