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
  import { ErrorState, FigureStrip, Icon, Skeleton, StatusBadge, type Figure } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { onMount } from 'svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa12 Monitoring (platform-admin §15.1, PRD 18 ADM-FR-29): live stats and
   * health, polled by two independent queries every 10 s, never from cache
   * (`staleTime`/`gcTime` 0, `no-store` on the wire), and only while this
   * tab is visible: hidden means no requests at all. One failing never
   * stops the other. Today is the IST day; money is per currency.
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

  const figures = $derived.by((): { lead: Figure; rest: Figure[] } => {
    const d = live.data;
    const val = (f: (x: NonNullable<typeof d>) => string) => (d ? f(d) : null);
    const inr = d?.tenantSalesToday.find((b) => b.currency === 'INR');
    const others = d?.tenantSalesToday.filter((b) => b.currency !== 'INR') ?? [];
    return {
      lead: {
        id: 'sales',
        label: 'Tenant sales today',
        value: val(() => formatMoney(inr?.netSales ?? '0.00', 'INR')),
        hint: others.length
          ? `INR · also ${others.map((b) => formatMoney(b.netSales, b.currency)).join(', ')}`
          : 'INR, each business’s own day',
        title:
          'What businesses sold today (invoices minus credit notes). Their money, not platform revenue.',
      },
      rest: [
        {
          id: 'orders',
          label: 'Orders today',
          value: val((x) => count(x.orders.placed)),
          hint: d ? `${count(d.orders.cancelled)} cancelled, not counted` : null,
        },
        {
          id: 'active',
          label: 'Businesses with orders',
          value: val((x) => count(x.orders.businesses)),
        },
        {
          id: 'users',
          label: 'New users',
          value: val((x) => count(x.newUsersToday)),
          hint: 'Today',
        },
        {
          id: 'biz',
          label: 'New businesses',
          value: val((x) => count(x.newBusinessesToday)),
          hint: 'Today',
        },
      ],
    };
  });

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
    lead="Today across the platform (IST) and the API’s health. Both refresh every 10 seconds while this tab is open."
    class="pb-0 sm:pb-0"
  >
    {#snippet actions()}
      <p class="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
        {#if !visible}
          <Icon name="pending" size={16} /> Paused while the tab is hidden
        {:else if live.data}
          <span class="relative flex size-2" aria-hidden="true">
            <span
              class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden"
            ></span>
            <span class="relative inline-flex size-2 rounded-full bg-success"></span>
          </span>
          Updated {formatTime(live.data.asOf)}
        {/if}
      </p>
    {/snippet}
  </PageHeader>

  <FigureStrip
    label="Today"
    lead={figures.lead}
    figures={figures.rest}
    loading={liveSection.current.status === 'loading'}
    onRetry={live.isError ? () => live.refetch() : null}
  />

  <div class="grid gap-10 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    <section aria-labelledby="hours" class="flex flex-col gap-4">
      <div class="flex items-baseline justify-between gap-3">
        <h2 id="hours" class="text-base font-semibold text-foreground">Orders, last 24 hours</h2>
        <span class="text-xs text-muted-foreground">By IST hour, cancelled excluded</span>
      </div>
      {#if liveSection.current.status === 'loading'}
        <Skeleton class="h-56 w-full rounded-lg" />
      {:else if liveSection.current.status === 'error'}
        <ErrorState
          level={3}
          title="Live stats aren’t loading"
          message={liveSection.current.error.message}
          onRetry={() => live.refetch()}
          retrying={live.isFetching}
          class="items-start text-left"
        />
      {:else}
        <BarChart
          label="Orders placed per IST hour, last 24 hours"
          data={hours}
          series={[{ key: 'orders', label: 'Orders', tone: 1 }]}
          formatTick={(n) => count(n)}
          class="h-56"
        />
      {/if}
    </section>

    <section aria-labelledby="health" class="flex flex-col gap-4">
      <div class="flex items-baseline justify-between gap-3">
        <h2 id="health" class="text-base font-semibold text-foreground">API health</h2>
        {#if health.data}
          <StatusBadge
            tone={health.data.status === 'healthy' ? 'success' : 'destructive'}
            label={health.data.status === 'healthy' ? 'Healthy' : 'Degraded'}
          />
        {/if}
      </div>
      {#if healthSection.current.status === 'loading'}
        <div class="flex flex-col divide-y border-y" aria-busy="true">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex justify-between py-3">
              <Skeleton class="h-4 w-28" /><Skeleton class="h-4 w-16" />
            </div>
          {/each}
        </div>
      {:else if healthSection.current.status === 'error'}
        <ErrorState
          level={3}
          title="The API isn’t answering"
          message={healthSection.current.error.message}
          onRetry={() => health.refetch()}
          retrying={health.isFetching}
          class="items-start text-left"
        />
      {:else if health.data}
        {@const h = health.data}
        <dl class="flex flex-col divide-y border-y text-sm">
          <div class="flex items-center justify-between gap-3 py-3">
            <dt class="text-muted-foreground">Database</dt>
            <dd
              class="font-medium tabular-nums {h.database.connected
                ? 'text-foreground'
                : 'text-destructive'}"
            >
              {h.database.connected ? `${h.database.latencyMs} ms` : 'Not connected'}
            </dd>
          </div>
          <div class="flex items-center justify-between gap-3 py-3">
            <dt class="text-muted-foreground">Uptime</dt>
            <dd class="font-medium tabular-nums">{uptime(h.uptimeSeconds)}</dd>
          </div>
          <div class="flex items-center justify-between gap-3 py-3">
            <dt class="text-muted-foreground">Memory (heap)</dt>
            <dd class="font-medium tabular-nums">
              {h.memory.usedMb} / {h.memory.totalMb} MB · {h.memory.percentage}%
            </dd>
          </div>
          <div class="flex items-center justify-between gap-3 py-3">
            <dt class="text-muted-foreground">Webhooks waiting</dt>
            <dd class="font-medium tabular-nums">{count(h.pendingWebhooks)}</dd>
          </div>
          <div class="flex items-center justify-between gap-3 py-3">
            <dt class="text-muted-foreground">Webhooks failed</dt>
            <dd class="font-medium tabular-nums {h.failedWebhooks > 0 ? 'text-destructive' : ''}">
              {#if h.failedWebhooks > 0}
                <a
                  href="/admin/webhooks?status=needs_attention"
                  class="inline-flex min-h-11 items-center hover:underline"
                  >{count(h.failedWebhooks)}</a
                >
              {:else}0{/if}
            </dd>
          </div>
        </dl>
        <p class="text-xs text-muted-foreground">Checked {formatTime(h.asOf)}</p>
      {/if}
    </section>
  </div>

  <section aria-labelledby="hooks" class="flex flex-col gap-4">
    <h2 id="hooks" class="text-base font-semibold text-foreground">Webhooks, last 24 hours</h2>
    {#if live.data}
      {@const w = live.data.webhooks}
      <dl class="grid grid-cols-2 gap-x-8 gap-y-3 border-y py-4 text-sm sm:grid-cols-4">
        {#each [{ k: 'Processed', v: w.processed, tone: '' }, { k: 'Waiting', v: w.pending, tone: '' }, { k: 'Failed', v: w.failed, tone: w.failed ? 'text-destructive' : '' }, { k: 'Need attention', v: w.needsAttention, tone: w.needsAttention ? 'text-warning' : '' }] as s (s.k)}
          <div class="flex flex-col gap-0.5">
            <dt class="text-xs text-muted-foreground">{s.k}</dt>
            <dd class="text-lg font-semibold tabular-nums {s.tone}">{count(s.v)}</dd>
          </div>
        {/each}
      </dl>
      {#if live.data.recentErrors.length}
        <ul class="flex flex-col divide-y border-b" aria-label="Recent webhook errors">
          {#each live.data.recentErrors as e, i (i)}
            <li class="flex items-start gap-3 py-3">
              <Icon name="error" size={16} class="mt-0.5 text-destructive" />
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="font-mono text-xs text-muted-foreground">{e.source}</span>
                <span class="text-sm break-words text-foreground">{e.message}</span>
              </span>
              <time class="text-xs text-muted-foreground tabular-nums"
                >{formatDateTime(e.timestamp)}</time
              >
            </li>
          {/each}
        </ul>
      {:else}
        <p class="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon name="check-circle" size={16} class="text-success" /> No failed webhooks.
        </p>
      {/if}
    {:else if liveSection.current.status === 'loading'}
      <Skeleton class="h-20 w-full rounded-lg" />
    {:else if liveSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Webhook stats aren’t loading"
        message={liveSection.current.error.message}
        onRetry={() => live.refetch()}
        retrying={live.isFetching}
        class="items-start text-left"
      />
    {/if}
  </section>
</div>
