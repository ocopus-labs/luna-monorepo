<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
          { href: base, label: m.team_tab_members(), current: onMembers },
          ...(t.access.attendance
            ? [
                {
                  href: `${base}/attendance`,
                  label: m.team_member_attendance(),
                  count: onDuty.data ? onDuty.data.count : null,
                  countLabel: m.team_fig_on_duty(),
                  current: path === `${base}/attendance`,
                },
              ]
            : []),
          ...(t.access.schedule.rota
            ? [
                {
                  href: `${base}/schedule`,
                  label: m.team_tab_rota(),
                  current: path === `${base}/schedule`,
                },
              ]
            : []),
          ...(t.access.schedule.leave
            ? [
                {
                  href: `${base}/leave`,
                  label: m.team_tab_leave(),
                  count: t.access.schedule.decideLeave && pendingLeave.data ? pendingLeave.data.length || null : null,
                  countLabel: m.team_fig_pending(),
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
          { id: 'total', value: stats.data?.total ?? null, label: m.team_fig_members({ count: stats.data?.total ?? 0 }), loading: stats.isPending },
          { id: 'active', value: stats.data?.active ?? null, label: m.team_fig_active(), loading: stats.isPending },
          ...(t.access.onDuty
            ? [{ id: 'duty', value: onDuty.data?.count ?? null, label: m.team_fig_on_duty(), loading: onDuty.isPending }]
            : []),
          ...(stats.data && stats.data.suspended > 0
            ? [{ id: 'suspended', value: stats.data.suspended, label: m.team_fig_suspended(), loading: false }]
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
  {#if business}<title>{m.team_page_title({ business: business.name })}</title>{/if}
</svelte:head>

<svelte:window onkeydown={onKeydown} />

{#if !t || !business}
  {@render children()}
{:else if !t.access.read}
  <PageHeader title={m.nav_team()} />
  {#if t.access.reason === 'feature_disabled' || t.access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title={m.team_off_title()}
      body={m.team_off_body()}
      href="/{business.type}/{business.slug}/settings/features"
      action={m.section_open_settings()}
    />
  {:else if t.access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.team_plan_title()}
      body={m.team_plan_body()}
      href="/dashboard/billing"
      action={m.section_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.team_forbidden_title()}
      body={m.team_forbidden_body({ business: business.name })}
    />
  {/if}
{:else}
  <div class="flex min-h-0 flex-col">
    <header class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 class="text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-foreground">{m.nav_team()}</h1>
        {#if onMembers}
          <div class="ml-auto flex items-center gap-2">
            {#if t.access.exportCsv}
              <Button href={exportHref} variant="outline" download class="max-sm:hidden">
                <Icon name="download" size={16} />{m.team_export()}
              </Button>
              <Button href={exportHref} download variant="outline" size="icon" aria-label={m.team_export_csv()} class="sm:hidden">
                <Icon name="download" size={16} />
              </Button>
            {/if}
            {#if t.access.invite}
              {#if t.access.graceReadOnly}
                <Button disabled><Icon name="user-add" size={16} />{m.team_invite()}</Button>
              {:else}
                <Button onclick={() => workspace.openInvite()} aria-keyshortcuts="I" title={m.team_invite_shortcut()}>
                  <Icon name="user-add" size={16} />
                  <span>{m.team_invite()}</span>
                </Button>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
      {#if figures.length > 0}
        <div role="group" class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.8125rem] leading-5 text-muted-foreground" aria-label={m.team_figures()}>
          {#each figures as f, i (f.id)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}
            <span class="inline-flex items-center gap-1">
              {#if f.loading}
                <Skeleton class="h-4 w-5" />
              {:else if f.value === null}
                <Tooltip content={m.team_figure_error_tip()}>
                  {#snippet trigger(props)}
                    <Button
                      {...props}
                      variant="link"
                      size="sm"
                      class="h-auto px-0 font-medium text-foreground"
                      aria-label={m.team_figure_error_aria()}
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
          {m.team_grace()}
          {#if t.access.ownerPath}<a href="/dashboard/billing" class="font-medium text-primary underline-offset-4 hover:underline">{m.team_renew_plan()}</a>{/if}
        </p>
      {/if}
      {#if tabs.length > 1}
        <div class="border-b">
          <PageTabs label={m.team_views()} {tabs} />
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
