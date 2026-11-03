<script lang="ts">
  import {
    fetchPrivacyRequests,
    formatDate,
    privacyRequestKeys,
    type PrivacyRequestList,
    type PrivacyRequestListParams,
    type PrivacyRequestRow,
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
  import {
    Button,
    Cell,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Select,
    createDataTable,
    renderComponent,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import {
    listFreshness,
    listMeta,
    livePoll,
    pageVisibility,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import LogRequestDialog from '$lib/privacy/LogRequestDialog.svelte';
  import {
    clockLabel,
    daysRemainingLabel,
    kindLabel,
    statusLabel,
    subjectKindLabel,
  } from '$lib/privacy/labels';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Privacy requests (compliance PR-4; UI-4g List): every data-subject
   * request in the ledger, newest first, with the days left before its
   * legal deadline (DPDP 90 days, GDPR 30). Staff and customer-account
   * requests are Luna's to answer; guests' requests belong to their
   * business, which sees them in Settings, and appear here so nothing is
   * missed. Filters and search live in the URL; polled while visible. State
   * and deadline share one filter ("Overdue" means open and past due).
   */
  type Row = PrivacyRequestRow;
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
    placeholderData: (previous: PrivacyRequestList | undefined) => previous,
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
  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['request', 'requests'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
      extra: result.data
        ? [
            result.data.openCount > 0 ? `${result.data.openCount} open` : null,
            result.data.overdueCount > 0 ? `${result.data.overdueCount} overdue` : null,
          ]
            .filter(Boolean)
            .join(' · ') || null
        : null,
    }),
  );
  const firstRun = $derived(section.current.status === 'empty' && list.view.activeFilters === 0);

  const ALL = '';
  const facet = (k: string) => list.view.facets[k] ?? ALL;
  /** State and the deadline clock as one choice. */
  const progressOptions = [
    { value: ALL, label: 'Open or closed' },
    { value: 'active', label: 'Open' },
    { value: 'overdue', label: 'Open, overdue' },
    { value: 'alert', label: 'Open, due soon' },
    { value: 'on_track', label: 'Open, on track' },
    { value: 'closed', label: 'Closed' },
  ];
  const progress = $derived(facet('clock') || facet('state'));
  function setProgress(v: string) {
    if (v === 'active' || v === 'closed') list.set({ state: v, clock: null });
    else if (v) list.set({ state: 'active', clock: v });
    else list.set({ state: null, clock: null });
  }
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

  let logging = $state(false);
  const open = (id: string) => goto(`/admin/privacy-requests/${id}`);

  const rows = $derived(result.data?.data ?? []);
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    // The API's page size (`limit`), never a guess: it differs per list.
    features: { sorting: true, pagination: { pageSizes: [20] } },
    ...list.table(() => result.data?.limit ?? 20),
    columns: [
      textColumn<Row>({
        id: 'kind',
        header: 'Request',
        value: (r) => kindLabel(r.kind),
        sub: (r) => `${r.reference} · ${subjectKindLabel(r.subjectKind)}`,
        // Exceptions only: "Days left" already says closed or not started.
        tag: (r) =>
          r.status === 'rejected' || r.status === 'withdrawn' ? statusLabel(r.status) : null,
        primary: true,
        def: { enableSorting: false, size: 260 },
      }),
      textColumn<Row>({
        id: 'business',
        header: 'Business',
        value: (r) => r.businessName ?? 'Luna',
        sub: (r) => (r.businessName ? 'They answer it' : 'We answer it'),
        def: { enableSorting: false, size: 210 },
      }),
      textColumn<Row>({
        id: 'receivedAt',
        header: 'Received',
        value: (r) => (r.receivedAt ? formatDate(r.receivedAt) : 'Not verified yet'),
        def: { enableSorting: list.sortable('receivedAt'), sortDescFirst: true, size: 140 },
      }),
      {
        id: 'dueAt',
        header: 'Days left',
        enableSorting: list.sortable('dueAt'),
        sortDescFirst: false,
        size: 150,
        meta: { label: 'Days left' },
        cell: ({ row }) => {
          const c = row.original.clock;
          const running = c.state !== 'not_started' && c.state !== 'closed';
          return renderComponent(Cell, {
            value: running ? daysRemainingLabel(c.daysRemaining) : clockLabel(c.state),
            tone:
              c.state === 'overdue' ? 'destructive' : c.state === 'alert' ? 'warning' : 'default',
            quiet: !running,
          });
        },
      } satisfies ColumnDef<Row>,
    ],
  });
</script>

<svelte:head><title>Privacy requests · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Privacy requests"
    description="People asking for a copy of their data, a correction, erasure, or with a grievance. The law gives 90 days (30 under GDPR); we email at 75 %."
  >
    {#snippet meta()}{#if !firstRun}{metaLine}{/if}{/snippet}
    {#snippet actions()}
      {#if !firstRun}
        <Button variant="outline" onclick={() => (logging = true)}
          ><Icon name="plus" size={16} /> Log a request</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="privacy"
      title="No privacy requests yet"
      description="Requests from the public form land here on their own. Log one that came by email, phone or in person, and its deadline starts."
      action={{ label: 'Log a request', icon: 'plus', onclick: () => (logging = true) }}
    />
  {:else}
    <div class="flex flex-col gap-4">
      <AdminFilters
        {list}
        label="Search privacy requests by reference"
        searchPlaceholder="Reference"
        dateLabel="Received"
        fetching={result.isFetching}
        onRefresh={refresh}
      >
        {#snippet filters()}
          <Select
            class="w-44"
            aria-label="Open or closed"
            options={progressOptions}
            value={progress}
            onValueChange={setProgress}
          />
          <Select
            class="w-40"
            aria-label="Kind"
            options={kindOptions}
            value={facet('kind')}
            onValueChange={(v) => list.set({ kind: v || null })}
          />
          <Select
            class="w-44"
            aria-label="Who"
            options={subjectOptions}
            value={facet('subjectKind')}
            onValueChange={(v) => list.set({ subjectKind: v || null })}
          />
          <Select
            class="w-32"
            aria-label="Law"
            options={regimeOptions}
            value={facet('regime')}
            onValueChange={(v) => list.set({ regime: v || null })}
          />
        {/snippet}
      </AdminFilters>

      <DataTable
        {model}
        label="Privacy requests"
        status={tableStatus(section.current.status)}
        errorMessage="Couldn’t load the privacy requests. Deadline reminders still go out by email."
        onRetry={() => result.refetch()}
        retrying={result.isFetching}
        rowHref={(r) => `/admin/privacy-requests/${r.id}`}
        rowLabel={(r) => `${kindLabel(r.kind)} ${r.reference}`}
        stickyFirstColumn
        skeletonRows={6}
        class={result.isFetching && !result.isPending && !result.isRefetching
          ? 'opacity-70 transition-opacity'
          : ''}
      >
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title="No requests match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {/snippet}
      </DataTable>
    </div>
  {/if}
</div>

<LogRequestDialog bind:open={logging} {client} onCreated={(id) => open(id)} />
