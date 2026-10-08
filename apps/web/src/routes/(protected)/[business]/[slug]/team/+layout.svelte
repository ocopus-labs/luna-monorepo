<script lang="ts">
  import { teamExportPath } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, PageTabs, Skeleton, Tooltip, cn } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { publicEnv } from '$lib/env';
  import { teamPage } from '$lib/team/access';
  import InviteDialog from '$lib/team/InviteDialog.svelte';
  import { leaveQuery } from '$lib/team/schedule';
  import {
    businessToday,
    onDutyQuery,
    setTeamWorkspace,
    teamStatsQuery,
  } from '$lib/team/workspace';
  import type { LayoutProps } from './$types';

  /**
   * The Team workspace (team-brief §4, D1): one "Team" header with the
   * stats strip (MANAGER+, from `GET team/stats` + on duty, never from the
   * loaded page) and route tabs Members · Attendance · Rota · Leave. Tabs
   * hide per role and feature (Rota and Leave need `scheduling`); with one
   * tab left the bar hides. The Leave tab counts pending requests (MANAGER+).
   */
  let { data, children }: LayoutProps = $props();
  const t = $derived(teamPage(data));
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const client = browserStaffClient();

  let inviteOpen = $state(false);
  const workspace = {
    get page() {
      return t!;
    },
    client,
    today: () => businessToday(t?.timezone ?? 'Asia/Kolkata'),
    openInvite: () => {
      if (t?.access.invite && !t.access.graceReadOnly) inviteOpen = true;
    },
  };
  setTeamWorkspace(workspace);

  const stats = createQuery(() => ({ ...teamStatsQuery(workspace), enabled: !!t?.access.stats }));
  const onDuty = createQuery(() => ({ ...onDutyQuery(workspace), enabled: !!t?.access.onDuty }));
  const pendingLeave = createQuery(() => ({
    ...leaveQuery(workspace, { status: 'pending' }, !!t?.access.schedule.decideLeave),
  }));

  const base = $derived(t ? `${t.tenant}/team` : '');
  const path = $derived(page.url.pathname.replace(/\/+$/, ''));
  const onMembers = $derived(path === base);
  const tabs = $derived(
    t
      ? [
          { href: base, label: 'Members', current: onMembers },
          ...(t.access.attendance
            ? [
                {
                  href: `${base}/attendance`,
                  label: 'Attendance',
                  count: onDuty.data ? onDuty.data.count : null,
                  countLabel: 'on duty',
                  current: path === `${base}/attendance`,
                },
              ]
            : []),
          ...(t.access.schedule.rota
            ? [{ href: `${base}/schedule`, label: 'Rota', current: path === `${base}/schedule` }]
            : []),
          ...(t.access.schedule.leave
            ? [
                {
                  href: `${base}/leave`,
                  label: 'Leave',
                  count: t.access.schedule.decideLeave && pendingLeave.data ? pendingLeave.data.length || null : null,
                  countLabel: 'pending',
                  attention: true,
                  current: path === `${base}/leave`,
                },
              ]
            : []),
        ]
      : [],
  );

  const exportHref = $derived(t ? `${publicEnv().PUBLIC_API_BASE}${teamExportPath(t.businessId)}` : '');

  type Figure = { id: string; value: number | null; label: string; loading: boolean };
  const figures = $derived<Figure[]>(
    t?.access.stats
      ? [
          { id: 'total', value: stats.data?.total ?? null, label: stats.data?.total === 1 ? 'member' : 'members', loading: stats.isPending },
          { id: 'active', value: stats.data?.active ?? null, label: 'active', loading: stats.isPending },
          ...(t.access.onDuty
            ? [{ id: 'duty', value: onDuty.data?.count ?? null, label: 'on duty', loading: onDuty.isPending }]
            : []),
          ...(stats.data && stats.data.suspended > 0
            ? [{ id: 'suspended', value: stats.data.suspended, label: 'suspended', loading: false }]
            : []),
        ]
      : [],
  );

  function onKeydown(event: KeyboardEvent) {
    if (!t || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"]',
      )
    )
      return;
    if (event.key === 'i' || event.key === 'I') {
      if (onMembers && t.access.invite) {
        event.preventDefault();
        workspace.openInvite();
      }
    } else if (/^[1-9]$/.test(event.key)) {
      const tab = tabs[Number(event.key) - 1];
      if (tab) {
        event.preventDefault();
        void goto(tab.href);
      }
    }
  }
</script>

<svelte:head>
  {#if business}<title>Team · {business.name}</title>{/if}
</svelte:head>

<svelte:window onkeydown={onKeydown} />

{#if !t || !business}
  {@render children()}
{:else if !t.access.read}
  <PageHeader title="Team" />
  {#if t.access.reason === 'feature_disabled' || t.access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title="Team is turned off"
      body="An owner can turn on Team in Settings to invite people, set access and use the time clock."
      href="/{business.type}/{business.slug}/settings/features"
      action="Open Settings"
    />
  {:else if t.access.reason === 'plan'}
    <StateNotice icon="lock" title="Not on your plan" body="Your plan doesn’t include team management." href="/dashboard/billing" action="See plans" />
  {:else}
    <StateNotice icon="forbidden" title="You can’t open Team" body="Your role in {business.name} doesn’t include the team. Ask an owner if you need it." />
  {/if}
{:else}
  <div class="flex min-h-0 flex-col">
    <header class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 class="text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-foreground">Team</h1>
        {#if onMembers}
          <div class="ml-auto flex items-center gap-2">
            {#if t.access.exportCsv}
              <Button href={exportHref} variant="outline" download class="max-sm:hidden">
                <Icon name="download" size={16} />Export
              </Button>
              <Button href={exportHref} download variant="outline" size="icon" aria-label="Export the team as CSV" class="sm:hidden">
                <Icon name="download" size={16} />
              </Button>
            {/if}
            {#if t.access.invite}
              {#if t.access.graceReadOnly}
                <Button disabled><Icon name="user-add" size={16} />Invite</Button>
              {:else}
                <Button onclick={() => workspace.openInvite()} aria-keyshortcuts="I" title="Invite (I)">
                  <Icon name="user-add" size={16} />
                  <span>Invite</span>
                </Button>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
      {#if figures.length > 0}
        <div role="group" class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.8125rem] leading-5 text-muted-foreground" aria-label="Team figures">
          {#each figures as f, i (f.id)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}
            <span class="inline-flex items-center gap-1">
              {#if f.loading}
                <Skeleton class="h-4 w-5" />
              {:else if f.value === null}
                <Tooltip content="Couldn’t load this figure. Select to retry">
                  {#snippet trigger(props)}
                    <Button
                      {...props}
                      variant="link"
                      size="sm"
                      class="h-auto px-0 font-medium text-foreground"
                      aria-label="Couldn’t load this figure. Retry"
                      onclick={() => (f.id === 'duty' ? onDuty.refetch() : stats.refetch())}>—</Button
                    >
                  {/snippet}
                </Tooltip>
              {:else}
                <span class={cn('font-medium tabular-nums', f.id === 'duty' && f.value > 0 ? 'text-primary' : 'text-foreground')}>{f.value}</span>
              {/if}
              {f.label}
            </span>
          {/each}
        </div>
      {/if}
      {#if t.access.graceReadOnly}
        <p class="text-[0.8125rem] text-muted-foreground">
          Team is read-only while your plan is in its grace period. Clocking in and out still works.
          {#if t.access.ownerPath}<a href="/dashboard/billing" class="font-medium text-primary underline-offset-4 hover:underline">Renew the plan</a>{/if}
        </p>
      {/if}
      {#if tabs.length > 1}
        <div class="border-b">
          <PageTabs label="Team views" {tabs} />
        </div>
      {/if}
    </header>
    <div class={cn('min-h-0', tabs.length > 1 ? 'pt-3' : 'pt-4')}>
      {@render children()}
    </div>
  </div>
  {#if t.access.invite}
    <InviteDialog bind:open={inviteOpen} w={workspace} />
  {/if}
{/if}
