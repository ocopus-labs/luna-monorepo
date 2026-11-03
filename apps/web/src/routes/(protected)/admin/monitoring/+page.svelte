<script lang="ts">
  import {
    MONITORING_POLL_MS,
    adminRevenueKeys,
    fetchAdminHealth,
    fetchLiveStats,
    formatDateTime,
    formatMoney,
    formatTime,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    ActionList,
    Button,
    FactList,
    Icon,
    Kpi,
    KpiGrid,
    PageHeader,
    Section,
    StatusBadge,
    type ActionItem,
    type Fact,
  } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { onMount } from 'svelte';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa12 Monitoring (platform-admin §15.1, PRD 18 ADM-FR-29): live stats and
   * health, polled by two independent queries every 10 s, never from cache
   * (`staleTime`/`gcTime` 0, `no-store` on the wire), and only while this
   * tab is visible: hidden means no requests at all. One failing never
   * stops the other. Today is the IST day; money is per currency.
   * UI-4g Overview: KpiGrid for today, the hour bars beside the health
   * facts, then the webhooks of the last 24 hours in one line or a list.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  let visible = $state(true);
  onMount(() => {
    const sync = () => (visible = document.visibilityState === 'visible');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  });

  const poll = () => ({
    enabled: visible,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: visible ? MONITORING_POLL_MS : (false as const),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const live = createQuery(() => ({
    queryKey: adminRevenueKeys.liveStats(),
    queryFn: () => fetchLiveStats(client),
    ...poll(),
  }));
  const health = createQuery(() => ({
    queryKey: adminRevenueKeys.health(),
    queryFn: () => fetchAdminHealth(client),
    ...poll(),
  }));
  const liveSection = sectionState(
    () => live,
    () => ({ isEmpty: () => false }),
  );
  const healthSection = sectionState(
    () => health,
    () => ({ isEmpty: () => false }),
  );

  const d = $derived(live.data);
  const inr = $derived(d?.tenantSalesToday.find((b) => b.currency === 'INR'));
  const others = $derived(d?.tenantSalesToday.filter((b) => b.currency !== 'INR') ?? []);
  const liveError = $derived(
    live.isError && !d
      ? {
          message: "Live stats aren't loading.",
          onRetry: () => void live.refetch(),
          retrying: live.isFetching,
        }
      : null,
  );
  const newToday = $derived(d ? d.newUsersToday + d.newBusinessesToday : 0);

  const healthFacts = $derived.by((): Fact[] => {
    const h = health.data;
    if (!h) return [];
    return [
      {
        id: 'db',
        label: 'Database',
        value: h.database.connected ? `${h.database.latencyMs} ms` : 'Not connected',
        tone: h.database.connected ? 'default' : 'destructive',
      },
      { id: 'uptime', label: 'Up for', value: uptime(h.uptimeSeconds) },
      {
        id: 'memory',
        label: 'Memory in use',
        value: `${h.memory.percentage}%`,
        sub: `${h.memory.usedMb} of ${h.memory.totalMb} MB`,
        tone: h.memory.percentage >= 90 ? 'warning' : 'default',
      },
      {
        id: 'hooks',
        label: 'Webhooks',
        value: h.failedWebhooks > 0 ? `${count(h.failedWebhooks)} failed` : 'None failed',
        sub: h.pendingWebhooks > 0 ? `${count(h.pendingWebhooks)} waiting` : null,
        tone: h.failedWebhooks > 0 ? 'destructive' : 'default',
      },
    ];
  });

  const hookFacts = $derived.by((): Fact[] => {
    const w = d?.webhooks;
    if (!w) return [];
    return [
      { id: 'done', label: 'Processed', value: count(w.processed) },
      ...(w.pending > 0 ? [{ id: 'wait', label: 'Waiting', value: count(w.pending) }] : []),
      ...(w.failed > 0
        ? [{ id: 'failed', label: 'Failed', value: count(w.failed), tone: 'destructive' as const }]
        : []),
      ...(w.needsAttention > 0
        ? [
            {
              id: 'attention',
              label: 'Need attention',
              value: count(w.needsAttention),
              tone: 'warning' as const,
            },
          ]
        : []),
    ];
  });
  const hooksQuiet = $derived(
    !!d &&
      d.webhooks.processed + d.webhooks.pending + d.webhooks.failed + d.webhooks.needsAttention ===
        0,
  );
  const errors = $derived<ActionItem[]>(
    (d?.recentErrors ?? []).map((e, i) => ({
      id: String(i),
      icon: 'error',
      title: e.message,
      detail: `${e.source} · ${formatDateTime(e.timestamp)}`,
      tone: 'attention',
      href: '/admin/webhooks?status=needs_attention',
    })),
  );

  const hours = $derived<BarDatum[]>(
    (live.data?.ordersByHour ?? []).map((h) => ({
      id: String(h.start),
      label: h.label,
      longLabel: `${h.label} IST`,
      values: { orders: h.orders },
      display: { orders: `${count(h.orders)} ${h.orders === 1 ? 'order' : 'orders'}` },
    })),
  );

  const uptime = (s: number) => {
    const d = Math.floor(s / 86_400);
    const h = Math.floor((s % 86_400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  };
</script>

<svelte:head><title>Monitoring · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Monitoring"
    description="Today across the platform (IST) and the API’s health, every 10 seconds while this tab is open."
  >
    {#snippet meta()}
      <span class="inline-flex items-center gap-2" aria-live="polite">
        {#if !visible}
          <Icon name="pending" size={16} /> Paused while the tab is hidden
        {:else if d}
          <span class="relative flex size-2" aria-hidden="true">
            <span
              class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden"
            ></span>
            <span class="relative inline-flex size-2 rounded-full bg-success"></span>
          </span>
          Live · updated {formatTime(d.asOf)}
        {/if}
      </span>
    {/snippet}
  </PageHeader>

  <KpiGrid label="Today" loading={liveSection.current.status === 'loading'} error={liveError}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label="Tenant sales today"
        amount={inr?.netSales ?? (d ? '0' : null)}
        currency="INR"
        sub={others.length
          ? `Also ${others.map((b) => formatMoney(b.netSales, b.currency)).join(', ')}`
          : 'What businesses sold, each on its own day. Not platform revenue.'}
      />
    {/snippet}
    {#if d}
      <Kpi
        label="Orders today"
        value={count(d.orders.placed)}
        sub={d.orders.cancelled > 0 ? `${count(d.orders.cancelled)} cancelled, not counted` : null}
      />
      <Kpi
        label="Businesses selling"
        value={count(d.orders.businesses)}
        sub="With an order today"
      />
      <Kpi
        label="New today"
        value={count(newToday)}
        quietLine={newToday === 0 ? 'Nobody signed up today' : null}
        sub="{count(d.newUsersToday)} {d.newUsersToday === 1 ? 'person' : 'people'} · {count(
          d.newBusinessesToday,
        )} {d.newBusinessesToday === 1 ? 'business' : 'businesses'}"
      />
    {/if}
  </KpiGrid>

  <div class="grid gap-10 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    <Section
      title="Orders, last 24 hours"
      description="By IST hour; cancelled orders left out."
      loading={liveSection.current.status === 'loading'}
      error={liveError}
    >
      <BarChart
        label="Orders placed per IST hour, last 24 hours"
        data={hours}
        series={[{ key: 'orders', label: 'Orders', tone: 1 }]}
        formatTick={(n) => count(n)}
        class="h-56"
      />
    </Section>

    <Section
      title="API health"
      loading={healthSection.current.status === 'loading'}
      error={health.isError && !health.data
        ? {
            message: "The API isn't answering.",
            onRetry: () => void health.refetch(),
            retrying: health.isFetching,
          }
        : null}
    >
      {#snippet actions()}
        {#if health.data}
          <StatusBadge
            tone={health.data.status === 'healthy' ? 'success' : 'destructive'}
            label={health.data.status === 'healthy' ? 'Healthy' : 'Degraded'}
          />
        {/if}
      {/snippet}
      <FactList label="API health" facts={healthFacts} />
      {#snippet footnote()}
        {#if health.data}Checked {formatTime(health.data.asOf)}.{/if}
        {#if health.data && health.data.failedWebhooks > 0}
          <Button variant="link" class="px-0" href="/admin/webhooks?status=needs_attention"
            >Review failed webhooks</Button
          >
        {/if}
      {/snippet}
    </Section>
  </div>

  <Section
    title="Webhooks, last 24 hours"
    loading={liveSection.current.status === 'loading'}
    error={liveError}
  >
    {#if hooksQuiet}
      <p class="border-y py-4 text-sm text-muted-foreground">
        No webhook arrived in the last 24 hours.
      </p>
    {:else}
      <div class="flex flex-col gap-6">
        <FactList label="Webhooks, last 24 hours" facts={hookFacts} />
        {#if errors.length}
          <ActionList label="Recent webhook errors" items={errors} />
        {:else}
          <p class="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="check-circle" size={16} class="text-success" /> No failed webhooks.
          </p>
        {/if}
      </div>
    {/if}
  </Section>
</div>
