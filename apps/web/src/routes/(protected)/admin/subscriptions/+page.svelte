<script lang="ts">
  import {
    ADMIN_SOURCE_LABELS,
    ADMIN_STATUS_OPTIONS,
    adminKeys,
    adminRenewal,
    adminStatusView,
    fetchAdminSubscriptions,
    fetchPlans,
    queryKeys,
    sourceLabel,
    type AdminSubscriptionQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { BUSINESS_TYPE_CONFIG, type BusinessType } from '@ocopus/domain/browser';
  import { Badge, Button, ErrorState, Field, Select, StatusBadge, Table } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import SubscriptionDrawer from '$lib/admin/SubscriptionDrawer.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { dateOrDash } from '$lib/admin/format';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { billingDate, paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Admin › Subscriptions (platform-admin §15.1 pa06): one row per business
   * subscription, newest first. The server sorts, filters and pages: status
   * (live rows unless one is chosen), plan, source, started in an IST range,
   * and a search over business, payer email or an id. The view is in the
   * URL. A row opens the pa07 drawer, where the billing actions are.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const list = new AdminList({
    facets: {
      status: ADMIN_STATUS_OPTIONS.map((o) => o.value),
      planId: null,
      source: Object.keys(ADMIN_SOURCE_LABELS),
    },
    sortKeys: ['createdAt', 'updatedAt', 'currentPeriodEnd'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminSubscriptionQuery);

  const result = createQuery(() => ({
    queryKey: adminKeys.subscriptions(query),
    queryFn: () => fetchAdminSubscriptions(client, query),
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  const plans = createQuery(() => ({
    queryKey: queryKeys.account.plans(),
    queryFn: () => fetchPlans(client),
  }));
  function refresh() {
    list.release();
    void result.refetch();
  }

  const ALL = '';
  const statusOptions = [{ value: ALL, label: 'Live (any)' }, ...ADMIN_STATUS_OPTIONS];
  const sourceOptions = [
    { value: ALL, label: 'Any source' },
    ...Object.entries(ADMIN_SOURCE_LABELS).map(([value, label]) => ({ value, label })),
  ];
  const planOptions = $derived([
    { value: ALL, label: 'Any plan' },
    ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ]);
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const typeLabel = (type: string) =>
    BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type.replace(/_/g, ' ');

  let openId = $state<string | null>(null);
  let drawerOpen = $state(false);
  function open(id: string) {
    openId = id;
    drawerOpen = true;
  }
  // `?open=<id>` (from the overview's attention list) opens that drawer.
  $effect(() => {
    const id = page.url.searchParams.get('open');
    if (id && id !== openId) open(id);
  });
</script>

<svelte:head><title>Subscriptions · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Subscriptions"
    lead="One row per business. MRR is each subscription’s own monthly amount before GST; nothing here is totalled."
  />

  <ListToolbar
    {list}
    label="Filter subscriptions"
    searchPlaceholder="Business, payer email or id"
    dateLabel="Started"
    total={result.data?.total}
    noun={['subscription', 'subscriptions']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-40">
        <Field.Label>Status</Field.Label>
        <Select
          options={statusOptions}
          value={facet('status')}
          onValueChange={(v) => list.set({ status: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Plan</Field.Label>
        <Select
          options={planOptions}
          value={facet('planId')}
          onValueChange={(v) => list.set({ planId: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Source</Field.Label>
        <Select
          options={sourceOptions}
          value={facet('source')}
          onValueChange={(v) => list.set({ source: v || null })}
        />
      </Field.Root>
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading subscriptions"
      headers={[
        'Business',
        'Payer',
        'Plan',
        'Status',
        'Source',
        'MRR',
        'Renews or ends',
        'Started',
      ]}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the subscriptions"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty
      {list}
      icon="billing"
      title="No subscriptions yet"
      description="Each business gets a row here when it is created."
    />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Subscriptions, page {data.page} of {Math.max(1, data.totalPages)}"
      rowNavigation
      class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Business</Table.Head>
          <Table.Head>Payer</Table.Head>
          <Table.Head>Plan</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Source</Table.Head>
          <Table.Head numeric>MRR</Table.Head>
          <SortHead {list} key="currentPeriodEnd" label="Renews or ends" first="asc" />
          <SortHead {list} key="createdAt" label="Started" />
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as row (row.id)}
          {@const status = adminStatusView(row)}
          {@const renewal = adminRenewal(row)}
          <Table.Row interactive onclick={() => open(row.id)} class="cursor-pointer">
            <Table.Cell class="h-14 py-2">
              <div class="flex flex-col items-start">
                <Button
                  variant="link"
                  size="sm"
                  class="px-0 font-medium text-foreground"
                  data-row-primary
                  onclick={(e: MouseEvent) => {
                    e.stopPropagation();
                    open(row.id);
                  }}>{row.businessName ?? 'No business yet'}</Button
                >
                <span class="flex items-center gap-1.5 text-xs text-muted-foreground"
                  >{row.businessType ? typeLabel(row.businessType) : 'No business'}
                  {#if row.needsBusiness}<Badge tone="warning">Needs a business</Badge>{/if}</span
                >
              </div>
            </Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground"
              >{row.payerEmailMasked ?? '—'}</Table.Cell
            >
            <Table.Cell class="text-sm font-medium">{row.plan.displayName}</Table.Cell>
            <Table.Cell><StatusBadge tone={status.tone} label={status.label} /></Table.Cell>
            <Table.Cell class="text-sm">{sourceLabel(row.source)}</Table.Cell>
            <Table.Cell numeric class="text-sm font-medium"
              >{row.mrrPaise > 0 ? paise(row.mrrPaise, row.currency) : '—'}</Table.Cell
            >
            <Table.Cell class="text-sm">
              {#if renewal}
                <span class="text-muted-foreground">{renewal.label}</span>
                <span class="tabular-nums">{billingDate(renewal.at)}</span>
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{dateOrDash(row.createdAt)}</Table.Cell
            >
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</div>

<SubscriptionDrawer bind:open={drawerOpen} id={openId} {client} />
