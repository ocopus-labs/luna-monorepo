<script lang="ts">
  import {
    ADMIN_SOURCE_LABELS,
    ADMIN_STATUS_OPTIONS,
    ADMIN_SUBSCRIPTION_PAGE_SIZE,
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
  import { BUSINESS_TYPE_CONFIG, type BusinessType } from '@ocopus/domain';
  import {
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    Skeleton,
    StatusBadge,
    Table,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SubscriptionDrawer from '$lib/admin/SubscriptionDrawer.svelte';
  import { billingDate, paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Admin › Subscriptions (platform-admin §15.1 pa06, phase A, read only):
   * one row per business subscription, filtered by status, plan and source,
   * searchable by business or payer, 25 a page. The filters live in the URL
   * so a view can be shared. A row opens the pa07 drawer, where the
   * phase B billing actions are.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const query = $derived.by((): AdminSubscriptionQuery => {
    const p = page.url.searchParams;
    return {
      page: Number(p.get('page') ?? '1') || 1,
      limit: ADMIN_SUBSCRIPTION_PAGE_SIZE,
      status: p.get('status'),
      planId: p.get('plan'),
      source: p.get('source'),
      search: p.get('q'),
    };
  });

  const list = createQuery(() => ({
    queryKey: adminKeys.subscriptions(query),
    queryFn: () => fetchAdminSubscriptions(client, query),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  const plans = createQuery(() => ({
    queryKey: queryKeys.account.plans(),
    queryFn: () => fetchPlans(client),
  }));

  const ALL = '';
  const statusOptions = [{ value: ALL, label: 'Any status' }, ...ADMIN_STATUS_OPTIONS];
  const sourceOptions = [
    { value: ALL, label: 'Any source' },
    ...Object.entries(ADMIN_SOURCE_LABELS).map(([value, label]) => ({ value, label })),
  ];
  const planOptions = $derived([
    { value: ALL, label: 'Any plan' },
    ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ]);

  function setParams(next: Record<string, string | null>, resetPage = true) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    if (resetPage) url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  let search = $state(page.url.searchParams.get('q') ?? '');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    search = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setParams({ q: value.trim() || null }), 300);
  }

  const filtered = $derived(!!(query.status || query.planId || query.source || query.search));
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

  <div class="flex flex-wrap items-end gap-3 pb-5" role="search" aria-label="Filter subscriptions">
    <Field.Root class="w-full max-w-xs">
      <Field.Label>Search</Field.Label>
      <Input
        type="search"
        value={search}
        placeholder="Business or payer email"
        oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
      />
    </Field.Root>
    <Field.Root class="w-44">
      <Field.Label>Status</Field.Label>
      <Select
        options={statusOptions}
        value={query.status ?? ALL}
        onValueChange={(v) => setParams({ status: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Plan</Field.Label>
      <Select
        options={planOptions}
        value={query.planId ?? ALL}
        onValueChange={(v) => setParams({ plan: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Source</Field.Label>
      <Select
        options={sourceOptions}
        value={query.source ?? ALL}
        onValueChange={(v) => setParams({ source: v || null })}
      />
    </Field.Root>
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => {
          search = '';
          setParams({ q: null, status: null, plan: null, source: null });
        }}>Clear filters</Button
      >
    {/if}
  </div>

  {#if section.current.status === 'loading'}
    <div aria-busy="true" aria-label="Loading subscriptions">
      <Table.Root label="Loading subscriptions">
        <Table.Header>
          <tr class="border-b">
            {#each ['Business', 'Payer', 'Plan', 'Status', 'Source', 'MRR', 'Renews or ends'] as h (h)}
              <Table.Head>{h}</Table.Head>
            {/each}
          </tr>
        </Table.Header>
        <Table.Body>
          {#each Array.from({ length: 8 }, (_, i) => i) as i (i)}
            <Table.Row>
              <Table.Cell class="h-14"
                ><div class="flex flex-col gap-1.5">
                  <Skeleton class="h-4 w-36" /><Skeleton class="h-3 w-16" />
                </div></Table.Cell
              >
              <Table.Cell><Skeleton class="h-4 w-32" /></Table.Cell>
              <Table.Cell><Skeleton class="h-4 w-14" /></Table.Cell>
              <Table.Cell><Skeleton class="h-6 w-24 rounded-full" /></Table.Cell>
              <Table.Cell><Skeleton class="h-4 w-16" /></Table.Cell>
              <Table.Cell><Skeleton class="ml-auto h-4 w-16" /></Table.Cell>
              <Table.Cell><Skeleton class="h-4 w-24" /></Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the subscriptions"
      message={section.current.error.message}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="billing"
      title={filtered ? 'No subscriptions match' : 'No subscriptions yet'}
      description={filtered
        ? 'Try another status, plan or source, or clear the search.'
        : 'Each business gets a row here when it is created.'}
    />
  {:else if list.data}
    {@const result = list.data}
    <Table.Root
      label="Subscriptions, page {result.page} of {Math.max(1, result.totalPages)}"
      rowNavigation
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Business</Table.Head>
          <Table.Head>Payer</Table.Head>
          <Table.Head>Plan</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Source</Table.Head>
          <Table.Head numeric>MRR</Table.Head>
          <Table.Head>Renews or ends</Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each result.data as row (row.id)}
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
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>

    <nav class="flex flex-wrap items-center justify-between gap-3 border-t pt-4" aria-label="Pages">
      <p class="text-sm text-muted-foreground tabular-nums">
        {result.total}
        {result.total === 1 ? 'subscription' : 'subscriptions'} · page {result.page} of {Math.max(
          1,
          result.totalPages,
        )}
      </p>
      <div class="flex gap-2">
        <Button
          variant="outline"
          disabled={result.page <= 1}
          onclick={() => setParams({ page: String(result.page - 1) }, false)}
          ><Icon name="chevron-left" size={16} /> Previous</Button
        >
        <Button
          variant="outline"
          disabled={result.page >= result.totalPages}
          onclick={() => setParams({ page: String(result.page + 1) }, false)}
          >Next <Icon name="chevron-right" size={16} /></Button
        >
      </div>
    </nav>
  {/if}
</div>

<SubscriptionDrawer bind:open={drawerOpen} id={openId} {client} />
