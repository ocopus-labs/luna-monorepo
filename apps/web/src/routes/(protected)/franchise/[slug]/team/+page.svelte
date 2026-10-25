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
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Avatar,
    Badge,
    Button,
    ConfirmDialog,
    DropdownMenu,
    EmptyState,
    Icon,
    IconButton,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqPlanNotice from '$lib/hq/HqPlanNotice.svelte';
  import HqRowsSkeleton from '$lib/hq/HqRowsSkeleton.svelte';
  import InviteMemberDialog from '$lib/hq/InviteMemberDialog.svelte';
  import MemberAccessDialog from '$lib/hq/MemberAccessDialog.svelte';
  import { hqWriteFailure, inviteStatusLabel, type HqWriteFailure } from '$lib/hq/admin';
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
  const uid = $props.id();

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
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_team(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_team()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader
    class="pb-0 sm:pb-0"
    title={m.hq_team_title()}
    lead={owner ? m.hq_team_lead_owner() : m.hq_team_lead_member()}
  >
    {#snippet actions()}
      {#if owner}
        <Button onclick={() => (inviteOpen = true)} data-testid="hq-invite"
          ><Icon name="user-add" /> {m.hq_team_invite()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>
  {#if coverage}<CoverageHeader {coverage} {owner} />{/if}

  {#if failure}
    {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
        >{failure.message}</Alert
      >{/if}
  {/if}

  <SectionView
    state={section}
    noun={m.hq_noun_team()}
    onRetry={() => team.refetch()}
    retrying={team.isFetching}
  >
    {#snippet loading()}<HqRowsSkeleton mark="round" />{/snippet}
    {#snippet empty()}<EmptyState align="start" icon="team" title={m.hq_team_empty()} />{/snippet}
    {#snippet data(list)}
      <ul class="flex flex-col divide-y border-y" data-testid="hq-team">
        {#each list as mb (mb.userId)}
          <li class="flex items-start gap-3 py-3 sm:items-center" data-member={mb.name}>
            <Avatar name={mb.name || '?'} src={cloudImage(mb.image, 'avatar')} size="sm" />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex flex-wrap items-center gap-2">
                <span class="truncate text-sm font-medium text-foreground">{mb.name}</span>
                {#if mb.you}<Badge tone="outline">{m.hq_team_you()}</Badge>{/if}
                {#if mb.founder}<Badge tone="primary">{m.hq_team_founder()}</Badge>{/if}
                {#if mb.status !== 'active'}<Badge tone="warning"
                    >{m.hq_team_suspended_badge()}</Badge
                  >{/if}
              </span>
              <span class="text-xs text-muted-foreground">
                {roleLabel(mb.role)}{#if mb.email}<span aria-hidden="true">&nbsp;·&nbsp;</span><span
                    data-private>{mb.email}</span
                  >{/if}
              </span>
              {#if mb.role === 'area_manager'}
                <span class="text-xs text-muted-foreground">
                  {mb.outlets.length
                    ? m.hq_team_outlets_list({ outlets: mb.outlets.map((o) => o.name).join(', ') })
                    : m.hq_team_outlets_none()}
                </span>
              {/if}
            </div>
            {#if manageable(mb)}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton
                      {...props}
                      icon="more"
                      size="sm"
                      label={m.hq_team_actions({ name: mb.name })}
                      class="text-muted-foreground"
                    />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item
                    onSelect={() => {
                      editing = mb;
                      editOpen = true;
                    }}><Icon name="permission" size={16} />{m.hq_team_edit()}</DropdownMenu.Item
                  >
                  {#if mb.status === 'active'}
                    <DropdownMenu.Item
                      onSelect={() => {
                        confirming = { member: mb, kind: 'suspend' };
                        confirmOpen = true;
                      }}><Icon name="suspend" size={16} />{m.hq_team_suspend()}</DropdownMenu.Item
                    >
                  {:else}
                    <DropdownMenu.Item
                      disabled={restoring !== null}
                      onSelect={() => void restore(mb)}
                      ><Icon name="reactivate" size={16} />{m.hq_team_restore()}</DropdownMenu.Item
                    >
                  {/if}
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    variant="destructive"
                    onSelect={() => {
                      confirming = { member: mb, kind: 'remove' };
                      confirmOpen = true;
                    }}><Icon name="trash" size={16} />{m.hq_team_remove()}</DropdownMenu.Item
                  >
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            {/if}
          </li>
        {/each}
      </ul>
    {/snippet}
  </SectionView>

  {#if owner && pending.length > 0}
    <section class="flex flex-col gap-3 border-t pt-8" aria-labelledby="{uid}-invites">
      <h2 id="{uid}-invites" class="text-base font-semibold text-foreground">
        {m.hq_team_invites_title()}
      </h2>
      <ul class="flex flex-col divide-y border-y" data-testid="hq-invites">
        {#each pending as inv (inv.id)}
          <li class="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-sm text-foreground" data-private>{inv.email}</span>
              <span class="text-xs text-muted-foreground">
                {[
                  roleLabel(inv.role),
                  ...(inv.outlets.length ? [inv.outlets.map((o) => o.name).join(', ')] : []),
                  m.hq_codes_expires({ date: formatDate(inv.expiresAt) }),
                ].join(' · ')}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <Badge tone="primary">{inviteStatusLabel(inv.status)}</Badge>
              <Button
                size="sm"
                variant="ghost"
                loading={revoking === inv.id}
                disabled={revoking !== null}
                onclick={() => revoke(inv.id)}>{m.hq_codes_revoke()}</Button
              >
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if owner}
    <InviteMemberDialog
      bind:open={inviteOpen}
      brandId={brand.id}
      {owner}
      {founder}
      outlets={outlets.data ?? []}
      onCreated={refresh}
    />
    <MemberAccessDialog
      bind:open={editOpen}
      brandId={brand.id}
      member={editing}
      {owner}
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
