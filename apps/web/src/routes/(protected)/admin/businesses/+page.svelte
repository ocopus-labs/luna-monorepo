<script lang="ts">
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import {
    adminBillingView,
    adminConsoleKeys,
    adminExportPath,
    bulkAdminBusinesses,
    fetchAdminBusinesses,
    fetchAdminPlans,
    invalidateAdmin,
    type AdminBusinessQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { BUSINESS_STATUSES, BUSINESS_TYPES } from '@ocopus/domain/browser';
  import {
    Button,
    Checkbox,
    ErrorState,
    Field,
    Icon,
    Select,
    StatusBadge,
    Table,
    toast,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { businessStatusView, businessTypeLabel, dateOrDash } from '$lib/admin/format';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { exportFilters, listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa02 Businesses (platform-admin §15.1): every business with its owner,
   * plan and billing state, newest first. The server sorts, filters and
   * pages; the view lives in the URL (status incl. deleted, every business
   * type, plan, billing status, created in an IST range, and a search over
   * name, slug, owner email or id). Bulk suspend/activate up to 50 (over 10
   * asks for step-up); export streams the filtered list as CSV.
   */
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
    queryKey: adminConsoleKeys.plans(),
    queryFn: () => fetchAdminPlans(client),
  }));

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
    { value: 'active', label: 'Active' },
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

  const selected = new SvelteSet<string>();
  const rows = $derived(result.data?.data ?? []);
  const allOnPage = $derived(rows.length > 0 && rows.every((r) => selected.has(r.id)));
  function toggle(id: string, on: boolean) {
    if (on) selected.add(id);
    else selected.delete(id);
  }
  function toggleAll(on: boolean) {
    for (const r of rows) toggle(r.id, on);
  }

  let bulkAction = $state<'suspend' | 'activate' | null>(null);
  let bulkOpen = $state(false);
  async function runBulk() {
    if (!bulkAction) return;
    const ids = [...selected];
    const r = await withStepUp(() => bulkAdminBusinesses(client, ids, bulkAction!));
    selected.clear();
    await invalidateAdmin(queryClient);
    toast.success(
      `${r.processed} ${r.processed === 1 ? 'business' : 'businesses'} ${bulkAction === 'suspend' ? 'suspended' : 'activated'}`,
      r.failed ? { description: `${r.failed} couldn’t be changed.` } : undefined,
    );
  }

  const exportHref = $derived(adminExportPath('businesses', exportFilters(list.filterParams)));
</script>

<svelte:head><title>Businesses · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Businesses"
    lead="Every business on the platform with its owner, plan and billing state. Each business is billed on its own."
  >
    {#snippet actions()}
      <Button variant="outline" href={exportHref} download
        ><Icon name="download" /> Export CSV</Button
      >
    {/snippet}
  </PageHeader>

  <ListToolbar
    {list}
    label="Filter businesses"
    searchPlaceholder="Name, slug, owner email or id"
    dateLabel="Created"
    total={result.data?.total}
    noun={['business', 'businesses']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-36">
        <Field.Label>Status</Field.Label>
        <Select
          options={statusOptions}
          value={facet('status')}
          onValueChange={(v) => list.set({ status: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Type</Field.Label>
        <Select
          options={typeOptions}
          value={facet('type')}
          onValueChange={(v) => list.set({ type: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Plan</Field.Label>
        <Select
          options={planOptions}
          value={facet('plan')}
          onValueChange={(v) => list.set({ plan: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Billing</Field.Label>
        <Select
          options={billingOptions}
          value={facet('billingStatus')}
          onValueChange={(v) => list.set({ billingStatus: v || null })}
        />
      </Field.Root>
    {/snippet}
  </ListToolbar>

  {#if selected.size > 0}
    <div
      class="mb-3 flex flex-wrap items-center gap-3 rounded-xl bg-muted px-4 py-2.5"
      role="region"
      aria-label="Bulk actions"
    >
      <p class="text-sm font-medium tabular-nums">
        {selected.size} selected{selected.size > 50 ? ' (at most 50 at a time)' : ''}
      </p>
      <div class="ml-auto flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={selected.size > 50}
          onclick={() => {
            bulkAction = 'activate';
            bulkOpen = true;
          }}><Icon name="reactivate" size={16} /> Activate</Button
        >
        <Button
          size="sm"
          variant="destructive"
          disabled={selected.size > 50}
          onclick={() => {
            bulkAction = 'suspend';
            bulkOpen = true;
          }}><Icon name="suspend" size={16} /> Suspend</Button
        >
        <Button size="sm" variant="ghost" onclick={() => selected.clear()}>Clear</Button>
      </div>
    </div>
  {/if}

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading businesses"
      headers={['', 'Business', 'Owner', 'Plan', 'Billing', 'Status', 'Created']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the businesses"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty
      {list}
      icon="businesses"
      title="No businesses yet"
      description="Businesses appear here when owners create them."
    />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Businesses, page {data.page} of {Math.max(1, data.totalPages)}"
      rowNavigation
      class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head class="w-10">
            <Checkbox
              checked={allOnPage}
              onCheckedChange={(v) => toggleAll(v === true)}
              aria-label="Select every business on this page"
            />
          </Table.Head>
          <SortHead {list} key="name" label="Business" first="asc" />
          <Table.Head>Owner</Table.Head>
          <Table.Head>Plan</Table.Head>
          <Table.Head>Billing</Table.Head>
          <SortHead {list} key="status" label="Status" first="asc" />
          <SortHead {list} key="createdAt" label="Created" />
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as b (b.id)}
          {@const billing = adminBillingView(b.billing)}
          {@const status = businessStatusView(b.status)}
          <Table.Row>
            <Table.Cell>
              <Checkbox
                checked={selected.has(b.id)}
                onCheckedChange={(v) => toggle(b.id, v === true)}
                aria-label="Select {b.name}"
              />
            </Table.Cell>
            <Table.Cell class="h-14 py-2">
              <div class="flex items-center gap-3">
                <BusinessMark name={b.name} logo={b.logo} size="sm" />
                <div class="flex min-w-0 flex-col items-start">
                  <a
                    href="/admin/businesses/{b.id}"
                    class="inline-flex min-h-11 items-center text-sm font-medium text-foreground hover:underline"
                    data-row-primary>{b.name}</a
                  >
                  <span class="text-xs text-muted-foreground">{businessTypeLabel(b.type)}</span>
                </div>
              </div>
            </Table.Cell>
            <Table.Cell class="text-sm">
              {#if b.owner}
                <a
                  href="/admin/users/{b.owner.id}"
                  class="inline-flex min-h-11 items-center hover:underline"
                  >{b.owner.name || b.owner.email}</a
                >
              {:else}<span class="text-muted-foreground">—</span>{/if}
            </Table.Cell>
            <Table.Cell class="text-sm font-medium">{b.billing.plan}</Table.Cell>
            <Table.Cell><StatusBadge tone={billing.tone} label={billing.label} /></Table.Cell>
            <Table.Cell><StatusBadge tone={status.tone} label={status.label} /></Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{dateOrDash(b.createdAt)}</Table.Cell
            >
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</div>

<ConfirmDialog
  bind:open={bulkOpen}
  title={bulkAction === 'suspend'
    ? `Suspend ${selected.size} ${selected.size === 1 ? 'business' : 'businesses'}?`
    : `Activate ${selected.size} ${selected.size === 1 ? 'business' : 'businesses'}?`}
  description={bulkAction === 'suspend'
    ? 'Their teams lose access at once; billing is not changed. Each business is changed on its own, and any that fail are listed.'
    : 'Their teams get access back at once.'}
  confirmLabel={bulkAction === 'suspend' ? 'Suspend' : 'Activate'}
  tone={bulkAction === 'suspend' ? 'destructive' : 'primary'}
  onConfirm={runBulk}
>
  {#if selected.size > 10}
    <p class="text-muted-foreground">
      More than 10 at once: you’ll be asked for a code from your authenticator app.
    </p>
  {/if}
</ConfirmDialog>
