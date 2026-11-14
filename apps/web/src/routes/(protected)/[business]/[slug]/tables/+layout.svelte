<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { formatDateKey, timeZoneLabel, type WaitlistEntryView } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { tablesKeys } from '@ocopus/client-core';
  import { ConnectionIndicator, PageEmpty, PageHeader, PageTabs } from '@ocopus/ui';
  import { page } from '$app/state';
  import OfflineBanner from '$lib/offline/OfflineBanner.svelte';
  import WaitingOrdersChip from '$lib/orders/WaitingOrdersChip.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tablesPage } from '$lib/tables/access';
  import { useFloorLive, useWaitlistLive } from '$lib/tables/live.svelte';
  import {
    businessToday,
    refreshFloor,
    reservationStatsQuery,
    setTablesWorkspace,
    tableStatsQuery,
    waitlistQuery,
  } from '$lib/tables/workspace';
  import type { LayoutProps } from './$types';

  /**
   * The Tables workspace (tables-brief §3): one header with the route tabs
   * Floor · Reservations · Waitlist and their counts, the live indicator for
   * the tab's room, and the gate. Tabs hide per TBL-FR-01/-02; with one tab
   * left the bar hides. The layout holds both rooms so every tab (and the
   * host rail) is live, and shares them through context.
   */
  let { data, children }: LayoutProps = $props();
  const t = $derived(tablesPage(data));
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const floor = useFloorLive(
    () => (t?.access.read ? t.businessId : null),
    () => t && refreshFloor(queryClient, t.businessId),
  );
  const queue = useWaitlistLive(
    () => (t?.access.waitlist.read ? t.businessId : null),
    (q: WaitlistEntryView[]) => t && queryClient.setQueryData(tablesKeys.waitlist(t.businessId), q),
    () => t && queryClient.invalidateQueries({ queryKey: tablesKeys.waitlist(t.businessId) }),
  );

  const workspace = {
    get page() {
      return t!;
    },
    client,
    floor,
    queue,
    queryClient,
    today: () => businessToday(t?.timezone ?? 'Asia/Kolkata'),
  };
  setTablesWorkspace(workspace);

  const stats = createQuery(() => ({ ...tableStatsQuery(workspace), enabled: !!t?.access.read }));
  const resStats = createQuery(() => ({
    ...reservationStatsQuery(workspace),
    enabled: !!t?.access.reservations.read,
  }));
  const waitlist = createQuery(() => ({
    ...waitlistQuery(workspace),
    enabled: !!t?.access.waitlist.read,
  }));

  const base = $derived(t ? `${t.tenant}/tables` : '');
  const path = $derived(page.url.pathname.replace(/\/+$/, ''));
  const views = $derived(
    t
      ? [
          {
            href: `${base}/layout`,
            label: m.tables_tab_floor(),
            count: stats.data ? stats.data.available : null,
            countLabel: m.tables_tab_free(),
            current: path === `${base}/layout` || path.startsWith(`${base}/qr`),
          },
          ...(t.access.reservations.read
            ? [
                {
                  href: `${base}/reservations`,
                  label: m.tables_tab_reservations(),
                  count: resStats.data ? resStats.data.today : null,
                  countLabel: m.tables_tab_today(),
                  current: path === `${base}/reservations`,
                },
              ]
            : []),
          ...(t.access.waitlist.read
            ? [
                {
                  href: `${base}/waitlist`,
                  label: m.tables_waitlist(),
                  count: waitlist.data ? waitlist.data.length : null,
                  current: path === `${base}/waitlist`,
                },
              ]
            : []),
        ]
      : [],
  );
  const onWaitlist = $derived(path === `${base}/waitlist`);
  const onReservations = $derived(path === `${base}/reservations`);
  const indicator = $derived(onWaitlist ? queue.indicator : floor.indicator);
  const bare = $derived(data.shellFocus === true);
  const today = $derived(t ? formatDateKey(businessToday(t.timezone)) : '');
</script>

<svelte:head>
  {#if business}<title>{m.nav_tables()} · {business.name}</title>{/if}
</svelte:head>

{#if !t || !business}
  {@render children()}
{:else if !t.access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.nav_tables()} />
    {#if t.access.reason === 'feature_disabled' || t.access.reason === 'feature_unavailable_for_type'}
      <PageEmpty
        kind="locked"
        title={m.tables_gate_off_title()}
        description={m.tables_gate_off_body()}
        action={{
          label: m.tables_gate_open_settings(),
          href: `/${business.type}/${business.slug}/settings`,
        }}
      />
    {:else if t.access.reason === 'plan'}
      <PageEmpty
        kind="locked"
        title={m.tables_gate_plan_title()}
        description={m.tables_gate_plan_body()}
        action={{ label: m.tables_gate_see_plans(), href: '/dashboard/billing' }}
      />
    {:else}
      <PageEmpty
        kind="restricted"
        title={m.tables_gate_role_title()}
        description={m.tables_gate_role_body({ business: business.name })}
      />
    {/if}
  </div>
{:else if bare}
  <!-- The full-screen host view hides the shell's banners (READ-08). -->
  <OfflineBanner touch />
  {@render children()}
{:else}
  <div class="flex min-h-0 min-w-0 flex-col">
    <PageHeader title={m.nav_tables()}>
      {#snippet meta()}{today} · {timeZoneLabel(t.timezone)}{/snippet}
      {#snippet actions()}
        <WaitingOrdersChip tenant={t.tenant} />
        {#if !onReservations}
          <ConnectionIndicator state={indicator} pollSeconds={onWaitlist ? 15 : 30} />
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if views.length > 1}
          <div class="min-w-0 border-b">
            <PageTabs label={m.tables_tab_views()} tabs={views} />
          </div>
        {/if}
      {/snippet}
    </PageHeader>
    <div class="min-h-0 pt-4">
      {@render children()}
    </div>
  </div>
{/if}
