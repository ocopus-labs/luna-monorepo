<script lang="ts">
  import {
    clockDistance,
    fetchSecurityIncidents,
    formatDateTime,
    incidentKeys,
    type SecurityIncidentListParams,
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
  import { Badge, Button, ErrorState, Field, Icon, Select, StatusBadge, Table } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import IncidentCreateDialog from '$lib/admin/incidents/IncidentCreateDialog.svelte';
  import { severityTone, statusTone } from '$lib/admin/incidents/incident-view';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { listFreshness, livePoll, pageVisibility } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Breach register (compliance PR-6, docs/compliance/incident-runbook.md):
   * every security incident, newest first, with the clock that runs out
   * soonest (CERT-In 6 h, owners 24 h, Board 72 h). The server filters by
   * status, severity and drill and searches the reference or title; the
   * query lives in the URL. Polled every 30 s while visible, since a clock
   * is the point. A row opens the incident.
   */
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
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    ...INCIDENT_STATUSES.map((s) => ({ value: s, label: INCIDENT_STATUS_LABELS[s] })),
  ];
  const severityOptions = [
    { value: ALL, label: 'Any severity' },
    ...INCIDENT_SEVERITIES.map((s) => ({ value: s, label: INCIDENT_SEVERITY_LABELS[s] })),
  ];
  const drillOptions = [
    { value: ALL, label: 'Real and drills' },
    { value: 'false', label: 'Real only' },
    { value: 'true', label: 'Drills only' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  let creating = $state(false);
  const open = (id: string) => goto(`/admin/incidents/${id}`);
</script>

<svelte:head><title>Incidents · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Incidents"
    lead="The breach register. Log an incident as soon as it’s suspected: CERT-In’s six hours run from when we first notice it."
  >
    {#snippet actions()}
      <Button onclick={() => (creating = true)}><Icon name="plus" /> Log incident</Button>
    {/snippet}
  </PageHeader>

  <ListToolbar
    {list}
    label="Filter incidents"
    searchPlaceholder="Reference or title"
    dateLabel="Logged"
    total={result.data?.total}
    noun={['incident', 'incidents']}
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
      <Field.Root class="w-64">
        <Field.Label>Severity</Field.Label>
        <Select
          options={severityOptions}
          value={facet('severity')}
          onValueChange={(v) => list.set({ severity: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-44">
        <Field.Label>Drills</Field.Label>
        <Select
          options={drillOptions}
          value={facet('drill')}
          onValueChange={(v) => list.set({ drill: v || null })}
        />
      </Field.Root>
    {/snippet}
    {#snippet meta()}
      {#if result.data && result.data.openCount > 0}
        <Badge tone="warning">{result.data.openCount} open</Badge>
      {/if}
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading incidents"
      headers={['Incident', 'Severity', 'Status', 'Next deadline', 'Confirmed']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the incidents"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="security" title="No incidents logged" />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Incidents, page {data.page} of {Math.max(1, data.totalPages)}"
      rowNavigation
      class={result.isFetching && !result.isRefetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Incident</Table.Head>
          <SortHead {list} key="severity" label="Severity" />
          <Table.Head>Status</Table.Head>
          <Table.Head>Next deadline</Table.Head>
          <SortHead {list} key="awareAt" label="Confirmed" />
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as i (i.id)}
          {@const next = i.nextClock}
          {@const distance = next?.dueAt ? clockDistance(next.dueAt, now.current) : null}
          <Table.Row interactive class="cursor-pointer" onclick={() => open(i.id)}>
            <Table.Cell class="h-14 py-2">
              <div class="flex min-w-0 flex-col items-start">
                <Button
                  variant="link"
                  size="sm"
                  class="px-0 font-medium text-foreground"
                  data-row-primary
                  href="/admin/incidents/{i.id}"
                  onclick={(e: MouseEvent) => e.stopPropagation()}>{i.title}</Button
                >
                <span class="text-xs text-muted-foreground">
                  <span class="font-mono">{i.reference}</span>
                  {#if i.drill}· Drill{/if}
                  · {i.affectedBusinessCount}
                  {i.affectedBusinessCount === 1 ? 'business' : 'businesses'}
                </span>
              </div>
            </Table.Cell>
            <Table.Cell>
              <StatusBadge
                tone={severityTone(i.severity)}
                label={INCIDENT_SEVERITY_LABELS[i.severity as IncidentSeverity]?.split(' · ')[0] ??
                  i.severity}
              />
            </Table.Cell>
            <Table.Cell>
              <StatusBadge
                tone={statusTone(i.status)}
                label={INCIDENT_STATUS_LABELS[i.status as IncidentStatus] ?? i.status}
              />
            </Table.Cell>
            <Table.Cell class="text-sm">
              {#if next && distance}
                <span class="flex flex-col">
                  <span class="font-medium">{next.label}</span>
                  <span
                    class={distance.overdue
                      ? 'text-destructive tabular-nums'
                      : 'text-muted-foreground tabular-nums'}
                    >{distance.text}{i.overdueClocks > 1
                      ? ` · ${i.overdueClocks} overdue`
                      : ''}</span
                  >
                </span>
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{formatDateTime(i.awareAt)}</Table.Cell
            >
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</div>

<IncidentCreateDialog bind:open={creating} {client} onCreated={(id) => open(id)} />
