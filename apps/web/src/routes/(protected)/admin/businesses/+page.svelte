<script lang="ts">
  import {
    adminBillingView,
    adminConsoleKeys,
    adminExportPath,
    bulkAdminBusinesses,
    fetchAdminBusinesses,
    fetchAdminPlans,
    type AdminBusinessQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { BUSINESS_TYPES } from '@ocopus/domain';
  import {
    Button,
    Checkbox,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    StatusBadge,
    Table,
    toast,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { businessStatusView, businessTypeLabel, dateOrDash } from '$lib/admin/format';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa02 Businesses (platform-admin §15.1): every business with its owner,
   * plan and billing state; filters in the URL (status incl. deleted, every
   * business type, plan, billing status); bulk suspend/activate up to 50
   * (over 10 asks for step-up); export streams the filtered list as CSV.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const query = $derived.by((): AdminBusinessQuery => {
    const p = page.url.searchParams;
    return {
      page: pageParam(page.url),
      status: p.get('status'),
      type: p.get('type'),
      plan: p.get('plan'),
      billingStatus: p.get('billing'),
      search: p.get('q'),
    };
  });

  const list = createQuery(() => ({
    queryKey: adminConsoleKeys.businesses(query),
    queryFn: () => fetchAdminBusinesses(client, query),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  const plans = createQuery(() => ({
    queryKey: adminConsoleKeys.plans(),
    queryFn: () => fetchAdminPlans(client),
  }));

  const ALL = '';
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    { value: 'active', label: 'Active' },
    { value: 'suspended', label: 'Suspended' },
    { value: 'deleted', label: 'Deleted' },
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

  const set = (next: Record<string, string | null>, keepPage = false) =>
    setUrlParams(page.url, next, keepPage);

  let search = $state(page.url.searchParams.get('q') ?? '');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    search = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => set({ q: value.trim() || null }), 300);
  }
  const filtered = $derived(
    !!(query.status || query.type || query.plan || query.billingStatus || query.search),
  );

  const selected = new SvelteSet<string>();
  const rows = $derived(list.data?.data ?? []);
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
    await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
    toast.success(
      `${r.processed} ${r.processed === 1 ? 'business' : 'businesses'} ${bulkAction === 'suspend' ? 'suspended' : 'activated'}`,
      r.failed ? { description: `${r.failed} couldn’t be changed.` } : undefined,
    );
  }

  const exportHref = $derived(
    adminExportPath('businesses', {
      status: query.status,
      type: query.type,
      plan: query.plan,
      billingStatus: query.billingStatus,
      search: query.search,
    }),
  );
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

  <div class="flex flex-wrap items-end gap-3 pb-5" role="search" aria-label="Filter businesses">
    <Field.Root class="w-full max-w-xs">
      <Field.Label>Search</Field.Label>
      <Input
        type="search"
        value={search}
        placeholder="Name or slug"
        oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Status</Field.Label>
      <Select
        options={statusOptions}
        value={query.status ?? ALL}
        onValueChange={(v) => set({ status: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Type</Field.Label>
      <Select
        options={typeOptions}
        value={query.type ?? ALL}
        onValueChange={(v) => set({ type: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Plan</Field.Label>
      <Select
        options={planOptions}
        value={query.plan ?? ALL}
        onValueChange={(v) => set({ plan: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-44">
      <Field.Label>Billing</Field.Label>
      <Select
        options={billingOptions}
        value={query.billingStatus ?? ALL}
        onValueChange={(v) => set({ billing: v || null })}
      />
    </Field.Root>
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => {
          search = '';
          set({ q: null, status: null, type: null, plan: null, billing: null });
        }}>Clear filters</Button
      >
    {/if}
  </div>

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
      headers={['Business', 'Owner', 'Plan', 'Billing', 'Status', 'Created']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the businesses"
      message={section.current.error.message}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="businesses"
      title={filtered ? 'No businesses match' : 'No businesses yet'}
      description={filtered
        ? 'Try other filters, or clear the search.'
        : 'Businesses appear here when owners create them.'}
    />
  {:else if list.data}
    {@const result = list.data}
    <Table.Root
      label="Businesses, page {result.page} of {Math.max(1, result.totalPages)}"
      rowNavigation
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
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
          <Table.Head>Business</Table.Head>
          <Table.Head>Owner</Table.Head>
          <Table.Head>Plan</Table.Head>
          <Table.Head>Billing</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Created</Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each result.data as b (b.id)}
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
              <div class="flex flex-col items-start">
                <a
                  href="/admin/businesses/{b.id}"
                  class="inline-flex min-h-11 items-center text-sm font-medium text-foreground hover:underline"
                  data-row-primary>{b.name}</a
                >
                <span class="text-xs text-muted-foreground">{businessTypeLabel(b.type)}</span>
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
    <Pager
      page={result.page}
      totalPages={result.totalPages}
      total={result.total}
      noun={['business', 'businesses']}
      onPage={(p) => set({ page: String(p) }, true)}
    />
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
