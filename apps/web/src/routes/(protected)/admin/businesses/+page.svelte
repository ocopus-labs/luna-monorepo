<script lang="ts">
  import {
    adminBillingView,
    adminConsoleKeys,
    adminExportPath,
    bulkAdminBusinesses,
    fetchAdminBusinesses,
    fetchAdminPlans,
    invalidateAdmin,
    type AdminBusinessList,
    type AdminBusinessQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { BUSINESS_STATUSES, BUSINESS_TYPES } from '@ocopus/domain/browser';
  import {
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    createDataTable,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { businessStatusView, businessTypeLabel, dateOrDash } from '$lib/admin/format';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import {
    exportFilters,
    listFreshness,
    listMeta,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa02 Businesses (platform-admin §15.1; UI-4g List): every business with
   * its owner, plan and billing state, newest first. The server sorts,
   * filters and pages; the view lives in the URL (status incl. deleted,
   * every business type, plan, billing status, created in an IST range, and
   * a search over name, slug, owner email or id). Bulk suspend/activate up
   * to 50 (over 10 asks for step-up); export streams the filtered list.
   */
  type Row = AdminBusinessList['data'][number];
  const PAGE_SIZE = 25;
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const BILLING_STATUSES = ['active', 'trialing', 'past_due', 'on_hold'] as const;
  const list = new AdminList({
    facets: {
      status: BUSINESS_STATUSES,
      type: Object.values(BUSINESS_TYPES),
      plan: /^[a-z0-9-]{1,64}$/,
      billingStatus: BILLING_STATUSES,
    },
    sortKeys: ['createdAt', 'updatedAt', 'name', 'status', 'type'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminBusinessQuery);

  const result = createQuery(() => ({
    queryKey: adminConsoleKeys.businesses(query),
    queryFn: () => fetchAdminBusinesses(client, query),
    ...listFreshness,
    placeholderData: (previous: AdminBusinessList | undefined) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  const plans = createQuery(() => ({
    queryKey: adminConsoleKeys.plans(),
    queryFn: () => fetchAdminPlans(client),
  }));

  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['business', 'businesses'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
    }),
  );

  function refresh() {
    list.release();
    void result.refetch();
  }

  const ALL = '';
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    ...BUSINESS_STATUSES.map((s) => ({ value: s, label: businessStatusView(s).label })),
  ];
  const typeOptions = [
    { value: ALL, label: 'Any type' },
    ...Object.values(BUSINESS_TYPES).map((t) => ({ value: t, label: businessTypeLabel(t) })),
  ];
  const billingOptions = [
    { value: ALL, label: 'Any billing' },
    { value: 'active', label: 'Paying' },
    { value: 'trialing', label: 'Trial' },
    { value: 'past_due', label: 'Payment failed' },
    { value: 'on_hold', label: 'On hold' },
  ];
  const planOptions = $derived([
    { value: ALL, label: 'Any plan' },
    ...(plans.data ?? []).map((p) => ({
      value: p.slug,
      label: p.version > 1 ? `${p.displayName} (v${p.version})` : p.displayName,
    })),
  ]);
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const rows = $derived(result.data?.data ?? []);

  /** The plan, with the billing state only when it says more than "Active". */
  const billingSub = (b: Row) => {
    const v = adminBillingView(b.billing);
    if (b.billing.status === 'past_due' || b.billing.status === 'on_hold') return null;
    if (v.label === b.billing.plan) return null;
    return v.label === 'Active' ? 'Paying' : v.label;
  };
  const billingException = (b: Row) =>
    b.billing.status === 'past_due' || b.billing.status === 'on_hold'
      ? adminBillingView(b.billing).label
      : null;
  /** Status is an exception column: only suspended or deleted say anything. */
  const statusException = (b: Row) =>
    b.status === 'active' ? null : businessStatusView(b.status).label;

  const sortable = (id: string) => ({
    enableSorting: list.sortable(id),
    sortDescFirst: id === 'createdAt',
  });

  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (b) => b.id,
    mode: 'server',
    features: { sorting: true, selection: true, pagination: { pageSizes: [PAGE_SIZE] } },
    ...list.table(() => result.data?.limit ?? PAGE_SIZE),
    columns: [
      textColumn<Row>({
        id: 'name',
        header: 'Business',
        value: (b) => b.name,
        sub: (b) => businessTypeLabel(b.type),
        tag: statusException,
        primary: true,
        def: { ...sortable('name'), size: 280 },
      }),
      textColumn<Row>({
        id: 'owner',
        header: 'Owner',
        value: (b) => (b.owner ? b.owner.name || b.owner.email : null),
        // The name only: sign-in emails are on the owner's page and the search finds them.
        def: { enableSorting: false, size: 220 },
      }),
      textColumn<Row>({
        id: 'plan',
        header: 'Plan',
        value: (b) => b.billing.plan,
        sub: billingSub,
        tag: billingException,
        def: { enableSorting: false, size: 170 },
      }),
      textColumn<Row>({
        id: 'createdAt',
        header: 'Created',
        value: (b) => dateOrDash(b.createdAt),
        def: { ...sortable('createdAt'), size: 130 },
      }),
      actionsColumn<Row>({
        label: (b) => b.name,
        actions: (b) => [
          { label: 'Open business', href: `/admin/businesses/${b.id}` },
          ...(b.owner ? [{ label: 'Open owner', href: `/admin/users/${b.owner.id}` }] : []),
          { label: 'Billing', href: `/admin/businesses/${b.id}?tab=billing` },
        ],
      }),
    ],
  });

  let bulkAction = $state<'suspend' | 'activate' | null>(null);
  let bulkOpen = $state(false);
  let bulkIds = $state<string[]>([]);
  function askBulk(action: 'suspend' | 'activate', ids: string[]) {
    bulkAction = action;
    bulkIds = ids;
    bulkOpen = true;
  }
  async function runBulk() {
    if (!bulkAction) return;
    const action = bulkAction;
    const r = await withStepUp(() => bulkAdminBusinesses(client, bulkIds, action));
    model.clearSelection();
    await invalidateAdmin(queryClient);
    toast.success(
      `${r.processed} ${r.processed === 1 ? 'business' : 'businesses'} ${action === 'suspend' ? 'suspended' : 'activated'}`,
      r.failed ? { description: `${r.failed} couldn’t be changed.` } : undefined,
    );
  }

  const exportHref = $derived(adminExportPath('businesses', exportFilters(list.filterParams)));
</script>

<svelte:head><title>Businesses · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Businesses"
    description="Every business on the platform with its owner, plan and billing. Each business is billed on its own."
  >
    {#snippet meta()}{metaLine}{/snippet}
    {#snippet actions()}
      <Button variant="outline" href={exportHref} download
        ><Icon name="download" size={16} /> Export CSV</Button
      >
    {/snippet}
  </PageHeader>

  <div class="flex flex-col gap-4">
    <AdminFilters
      {list}
      label="Search businesses"
      searchPlaceholder="Name, link name, owner email or id"
      dateLabel="Created"
      fetching={result.isFetching}
      onRefresh={refresh}
    >
      {#snippet filters()}
        <Select
          class="w-36"
          aria-label="Status"
          options={statusOptions}
          value={facet('status')}
          onValueChange={(v) => list.set({ status: v || null })}
        />
        <Select
          class="w-40"
          aria-label="Type"
          options={typeOptions}
          value={facet('type')}
          onValueChange={(v) => list.set({ type: v || null })}
        />
        <Select
          class="w-36"
          aria-label="Plan"
          options={planOptions}
          value={facet('plan')}
          onValueChange={(v) => list.set({ plan: v || null })}
        />
        <Select
          class="w-40"
          aria-label="Billing"
          options={billingOptions}
          value={facet('billingStatus')}
          onValueChange={(v) => list.set({ billingStatus: v || null })}
        />
      {/snippet}
    </AdminFilters>

    <DataTable
      {model}
      label="Businesses"
      status={tableStatus(section.current.status)}
      errorMessage="Couldn’t load the businesses. Nothing was changed."
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
      rowHref={(b) => `/admin/businesses/${b.id}`}
      rowLabel={(b) => b.name}
      stickyFirstColumn
      selectionPlacement="toolbar"
      skeletonRows={10}
      class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
    >
      {#snippet empty()}
        {#if list.view.activeFilters > 0}
          <PageEmpty
            kind="filtered"
            title="No businesses match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {:else}
          <PageEmpty
            kind="first-run"
            icon="businesses"
            title="No businesses yet"
            description="Businesses appear here as soon as an owner creates one."
          />
        {/if}
      {/snippet}
      {#snippet selectionBar({ count, ids })}
        {#if count > 50}
          <span class="text-sm">At most 50 at a time</span>
        {/if}
        <Button
          size="sm"
          variant="ghost"
          disabled={count > 50}
          onclick={() => askBulk('activate', ids)}
          ><Icon name="reactivate" size={16} /> Activate</Button
        >
        <Button
          size="sm"
          variant="ghost"
          class="text-destructive"
          disabled={count > 50}
          onclick={() => askBulk('suspend', ids)}><Icon name="suspend" size={16} /> Suspend</Button
        >
      {/snippet}
    </DataTable>
  </div>
</div>

<ConfirmDialog
  bind:open={bulkOpen}
  title={bulkAction === 'suspend'
    ? `Suspend ${bulkIds.length} ${bulkIds.length === 1 ? 'business' : 'businesses'}?`
    : `Activate ${bulkIds.length} ${bulkIds.length === 1 ? 'business' : 'businesses'}?`}
  description={bulkAction === 'suspend'
    ? 'Their teams lose access at once; billing is not changed. Each business is changed on its own, and any that fail are listed.'
    : 'Their teams get access back at once.'}
  confirmLabel={bulkAction === 'suspend' ? 'Suspend' : 'Activate'}
  tone={bulkAction === 'suspend' ? 'destructive' : 'primary'}
  onConfirm={runBulk}
>
  {#if bulkIds.length > 10}
    <p class="text-muted-foreground">
      More than 10 at once: you’ll be asked for a code from your authenticator app.
    </p>
  {/if}
</ConfirmDialog>
