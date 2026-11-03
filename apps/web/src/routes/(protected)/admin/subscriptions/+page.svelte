<script lang="ts">
  import {
    ADMIN_SOURCE_LABELS,
    ADMIN_STATUS_OPTIONS,
    ADMIN_SUBSCRIPTION_PAGE_SIZE,
    adminKeys,
    adminRenewal,
    adminStatusView,
    daysLeft,
    fetchAdminSubscriptions,
    fetchPlans,
    fromMinorUnits,
    queryKeys,
    sourceLabel,
    type AdminSubscriptionPage,
    type AdminSubscriptionQuery,
    type AdminSubscriptionRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { BUSINESS_TYPE_CONFIG, type BusinessType } from '@ocopus/domain/browser';
  import {
    DataTable,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    createDataTable,
    moneyColumn,
    textColumn,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import SubscriptionDrawer from '$lib/admin/SubscriptionDrawer.svelte';
  import { dateOrDash } from '$lib/admin/format';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import { listFreshness, listMeta, updatedWords } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { setUrlParams } from '$lib/admin/url';
  import { billingDate } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Admin › Subscriptions (platform-admin §15.1 pa06; UI-4g List): one row
   * per business subscription, newest first. The server sorts, filters and
   * pages: status (live rows unless one is chosen), plan, source, started in
   * an IST range, and a search over business, payer email or an id. The
   * view is in the URL. A row opens the pa07 drawer (`?open=<id>`), where
   * the payer, billing details and actions are.
   */
  type Row = AdminSubscriptionRow;
  const PAGE_SIZE = ADMIN_SUBSCRIPTION_PAGE_SIZE;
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
    placeholderData: (previous: AdminSubscriptionPage | undefined) => previous,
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
  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['subscription', 'subscriptions'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
    }),
  );
  function refresh() {
    list.release();
    void result.refetch();
  }

  /** "Dodo" is the payment provider's name: people read it as "Paid". */
  const sourceWords = (source: string) => (source === 'dodo' ? 'Paid' : sourceLabel(source));

  const ALL = '';
  const statusOptions = [{ value: ALL, label: 'Live (any status)' }, ...ADMIN_STATUS_OPTIONS];
  const sourceOptions = [
    { value: ALL, label: 'Any source' },
    ...Object.keys(ADMIN_SOURCE_LABELS).map((value) => ({ value, label: sourceWords(value) })),
  ];
  const planOptions = $derived([
    { value: ALL, label: 'Any plan' },
    ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ]);
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const typeLabel = (type: string) =>
    BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type.replace(/_/g, ' ');

  const rows = $derived(result.data?.data ?? []);

  /** Normal states read in the sub-line; only trouble or an end gets a tag. */
  const NORMAL = new Set(['active', 'trialing']);
  function planSub(r: Row): string | null {
    if (r.status === 'trialing') return 'Trial';
    if (r.compUntil && (r.source === 'comp' || r.source === 'admin')) return 'Complimentary';
    const words = sourceWords(r.source);
    return words === r.plan.displayName ? null : words;
  }
  function planTag(r: Row): string | null {
    if (NORMAL.has(r.status) && !r.cancelAtPeriodEnd) return null;
    if (r.compUntil && (r.source === 'comp' || r.source === 'admin')) return null;
    if (r.source === 'free') return null;
    return adminStatusView(r).label;
  }
  function renewSub(r: Row): string | null {
    const renewal = adminRenewal(r);
    if (!renewal) return null;
    if (r.status === 'trialing' && r.trialEnd) {
      const d = daysLeft(r.trialEnd);
      return `Trial ends · ${d} ${d === 1 ? 'day' : 'days'} left`;
    }
    return renewal.label;
  }

  const sortable = (id: string) => ({
    enableSorting: list.sortable(id),
    sortDescFirst: id === 'createdAt',
  });

  /** The drawer is a URL state: Back closes it, a link can open it. */
  const openHref = (r: Row) => {
    const url = new URL(page.url);
    url.searchParams.set('open', r.id);
    return `${url.pathname}${url.search}`;
  };

  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    features: { sorting: true, pagination: { pageSizes: [PAGE_SIZE] } },
    ...list.table(PAGE_SIZE),
    columns: [
      textColumn<Row>({
        id: 'business',
        header: 'Business',
        value: (r) => r.businessName ?? 'No business yet',
        sub: (r) => (r.businessType ? typeLabel(r.businessType) : null),
        tag: (r) => (r.needsBusiness ? 'Needs a business' : null),
        primary: true,
        def: { enableSorting: false, size: 250 },
      }),
      textColumn<Row>({
        id: 'plan',
        header: 'Plan',
        value: (r) => r.plan.displayName,
        sub: planSub,
        tag: planTag,
        def: { enableSorting: false, size: 190 },
      }),
      moneyColumn<Row>({
        id: 'mrr',
        header: 'MRR',
        amount: (r) =>
          r.mrrPaise > 0 ? fromMinorUnits(BigInt(Math.round(r.mrrPaise)), r.currency) : 0,
        currency: (r) => r.currency,
        def: { enableSorting: false, size: 110 },
      }),
      textColumn<Row>({
        id: 'currentPeriodEnd',
        header: 'Renews or ends',
        value: (r) => {
          const renewal = adminRenewal(r);
          return renewal ? billingDate(renewal.at) : null;
        },
        sub: renewSub,
        def: { ...sortable('currentPeriodEnd'), size: 170 },
      }),
      textColumn<Row>({
        id: 'createdAt',
        header: 'Started',
        value: (r) => dateOrDash(r.createdAt),
        def: { ...sortable('createdAt'), size: 120 },
      }),
      actionsColumn<Row>({
        label: (r) => r.businessName ?? 'subscription',
        actions: (r) => [
          { label: 'Open subscription', href: openHref(r) },
          ...(r.businessId
            ? [{ label: 'Open business', href: `/admin/businesses/${r.businessId}` }]
            : []),
          { label: 'Open payer', href: `/admin/users/${r.payerId}` },
        ],
      }),
    ],
  });

  let openId = $state<string | null>(null);
  let drawerOpen = $state(false);
  // `?open=<id>` (a row, the overview's attention list) opens that drawer.
  $effect(() => {
    const id = page.url.searchParams.get('open');
    if (id && id !== openId) {
      openId = id;
      drawerOpen = true;
    }
  });
  // Closing the drawer drops `open`, so the same row opens again.
  $effect(() => {
    if (!drawerOpen && openId) {
      openId = null;
      if (page.url.searchParams.get('open')) setUrlParams(page.url, { open: null }, true);
    }
  });
</script>

<svelte:head><title>Subscriptions · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Subscriptions"
    description="One row per business. MRR is each subscription’s own monthly amount before GST; nothing here is totalled."
  >
    {#snippet meta()}{metaLine}{/snippet}
  </PageHeader>

  <div class="flex flex-col gap-4" data-sveltekit-noscroll data-sveltekit-keepfocus>
    <AdminFilters
      {list}
      label="Search subscriptions"
      searchPlaceholder="Business, payer email or id"
      dateLabel="Started"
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
          class="w-36"
          aria-label="Plan"
          options={planOptions}
          value={facet('planId')}
          onValueChange={(v) => list.set({ planId: v || null })}
        />
        <Select
          class="w-36"
          aria-label="Source"
          options={sourceOptions}
          value={facet('source')}
          onValueChange={(v) => list.set({ source: v || null })}
        />
      {/snippet}
    </AdminFilters>

    <DataTable
      {model}
      label="Subscriptions"
      status={tableStatus(section.current.status)}
      errorMessage="Couldn’t load the subscriptions. Nothing was changed."
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
      rowHref={openHref}
      rowLabel={(r) => r.businessName ?? 'Subscription without a business'}
      stickyFirstColumn
      skeletonRows={10}
      class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
    >
      {#snippet empty()}
        {#if list.view.activeFilters > 0}
          <PageEmpty
            kind="filtered"
            title="No subscriptions match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {:else}
          <PageEmpty
            kind="first-run"
            icon="billing"
            title="No subscriptions yet"
            description="Each business gets a row here when it is created."
          />
        {/if}
      {/snippet}
    </DataTable>
  </div>
</div>

<SubscriptionDrawer bind:open={drawerOpen} id={openId} {client} />
