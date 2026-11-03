<script lang="ts">
  import { countTotal } from '$lib/admin/counts';
  import {
    adminConsoleKeys,
    adminExportPath,
    adminRevenueKeys,
    fetchAdminDaily,
    fetchPlatformAudit,
    formatDateTime,
    toPresentedError,
    type PlatformAuditQuery,
    type PlatformAuditRow,
    verifyPlatformAuditChain,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    actionsColumn,
    createDataTable,
    textColumn,
    type RowAction,
  } from '@ocopus/ui';
  import { CalendarHeatmap, type CalendarDay } from '@ocopus/ui/charts';
  import AuditChainCheck from '$lib/admin/AuditChainCheck.svelte';
  import { AuditChain } from '$lib/admin/audit-chain.svelte';
  import { auditActionWords, auditTargetWords } from '$lib/admin/audit-words';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import {
    exportFilters,
    listFreshness,
    listMeta,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { dayLongLabel, istDay, shiftDay } from '$lib/admin/months';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa15 Audit log (platform-admin §8, §15.1; UI-4g List): every admin
   * action and support-session write, newest first (or oldest first from
   * the When header): what happened, who, which business, when. The server
   * filters by action, person, business and IST day and counts the match;
   * pages are cursors on (time, id). A row expands to its reason, target
   * and before/after (no personal data is ever stored there). The row menu
   * filters by its person or business. Above the list, entries per IST day
   * over a year: a day opens that day. Verify integrity re-checks the hash
   * chain; the result shows under the header. Filters apply before "Export
   * filtered". Admin reads are hidden unless asked for.
   */
  type Row = PlatformAuditRow;
  const PAGE_SIZE = 50;
  const env = publicEnv();
  const client = browserStaffClient();

  const ACTIONS = [
    'admin.billing',
    'admin.impersonation',
    'impersonation.write',
    'admin.user',
    'admin.business',
    'admin.plan',
    'admin.maintenance',
    'admin.webhook',
    'admin.step_up',
    'admin.reveal',
    'admin.export',
    'admin.read',
  ];
  const list = new AdminList({
    facets: { action: ACTIONS, actor: null, businessId: null },
    sortKeys: ['createdAt'],
    defaultSort: 'createdAt',
    dates: true,
  });
  const filters = $derived.by((): PlatformAuditQuery => {
    const { sortBy: _sortBy, ...rest } = list.filterParams;
    return rest as PlatformAuditQuery;
  });

  // Cursor pages: a stack of the cursors that opened each page; any filter
  // or sort change goes back to the first page.
  let cursors = $state<(string | null)[]>([null]);
  const cursor = $derived(cursors[cursors.length - 1]);
  const signature = $derived(JSON.stringify(filters));
  $effect(() => {
    void signature;
    cursors = [null];
  });

  const result = createQuery(() => ({
    queryKey: adminConsoleKeys.audit({ ...filters, cursor }),
    queryFn: () => fetchPlatformAudit(client, { ...filters, ...(cursor ? { cursor } : {}) }),
    ...listFreshness,
    placeholderData: (previous: Awaited<ReturnType<typeof fetchPlatformAudit>> | undefined) =>
      previous,
  }));
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  // Refresh shows the latest rows: back to the first page, then read it.
  function refresh() {
    if (cursors.length > 1) cursors = [null];
    else void result.refetch();
    void volume.refetch();
  }
  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['entry', 'entries'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
    }),
  );
  const firstRun = $derived(section.current.status === 'empty' && list.view.activeFilters === 0);

  // ── Entries per IST day, last year ──
  const to = istDay();
  const from = shiftDay(to, -364);
  const volume = createQuery(() => ({
    queryKey: adminRevenueKeys.daily(from, to),
    queryFn: () => fetchAdminDaily(client, { from, to }),
    ...listFreshness,
  }));
  const fmt = new Intl.NumberFormat('en-IN');
  const days = $derived<CalendarDay[]>(
    (volume.data?.days ?? []).map((d) => ({
      date: d.day,
      value: d.auditEntries,
      display: `${fmt.format(d.auditEntries)} ${d.auditEntries === 1 ? 'entry' : 'entries'}`,
      short: String(d.auditEntries),
    })),
  );
  const yearTotal = $derived(countTotal(days, (d) => d.value));
  const pickedDay = $derived(
    list.view.from && list.view.from === list.view.to ? list.view.from : null,
  );
  function pickDay(day: string) {
    if (pickedDay === day) list.set({ from: null, to: null });
    else list.set({ from: day, to: day });
  }

  const chain = new AuditChain();
  const runChain = () => verifyPlatformAuditChain(client);

  const ALL = '';
  const actionOptions = [
    { value: ALL, label: 'Every action' },
    { value: 'admin.billing', label: 'Billing actions' },
    { value: 'admin.impersonation', label: 'Support sessions' },
    { value: 'impersonation.write', label: 'Changes in support sessions' },
    { value: 'admin.user', label: 'People' },
    { value: 'admin.business', label: 'Businesses' },
    { value: 'admin.plan', label: 'Plans' },
    { value: 'admin.maintenance', label: 'Maintenance' },
    { value: 'admin.webhook', label: 'Webhook retries' },
    { value: 'admin.step_up', label: 'Codes confirmed' },
    { value: 'admin.reveal', label: 'Customer reveals' },
    { value: 'admin.export', label: 'Exports' },
    { value: 'admin.read', label: 'Reads of business data' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const entries = (o: Record<string, unknown> | null | undefined) => (o ? Object.entries(o) : []);
  const show = (v: unknown) =>
    v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const businessOf = (r: Row) => r.businessId ?? r.restaurantId ?? null;

  const rows = $derived(result.data?.data ?? []);
  // The chips name what they filter by, from the rows they filtered to.
  const actorName = $derived(
    list.view.facets.actor
      ? (rows.find((r) => r.actorUserId === list.view.facets.actor)?.actorLabel ?? null)
      : null,
  );
  const businessFilterName = $derived(
    list.view.facets.businessId
      ? (rows.find((r) => businessOf(r) === list.view.facets.businessId)?.businessName ?? null)
      : null,
  );
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    features: { sorting: true, expanding: true },
    ...list.table(PAGE_SIZE),
    getRowCanExpand: () => true,
    columns: [
      textColumn<Row>({
        id: 'action',
        header: 'What happened',
        value: (r) => auditActionWords(r.action),
        sub: (r) => auditTargetWords(r.targetType),
        tag: (r) => (r.impersonationSessionId ? 'Support session' : null),
        primary: true,
        def: { enableSorting: false, size: 290 },
      }),
      textColumn<Row>({
        id: 'actor',
        header: 'Who',
        value: (r) => (r.actorUserId ? (r.actorLabel ?? 'Someone removed') : 'Luna, on its own'),
        def: { enableSorting: false, size: 200 },
      }),
      textColumn<Row>({
        id: 'business',
        header: 'Business',
        value: (r) => (businessOf(r) ? (r.businessName ?? 'Unnamed business') : null),
        def: { enableSorting: false, size: 180 },
      }),
      textColumn<Row>({
        id: 'createdAt',
        header: 'When',
        value: (r) => formatDateTime(r.createdAt),
        def: { enableSorting: list.sortable('createdAt'), sortDescFirst: true, size: 160 },
      }),
      actionsColumn<Row>({
        label: (r) => `${auditActionWords(r.action)}, ${formatDateTime(r.createdAt)}`,
        actions: (r) => {
          const out: RowAction[] = [];
          if (r.actorUserId)
            out.push({
              label: `Only ${r.actorLabel ?? 'this person'}`,
              icon: 'filter',
              onSelect: () => list.set({ actor: r.actorUserId ?? null }),
            });
          const b = businessOf(r);
          if (b) {
            out.push({
              label: 'Only this business',
              icon: 'filter',
              onSelect: () => list.set({ businessId: b }),
            });
            out.push({
              label: 'Open the business',
              icon: 'businesses',
              href: `/admin/businesses/${b}`,
            });
          }
          if (r.actorUserId)
            out.push({
              label: 'Open the person',
              icon: 'profile',
              href: `/admin/users/${r.actorUserId}`,
            });
          return out;
        },
      }),
    ],
  });

  const exportHref = $derived(adminExportPath('platform-audit', exportFilters(list.filterParams)));
</script>

{#snippet detail(row: { original: Row })}
  {@const r = row.original}
  <div class="flex flex-col gap-4 py-2 text-sm">
    <dl class="grid gap-x-6 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <dt class="text-muted-foreground">Why</dt>
      <dd>{r.reason ?? 'No reason given'}</dd>
      <dt class="text-muted-foreground">Recorded as</dt>
      <dd class="font-mono text-xs break-all">
        {r.action} · {r.targetType}{r.targetId ? ` ${r.targetId}` : ''}
      </dd>
      {#if r.ip}
        <dt class="text-muted-foreground">From</dt>
        <dd class="font-mono text-xs">{r.ip}</dd>
      {/if}
    </dl>
    {#if entries(r.before).length > 0 || entries(r.after).length > 0}
      <div class="grid gap-6 sm:grid-cols-2">
        {#each [['Before', r.before], ['After', r.after]] as [title, obj] (title)}
          <div class="flex flex-col gap-1.5">
            <p class="text-xs font-medium text-muted-foreground">{title}</p>
            {#if entries(obj as Record<string, unknown> | null).length === 0}
              <p class="text-muted-foreground">Nothing recorded</p>
            {:else}
              <dl class="flex flex-col gap-1">
                {#each entries(obj as Record<string, unknown> | null) as [k, v] (k)}
                  <div class="grid grid-cols-[10rem_minmax(0,1fr)] gap-2">
                    <dt class="text-muted-foreground">{k}</dt>
                    <dd class="font-mono text-xs break-all">{show(v)}</dd>
                  </div>
                {/each}
              </dl>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

<svelte:head><title>Audit log · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <div class="flex flex-col gap-4">
    <PageHeader
      title="Audit log"
      description="Every admin action and every change made in a support session, with who, why and what changed. Nothing here can be edited or deleted."
    >
      {#snippet meta()}{#if !firstRun}{metaLine}{/if}{/snippet}
      {#snippet actions()}
        <Button variant="outline" loading={chain.busy} onclick={() => chain.check(runChain)}
          ><Icon name="permission" size={16} />
          {chain.report ? 'Check again' : 'Verify integrity'}</Button
        >
        <Button variant="outline" href={exportHref} download
          ><Icon name="download" size={16} /> Export filtered</Button
        >
      {/snippet}
    </PageHeader>
    <AuditChainCheck subject="the platform audit log" run={runChain} {chain} button={false} />
  </div>

  <Section
    title="Entries per day"
    description="The last year, India time. Pick a day to see only its entries."
  >
    <CalendarHeatmap
      label="Audit entries per day, last year"
      {days}
      timeZone="Asia/Kolkata"
      {from}
      {to}
      valueLabel="Entries"
      scale={{ kind: 'count' }}
      selected={pickedDay}
      onDayClick={pickDay}
      loading={volume.isPending}
      error={volume.isError && !volume.data
        ? {
            message: toPresentedError(volume.error).message,
            onRetry: () => void volume.refetch(),
          }
        : null}
    />
    {#snippet footnote()}{#if volume.data}{fmt.format(yearTotal)} entries in the last year, reads of business
        data included{#if pickedDay}
          · showing {dayLongLabel(pickedDay)}{/if}.{/if}{/snippet}
  </Section>

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="history"
      title="Nothing recorded yet"
      description="Every admin action and every change in a support session is written here as it happens, and can’t be changed afterwards."
    />
  {:else}
    <div class="flex flex-col gap-4">
      <AdminFilters
        {list}
        label="Filter the audit log"
        dateLabel="When"
        fetching={result.isFetching}
        onRefresh={refresh}
      >
        {#snippet filters()}
          <Select
            class="w-60"
            aria-label="Action"
            options={actionOptions}
            value={facet('action')}
            onValueChange={(v) => list.set({ action: v || null })}
          />
          {#if list.view.facets.actor}
            <Button variant="outline" size="touch" onclick={() => list.set({ actor: null })}
              >Only {actorName ?? 'one person'}
              <Icon name="close" size={16} /><span class="sr-only">: show everyone</span></Button
            >
          {/if}
          {#if list.view.facets.businessId}
            <Button variant="outline" size="touch" onclick={() => list.set({ businessId: null })}
              >Only {businessFilterName ?? 'one business'}
              <Icon name="close" size={16} /><span class="sr-only">: show every business</span
              ></Button
            >
          {/if}
        {/snippet}
      </AdminFilters>

      <DataTable
        {model}
        label="Audit log, {list.view.sortOrder === 'asc' ? 'oldest' : 'newest'} first"
        status={tableStatus(section.current.status)}
        errorMessage="Couldn’t load the audit log. Entries keep being written."
        onRetry={() => result.refetch()}
        retrying={result.isFetching}
        rowLabel={(r) => `${auditActionWords(r.action)}, ${formatDateTime(r.createdAt)}`}
        {detail}
        stickyFirstColumn
        skeletonRows={10}
        class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
      >
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title="No entries match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {/snippet}
      </DataTable>

      {#if result.data && section.current.status !== 'empty'}
        {@const data = result.data}
        <nav
          class="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"
          aria-label="Pages"
        >
          <p>
            {list.view.sortOrder === 'asc' ? 'Oldest' : 'Newest'} first, {PAGE_SIZE} at a time · page
            {cursors.length}
          </p>
          <div class="flex gap-2">
            <Button
              variant="outline"
              disabled={cursors.length <= 1}
              onclick={() => (cursors = cursors.slice(0, -1))}
              ><Icon name="chevron-left" size={16} /> Previous</Button
            >
            <Button
              variant="outline"
              disabled={!data.nextCursor}
              onclick={() => (cursors = [...cursors, data.nextCursor])}
              >Next <Icon name="chevron-right" size={16} /></Button
            >
          </div>
        </nav>
      {/if}
    </div>
  {/if}
</div>
