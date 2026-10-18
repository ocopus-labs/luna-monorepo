<script lang="ts">
  import {
    fetchPrivacyRequests,
    privacyRequestKeys,
    type PrivacyRequestListParams,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    DSR_KINDS,
    DSR_KIND_LABELS,
    DSR_REGIMES,
    DSR_REGIME_LABELS,
    DSR_SUBJECT_KINDS,
    DSR_SUBJECT_KIND_LABELS,
  } from '@ocopus/domain/browser';
  import { Badge, Button, ErrorState, Field, Icon, Select } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import { listFreshness, livePoll, pageVisibility } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import LogRequestDialog from '$lib/privacy/LogRequestDialog.svelte';
  import PrivacyRequestTable from '$lib/privacy/PrivacyRequestTable.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Privacy requests (compliance PR-4): every data-subject request in the
   * ledger, newest first, with the days left before its legal deadline
   * (DPDP 90 days, GDPR 30). Staff and customer-account requests are Luna's
   * to answer; guests' requests belong to their restaurant, which sees them
   * in Settings, and appear here so nothing is missed. Filters and search
   * live in the URL; polled while visible.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();

  const list = new AdminList({
    facets: {
      state: ['active', 'closed'],
      kind: [...DSR_KINDS],
      subjectKind: [...DSR_SUBJECT_KINDS],
      regime: [...DSR_REGIMES],
      clock: ['on_track', 'alert', 'overdue'],
    },
    sortKeys: ['createdAt', 'receivedAt', 'dueAt'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as PrivacyRequestListParams);

  const result = createQuery(() => ({
    queryKey: privacyRequestKeys.adminList(query),
    queryFn: () => fetchPrivacyRequests(client, query),
    ...listFreshness,
    ...livePoll(visibility.visible),
    placeholderData: (previous) => previous,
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
  }

  const ALL = '';
  const facet = (k: string) => list.view.facets[k] ?? ALL;
  const stateOptions = [
    { value: ALL, label: 'Open and closed' },
    { value: 'active', label: 'Open' },
    { value: 'closed', label: 'Closed' },
  ];
  const kindOptions = [
    { value: ALL, label: 'Any kind' },
    ...DSR_KINDS.map((k) => ({ value: k, label: DSR_KIND_LABELS[k] })),
  ];
  const subjectOptions = [
    { value: ALL, label: 'Anyone' },
    ...DSR_SUBJECT_KINDS.map((k) => ({ value: k, label: DSR_SUBJECT_KIND_LABELS[k] })),
  ];
  const regimeOptions = [
    { value: ALL, label: 'Any law' },
    ...DSR_REGIMES.map((k) => ({ value: k, label: DSR_REGIME_LABELS[k] })),
  ];
  const clockOptions = [
    { value: ALL, label: 'Any deadline' },
    { value: 'overdue', label: 'Overdue' },
    { value: 'alert', label: 'Due soon (75 % gone)' },
    { value: 'on_track', label: 'On track' },
  ];

  let logging = $state(false);
  const open = (id: string) => goto(`/admin/privacy-requests/${id}`);
</script>

<svelte:head><title>Privacy requests · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Privacy requests"
    lead="People asking for a copy of their data, a correction, erasure, or with a grievance. The law gives 90 days (30 under GDPR); we email at 75 %."
  >
    {#snippet actions()}
      <Button variant="outline" onclick={() => (logging = true)}
        ><Icon name="plus" /> Log a request</Button
      >
    {/snippet}
  </PageHeader>

  <ListToolbar
    {list}
    label="Filter privacy requests"
    searchPlaceholder="Reference or id"
    dateLabel="Received"
    total={result.data?.total}
    noun={['request', 'requests']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-40">
        <Field.Label>State</Field.Label>
        <Select
          options={stateOptions}
          value={facet('state')}
          onValueChange={(v) => list.set({ state: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-44">
        <Field.Label>Deadline</Field.Label>
        <Select
          options={clockOptions}
          value={facet('clock')}
          onValueChange={(v) => list.set({ clock: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Kind</Field.Label>
        <Select
          options={kindOptions}
          value={facet('kind')}
          onValueChange={(v) => list.set({ kind: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-44">
        <Field.Label>Who</Field.Label>
        <Select
          options={subjectOptions}
          value={facet('subjectKind')}
          onValueChange={(v) => list.set({ subjectKind: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-40">
        <Field.Label>Law</Field.Label>
        <Select
          options={regimeOptions}
          value={facet('regime')}
          onValueChange={(v) => list.set({ regime: v || null })}
        />
      </Field.Root>
    {/snippet}
    {#snippet meta()}
      {#if result.data && result.data.overdueCount > 0}
        <Badge tone="destructive">{result.data.overdueCount} overdue</Badge>
      {/if}
      {#if result.data && result.data.openCount > 0}
        <Badge tone="warning">{result.data.openCount} open</Badge>
      {/if}
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading privacy requests"
      headers={['Request', 'Business', 'Received', 'Days left', 'Status']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the privacy requests"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="privacy" title="No privacy requests" />
  {:else if result.data}
    <PrivacyRequestTable
      data={result.data}
      {list}
      showBusiness
      fetching={result.isFetching && !result.isRefetching}
      hrefOf={(id) => `/admin/privacy-requests/${id}`}
      onOpen={open}
    />
    <Pager
      page={result.data.page}
      totalPages={result.data.totalPages}
      onPage={(p) => list.setPage(p)}
    />
  {/if}
</div>

<LogRequestDialog bind:open={logging} {client} onCreated={(id) => open(id)} />
