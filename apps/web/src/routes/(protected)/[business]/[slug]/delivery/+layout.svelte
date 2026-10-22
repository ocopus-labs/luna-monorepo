<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { driverStats } from '@ocopus/client-core';
  import { isTerminalDeliveryStatus } from '@ocopus/domain/browser';
  import { Alert, Button, ConnectionIndicator, PageTabs } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { deliveryPage } from '$lib/delivery/access';
  import { useDeliveryLive } from '$lib/delivery/live.svelte';
  import {
    boardQuery,
    driversQuery,
    refreshBoard,
    setDeliveryWorkspace,
  } from '$lib/delivery/workspace';
  import type { LayoutProps } from './$types';

  /**
   * The Delivery workspace (delivery-brief §2): one header with the route
   * tabs Board · Drivers · Zones and their live counts (active deliveries,
   * drivers available now), the live indicator and the gate. The layout
   * holds the business room so the Board count stays live on every tab.
   * Feature off, plan or role (ACCOUNTANT) render their state here without
   * a request.
   */
  let { data, children }: LayoutProps = $props();
  const d = $derived(deliveryPage(data));
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const live = useDeliveryLive(
    () => (d?.access.read ? d.businessId : null),
    () => d && refreshBoard(queryClient, d.businessId),
  );

  const workspace = {
    get page() {
      return d!;
    },
    client,
    live,
    queryClient,
  };
  setDeliveryWorkspace(workspace);

  const board = createQuery(() => ({ ...boardQuery(workspace), enabled: !!d?.access.read }));
  const drivers = createQuery(() => ({ ...driversQuery(workspace), enabled: !!d?.access.drivers.read }));

  const base = $derived(d ? `${d.tenant}/delivery` : '');
  const path = $derived(page.url.pathname.replace(/\/+$/, ''));
  const activeCount = $derived(
    board.data ? board.data.deliveries.filter((x) => !isTerminalDeliveryStatus(x.status)).length : null,
  );
  const tabs = $derived(
    d
      ? [
          {
            href: `${base}/active`,
            label: m.dlv_tab_board(),
            count: activeCount,
            countLabel: m.dlv_tab_active(),
            current: path === `${base}/active`,
          },
          ...(d.access.drivers.read
            ? [
                {
                  href: `${base}/drivers`,
                  label: m.dlv_tab_drivers(),
                  count: drivers.data ? driverStats(drivers.data).available : null,
                  countLabel: m.dlv_tab_available(),
                  current: path === `${base}/drivers`,
                },
              ]
            : []),
          ...(d.access.zones.read
            ? [
                {
                  href: `${base}/zones`,
                  label: m.dlv_tab_zones(),
                  current: path === `${base}/zones`,
                },
              ]
            : []),
        ]
      : [],
  );
  const onBoard = $derived(path === `${base}/active`);
</script>

<svelte:head>
  {#if business}<title>{m.nav_delivery()} · {business.name}</title>{/if}
</svelte:head>

{#if !d || !business}
  {@render children()}
{:else if !d.access.read}
  <PageHeader title={m.nav_delivery()} />
  {#if d.access.reason === 'feature_disabled' || d.access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title={m.dlv_gate_off_title()}
      body={m.dlv_gate_off_body()}
      href="/{business.type}/{business.slug}/settings/features"
      action={m.dlv_gate_open_settings()}
    />
  {:else if d.access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.dlv_gate_plan_title()}
      body={m.dlv_gate_plan_body()}
      href="/dashboard/billing"
      action={m.dlv_gate_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.dlv_gate_role_title()}
      body={m.dlv_gate_role_body({ business: business.name })}
    />
  {/if}
{:else}
  <div class="flex min-h-0 flex-col">
    <header class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 class="text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-foreground">
          {m.nav_delivery()}
        </h1>
        {#if onBoard}
          <ConnectionIndicator state={live.indicator} pollSeconds={15} class="ml-auto" />
        {/if}
      </div>
      {#if tabs.length > 1}
        <div class="border-b">
          <PageTabs label={m.dlv_tab_views()} {tabs} />
        </div>
      {/if}
    </header>
    {#if d.access.graceReadOnly}
      <div class="pt-3">
        <Alert tone="warning" title={m.dlv_grace_title()}>
          {m.dlv_grace_body()}
          {#snippet actions()}
            <Button variant="outline" size="sm" href="/{business.type}/{business.slug}/settings/billing"
              >{m.dlv_grace_billing()}</Button
            >
          {/snippet}
        </Alert>
      </div>
    {/if}
    <div class="min-h-0 pt-4">
      {@render children()}
    </div>
  </div>
{/if}
