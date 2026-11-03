<script lang="ts">
  import {
    clockDistance,
    fetchSecurityIncidents,
    formatDateTime,
    incidentKeys,
    type SecurityIncidentList,
    type SecurityIncidentListParams,
    type SecurityIncidentRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useNow } from '@ocopus/client-core/svelte';
  import {
    INCIDENT_SEVERITIES,
    INCIDENT_SEVERITY_LABELS,
    INCIDENT_STATUSES,
    INCIDENT_STATUS_LABELS,
    type IncidentSeverity,
    type IncidentStatus,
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
  import IncidentCreateDialog from '$lib/admin/incidents/IncidentCreateDialog.svelte';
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
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Breach register (compliance PR-6, docs/compliance/incident-runbook.md;
   * UI-4g List): every security incident, newest first, with the clock
   * that runs out soonest (CERT-In 6 h, owners 24 h, Board 72 h). The
   * server filters by status, severity and drill and searches the
   * reference or title; the query lives in the URL. Polled every 30 s
   * while visible, since a clock is the point. A row opens the incident.
   */
  type Row = SecurityIncidentRow;
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();
  const now = useNow(30_000);

  const list = new AdminList({
    facets: {
      status: [...INCIDENT_STATUSES],
      severity: [...INCIDENT_SEVERITIES],
      drill: ['true', 'false'],
    },
    sortKeys: ['createdAt', 'awareAt', 'severity'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as SecurityIncidentListParams);

  const result = createQuery(() => ({
    queryKey: incidentKeys.list(query),
    queryFn: () => fetchSecurityIncidents(client, query),
    ...listFreshness,
    ...livePoll(visibility.visible),
    placeholderData: (previous: SecurityIncidentList | undefined) => previous,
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
      noun: ['incident', 'incidents'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
      extra: result.data && result.data.openCount > 0 ? `${result.data.openCount} open` : null,
    }),
  );
  const firstRun = $derived(section.current.status === 'empty' && list.view.activeFilters === 0);

  const ALL = '';
  /** "Sev 2 · Likely breach" → "Sev 2" and "Likely breach". */
  const sevParts = (s: string) => {
    const [short = s, words = null] = (INCIDENT_SEVERITY_LABELS[s as IncidentSeverity] ?? s).split(
      ' · ',
    );
    return { short, words };
  };
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    ...INCIDENT_STATUSES.map((s) => ({ value: s, label: INCIDENT_STATUS_LABELS[s] })),
  ];
  const severityOptions = [
    { value: ALL, label: 'Any severity' },
    ...INCIDENT_SEVERITIES.map((s) => ({ value: s, label: INCIDENT_SEVERITY_LABELS[s] })),
  ];
  const drillOptions = [
    { value: ALL, label: 'Incidents and drills' },
    { value: 'false', label: 'Real incidents' },
    { value: 'true', label: 'Drills' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  let creating = $state(false);
  const open = (id: string) => goto(`/admin/incidents/${id}`);

  /** The clock that runs out soonest, in words: "CERT-In report · 2 h left". */
  function deadline(i: Row): { value: string | null; sub: string | null; overdue: boolean } {
    const next = i.nextClock;
    const distance = next?.dueAt ? clockDistance(next.dueAt, now.current) : null;
    if (!next || !distance) return { value: null, sub: null, overdue: false };
    return {
      value: next.label,
      sub: `${distance.text}${i.overdueClocks > 1 ? ` · ${i.overdueClocks} overdue` : ''}`,
      overdue: distance.overdue,
    };
  }

  const rows = $derived(result.data?.data ?? []);
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (i) => i.id,
    mode: 'server',
    // The API's page size (`limit`), never a guess: it differs per list.
    features: { sorting: true, pagination: { pageSizes: [20] } },
    ...list.table(() => result.data?.limit ?? 20),
    columns: [
      textColumn<Row>({
        id: 'title',
        header: 'Incident',
        value: (i) => i.title,
        sub: (i) =>
          `${i.reference} · ${i.affectedBusinessCount === 0 ? 'no business named' : `${i.affectedBusinessCount} ${i.affectedBusinessCount === 1 ? 'business' : 'businesses'}`}`,
        tag: (i) => (i.drill ? 'Drill' : null),
        primary: true,
        def: { enableSorting: false, size: 280 },
      }),
      textColumn<Row>({
        id: 'severity',
        header: 'Severity',
        value: (i) => sevParts(i.severity).short,
        sub: (i) => sevParts(i.severity).words,
        def: { enableSorting: list.sortable('severity'), size: 170 },
      }),
      textColumn<Row>({
        id: 'status',
        header: 'Status',
        // Closed incidents say nothing; open, contained and resolved ones are what to act on.
        value: (i) =>
          i.status === 'closed'
            ? null
            : (INCIDENT_STATUS_LABELS[i.status as IncidentStatus] ?? i.status),
        def: { enableSorting: false, size: 110 },
      }),
      {
        id: 'deadline',
        header: 'Next deadline',
        enableSorting: false,
        size: 190,
        meta: { label: 'Next deadline' },
        cell: ({ row }) => {
          const d = deadline(row.original);
          return renderComponent(Cell, {
            value: d.value,
            sub: d.sub,
            tone: d.overdue ? 'destructive' : 'default',
          });
        },
      } satisfies ColumnDef<Row>,
      textColumn<Row>({
        id: 'awareAt',
        header: 'Confirmed',
        value: (i) => formatDateTime(i.awareAt),
        def: { enableSorting: list.sortable('awareAt'), sortDescFirst: true, size: 140 },
      }),
    ],
  });
</script>

<svelte:head><title>Incidents · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Incidents"
    description="The breach register. Log an incident as soon as it’s suspected: CERT-In’s six hours run from when we first notice it."
  >
    {#snippet meta()}{#if !firstRun}{metaLine}{/if}{/snippet}
    {#snippet actions()}
      {#if !firstRun}
        <Button onclick={() => (creating = true)}
          ><Icon name="plus" size={16} /> Log incident</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="security"
      title="No incidents logged"
      description="When a breach is suspected, log it here first. The register then runs the clocks: CERT-In in 6 hours, affected owners in 24, the Board in 72. Drills are logged the same way and marked as drills."
      action={{ label: 'Log incident', icon: 'plus', onclick: () => (creating = true) }}
    />
  {:else}
    <div class="flex flex-col gap-4">
      <AdminFilters
        {list}
        label="Search incidents by reference or title"
        searchPlaceholder="Reference or title"
        dateLabel="Logged"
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
            class="w-44"
            aria-label="Severity"
            options={severityOptions}
            value={facet('severity')}
            onValueChange={(v) => list.set({ severity: v || null })}
          />
          <Select
            class="w-52"
            aria-label="Incidents or drills"
            options={drillOptions}
            value={facet('drill')}
            onValueChange={(v) => list.set({ drill: v || null })}
          />
        {/snippet}
      </AdminFilters>

      <DataTable
        {model}
        label="Incidents"
        status={tableStatus(section.current.status)}
        errorMessage="Couldn’t load the register. If a breach is going on, follow the runbook and log it as soon as this loads."
        onRetry={() => result.refetch()}
        retrying={result.isFetching}
        rowHref={(i) => `/admin/incidents/${i.id}`}
        rowLabel={(i) => i.title}
        stickyFirstColumn
        skeletonRows={6}
        class={result.isFetching && !result.isPending && !result.isRefetching
          ? 'opacity-70 transition-opacity'
          : ''}
      >
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title="No incidents match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {/snippet}
      </DataTable>
    </div>
  {/if}
</div>

<IncidentCreateDialog bind:open={creating} {client} onCreated={(id) => open(id)} />
