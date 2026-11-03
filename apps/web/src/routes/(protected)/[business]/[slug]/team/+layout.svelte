<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { teamExportPath } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, PageEmpty, PageHeader, PageTabs, Skeleton, countText } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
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
  const tabList = $derived(
    t
      ? [
          { href: base, label: m.team_tab_members(), current: onMembers },
          ...(t.access.attendance
            ? [
                {
                  href: `${base}/attendance`,
                  label: m.team_member_attendance(),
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

  /**
   * The header's meta line (MANAGER+, from `GET team/stats` + on duty): one
   * sentence of plain counts ("12 members · 10 active · 3 on duty"), said
   * once here, never as chips or a second strip on the tab.
   */
  const metaParts = $derived.by<string[]>(() => {
    if (!t?.access.stats || !stats.data) return [];
    const d = stats.data;
    return [
      `${countText(d.total)} ${m.team_fig_members({ count: d.total })}`,
      `${countText(d.active)} ${m.team_fig_active()}`,
      ...(t.access.onDuty && onDuty.data
        ? [
            onDuty.data.count > 0
              ? `${countText(onDuty.data.count)} ${m.team_fig_on_duty()}`
              : m.team_nobody_on_duty(),
          ]
        : []),
      ...(d.suspended > 0 ? [`${countText(d.suspended)} ${m.team_fig_suspended()}`] : []),
    ];
  });
  const metaFailed = $derived(
    !!t?.access.stats && (stats.isError || (!!t.access.onDuty && onDuty.isError)),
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
      const tab = tabList[Number(event.key) - 1];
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
  <div class="flex flex-col gap-8">
    <PageHeader title={m.nav_team()} />
    {#if t.access.reason === 'feature_disabled' || t.access.reason === 'feature_unavailable_for_type'}
      <PageEmpty
        kind="locked"
        icon="team"
        title={m.team_off_title()}
        description={m.team_off_body()}
        action={{
          label: m.section_open_settings(),
          href: `/${business.type}/${business.slug}/settings/features`,
        }}
      />
    {:else if t.access.reason === 'plan'}
      <PageEmpty
        kind="locked"
        title={m.team_plan_title()}
        description={m.team_plan_body()}
        action={{ label: m.section_see_plans(), href: '/dashboard/billing' }}
      />
    {:else}
      <PageEmpty
        kind="restricted"
        title={m.team_forbidden_title()}
        description={m.team_forbidden_body({ business: business.name })}
      />
    {/if}
  </div>
{:else}
  <div class="flex min-h-0 flex-col gap-6">
    <PageHeader title={m.nav_team()}>
      {#snippet meta()}
        {#if t.access.stats && (stats.isPending || (t.access.onDuty && onDuty.isPending))}
          <Skeleton class="h-4 w-56" />
        {:else if metaFailed}
          <span>{m.team_figure_error_tip()}</span>
          <Button
            variant="link"
            size="sm"
            class="h-auto px-0 after:-inset-y-3"
            onclick={() => {
              void stats.refetch();
              void onDuty.refetch();
            }}>{m.common_retry()}</Button
          >
        {:else}
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span class="tabular-nums">{part}</span>
          {/each}
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if onMembers}
          {#if t.access.exportCsv}
            <Button href={exportHref} variant="outline" download aria-label={m.team_export_csv()}>
              <Icon name="download" size={16} /><span class="max-sm:sr-only">{m.team_export()}</span>
            </Button>
          {/if}
          {#if t.access.invite}
            {#if t.access.graceReadOnly}
              <Button disabled><Icon name="user-add" size={16} />{m.team_invite()}</Button>
            {:else}
              <Button
                onclick={() => workspace.openInvite()}
                aria-keyshortcuts="I"
                title={m.team_invite_shortcut()}
              >
                <Icon name="user-add" size={16} />
                <span>{m.team_invite()}</span>
              </Button>
            {/if}
          {/if}
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if tabList.length > 1}
          <div class="border-b">
            <PageTabs label={m.team_views()} tabs={tabList} />
          </div>
        {/if}
      {/snippet}
    </PageHeader>
    {#if t.access.graceReadOnly}
      <p class="-mt-2 text-[0.8125rem] text-muted-foreground">
        {m.team_grace()}
        {#if t.access.ownerPath}<a
            href="/dashboard/billing"
            class="font-medium text-primary underline-offset-4 hover:underline"
            >{m.team_renew_plan()}</a
          >{/if}
      </p>
    {/if}
    <div class="min-h-0">
      {@render children()}
    </div>
  </div>
  {#if t.access.invite}
    <InviteDialog bind:open={inviteOpen} w={workspace} />
  {/if}
{/if}
