<script lang="ts">
  import { countTotal } from '$lib/admin/counts';
  import {
    WEBHOOK_STATUS,
    adminConsoleKeys,
    adminRevenueKeys,
    fetchAdminDaily,
    fetchAdminWebhooks,
    formatDateTime,
    toPresentedError,
    webhookStatus,
    type AdminWebhookList,
    type AdminWebhookQuery,
    type AdminWebhookRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    Cell,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    actionsColumn,
    countColumn,
    createDataTable,
    renderComponent,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import WebhookDrawer from '$lib/admin/WebhookDrawer.svelte';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import {
    listFreshness,
    listMeta,
    livePoll,
    pageVisibility,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { SLUG_TOKEN } from '$lib/admin/list/list-url';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { dayLabel, dayLongLabel, istDay, shiftDay } from '$lib/admin/months';
  import { setUrlParams } from '$lib/admin/url';
  import { providerLabel, webhookEventLabel } from '$lib/admin/webhook-words';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa13 Webhooks (platform-admin §5, §15.1; UI-4g List): every delivery
   * from the payment providers with its outcome, newest first, polled every
   * 30 s while the tab is visible. The server filters by provider, status
   * (the §5 set), event type, business and received day (IST); search is an
   * exact event, row or subscription id. "Needs attention" are permanent
   * failures; "Failed" are transient and retried on a schedule. Above the
   * list, failures per IST day over 30 days, drawn only when there were
   * any. A row opens pa14 (`?open=<id>`, also the overview's link).
   */
  type Row = AdminWebhookRow;
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();

  const list = new AdminList({
    facets: {
      provider: ['dodo', 'razorpay', 'stripe'],
      status: Object.keys(WEBHOOK_STATUS),
      eventType: SLUG_TOKEN,
      businessId: null,
    },
    sortKeys: ['createdAt', 'processedAt', 'attempts'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminWebhookQuery);

  const result = createQuery(() => ({
    queryKey: adminConsoleKeys.webhooks(query),
    queryFn: () => fetchAdminWebhooks(client, query),
    ...listFreshness,
    ...livePoll(visibility.visible),
    placeholderData: (previous: AdminWebhookList | undefined) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  function refresh() {
    list.release();
    void result.refetch();
    void daily.refetch();
  }
  const updated = updatedWords(() => result.dataUpdatedAt);
  const fmt = new Intl.NumberFormat('en-IN');
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['event', 'events'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
      extra:
        result.data && result.data.needsAttention > 0
          ? `${fmt.format(result.data.needsAttention)} ${result.data.needsAttention === 1 ? 'needs' : 'need'} attention`
          : null,
    }),
  );
  const firstRun = $derived(section.current.status === 'empty' && list.view.activeFilters === 0);

  // ── Failures per IST day, last 30 days ──
  const to = istDay();
  const from = shiftDay(to, -29);
  const daily = createQuery(() => ({
    queryKey: adminRevenueKeys.daily(from, to),
    queryFn: () => fetchAdminDaily(client, { from, to }),
    ...listFreshness,
  }));
  const failedTotal = $derived(countTotal(daily.data?.days ?? [], (d) => d.webhooksFailed));
  const receivedTotal = $derived(countTotal(daily.data?.days ?? [], (d) => d.webhooksReceived));
  const failureBars = $derived<BarDatum[]>(
    (daily.data?.days ?? []).map((d) => ({
      id: d.day,
      label: dayLabel(d.day),
      longLabel: dayLongLabel(d.day),
      values: { failed: d.webhooksFailed },
      display: {
        failed: `${fmt.format(d.webhooksFailed)} failed of ${fmt.format(d.webhooksReceived)}`,
      },
    })),
  );

  const ALL = '';
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    ...Object.entries(WEBHOOK_STATUS).map(([value, v]) => ({ value, label: v.label })),
  ];
  const providerOptions = [
    { value: ALL, label: 'Any provider' },
    { value: 'razorpay', label: 'Razorpay' },
    { value: 'dodo', label: 'Dodo' },
    { value: 'stripe', label: 'Stripe' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  // ── The drawer follows `?open=<id>`; closing it drops the param ──
  const openId = $derived(page.url.searchParams.get('open'));
  let shownId = $state<string | null>(null);
  // The id just closed: the URL drops it a moment later, so don't reopen it meanwhile.
  let dismissed = $state<string | null>(null);
  let drawerOpen = $state(false);
  $effect(() => {
    if (!openId) dismissed = null;
    else if (openId !== shownId && openId !== dismissed) {
      shownId = openId;
      drawerOpen = true;
    }
  });
  $effect(() => {
    if (!drawerOpen && shownId) {
      dismissed = shownId;
      shownId = null;
      setUrlParams(page.url, { open: null }, true);
    }
  });
  function hrefOf(w: Row): string {
    const url = new URL(page.url);
    url.searchParams.set('open', w.id);
    return `${url.pathname}${url.search}`;
  }

  /** Normal rows say nothing in Status: only what needs a look does. */
  const statusException = (s: string) => (s === 'processed' ? null : webhookStatus(s).label);
  const errorLine = (e: string | null | undefined) =>
    e ? (e.length > 70 ? `${e.slice(0, 68).replace(/\s+\S*$/, '')}…` : e) : null;

  const rows = $derived(result.data?.data ?? []);
  // The business chip names the business, from the rows it filtered to.
  const businessFilterName = $derived(
    list.view.facets.businessId
      ? (rows.find((w) => w.businessId === list.view.facets.businessId)?.businessName ?? null)
      : null,
  );
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (w) => w.id,
    mode: 'server',
    // The API's page size (`limit`), never a guess: it differs per list.
    features: { sorting: true, pagination: { pageSizes: [20] } },
    ...list.table(() => result.data?.limit ?? 20),
    columns: [
      textColumn<Row>({
        id: 'eventType',
        header: 'Event',
        value: (w) => webhookEventLabel(w.eventType),
        sub: (w) => errorLine(w.errorMessage) ?? providerLabel(w.provider),
        primary: true,
        def: { enableSorting: false, size: 290 },
      }),
      {
        id: 'status',
        header: 'Status',
        enableSorting: false,
        size: 150,
        meta: { label: 'Status' },
        cell: ({ row }) =>
          renderComponent(Cell, {
            value: statusException(row.original.status),
            tone:
              row.original.status === 'failed'
                ? 'destructive'
                : row.original.status === 'needs_attention'
                  ? 'warning'
                  : 'default',
          }),
      } satisfies ColumnDef<Row>,
      textColumn<Row>({
        id: 'business',
        header: 'Business',
        value: (w) => w.businessName ?? null,
        def: { enableSorting: false, size: 180 },
      }),
      countColumn<Row>({
        id: 'attempts',
        header: 'Runs',
        count: (w) => w.attempts,
        def: { enableSorting: list.sortable('attempts'), sortDescFirst: true, size: 90 },
      }),
      textColumn<Row>({
        id: 'createdAt',
        header: 'Received',
        value: (w) => formatDateTime(w.createdAt),
        def: { enableSorting: list.sortable('createdAt'), sortDescFirst: true, size: 160 },
      }),
      actionsColumn<Row>({
        label: (w) => webhookEventLabel(w.eventType),
        actions: (w) => [
          { label: 'Open', icon: 'eye', href: hrefOf(w) },
          {
            label: 'Only this kind of event',
            icon: 'filter',
            onSelect: () => list.set({ eventType: w.eventType }),
          },
          ...(w.businessId
            ? [
                {
                  label: 'Only this business',
                  icon: 'businesses' as const,
                  onSelect: () => list.set({ businessId: w.businessId ?? null }),
                },
              ]
            : []),
        ],
      }),
    ],
  });
</script>

<svelte:head><title>Webhooks · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Webhooks"
    description="Deliveries from the payment providers, with what our handler did with each. The list refreshes every 30 seconds while it’s open."
  >
    {#snippet meta()}{#if !firstRun}{metaLine}{/if}{/snippet}
  </PageHeader>

  {#if (daily.isError && !daily.data) || daily.isPending || failedTotal > 0}
    <Section
      title="Failures, last 30 days"
      description="Deliveries that failed or need attention, by the day they arrived (India time)."
      error={daily.isError && !daily.data
        ? {
            message: toPresentedError(daily.error).message,
            onRetry: () => void daily.refetch(),
            retrying: daily.isFetching,
          }
        : null}
    >
      <BarChart
        label="Webhook failures per day, last 30 days"
        data={failureBars}
        series={[{ key: 'failed', label: 'Failed', tone: 'destructive' }]}
        formatTick={(n) => fmt.format(n)}
        loading={daily.isPending}
        class="h-48"
      />
      {#snippet footnote()}{fmt.format(failedTotal)} of {fmt.format(receivedTotal)} deliveries failed
        in 30 days.{/snippet}
    </Section>
  {/if}

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="link"
      title="No webhook events yet"
      description="Each delivery from a payment provider lands here with what our handler did with it. Nothing has arrived on this server yet."
    />
  {:else}
    <div class="flex flex-col gap-4">
      {#if daily.data && failedTotal === 0 && receivedTotal > 0}
        <p class="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon name="check-circle" size={16} class="text-success" />
          No failed deliveries in the last 30 days ({fmt.format(receivedTotal)} received).
        </p>
      {/if}
      <AdminFilters
        {list}
        label="Search webhook events by event, row or subscription id"
        searchPlaceholder="Event, row or subscription id"
        dateLabel="Received"
        fetching={result.isFetching}
        onRefresh={refresh}
      >
        {#snippet filters()}
          <Select
            class="w-44"
            aria-label="Status"
            options={statusOptions}
            value={facet('status')}
            onValueChange={(v) => list.set({ status: v || null })}
          />
          <Select
            class="w-40"
            aria-label="Provider"
            options={providerOptions}
            value={facet('provider')}
            onValueChange={(v) => list.set({ provider: v || null })}
          />
          {#if list.view.facets.eventType}
            <Button variant="outline" size="touch" onclick={() => list.set({ eventType: null })}
              >{webhookEventLabel(list.view.facets.eventType)}
              <Icon name="close" size={16} /><span class="sr-only">: show every event</span></Button
            >
          {/if}
          {#if list.view.facets.businessId}
            <Button variant="outline" size="touch" onclick={() => list.set({ businessId: null })}
              >Only {businessFilterName ?? 'one business'}
              <Icon name="close" size={16} /><span class="sr-only">: show every business</span
              ></Button
            >
          {/if}
        {/snippet}
      </AdminFilters>

      <DataTable
        {model}
        label="Webhook events"
        status={tableStatus(section.current.status)}
        errorMessage="Couldn’t load the webhook events. Deliveries keep being processed."
        onRetry={() => result.refetch()}
        retrying={result.isFetching}
        rowHref={hrefOf}
        rowLabel={(w) => webhookEventLabel(w.eventType)}
        stickyFirstColumn
        skeletonRows={8}
        class={result.isFetching && !result.isPending && !result.isRefetching
          ? 'opacity-70 transition-opacity'
          : ''}
      >
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title="No webhook events match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {/snippet}
      </DataTable>
    </div>
  {/if}
</div>

<WebhookDrawer bind:open={drawerOpen} id={shownId ?? dismissed} {client} />
