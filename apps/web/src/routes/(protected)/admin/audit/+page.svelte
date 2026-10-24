<script lang="ts">
  import {
    adminConsoleKeys,
    adminExportPath,
    auditActionLabel,
    fetchPlatformAudit,
    formatDateTime,
    type PlatformAuditQuery,
    type PlatformAuditRow,
    verifyPlatformAuditChain,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ErrorState,
    Field,
    Icon,
    IconButton,
    Select,
    Table,
    type IconName,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import AuditChainCheck from '$lib/admin/AuditChainCheck.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { exportFilters, listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa15 Audit log (platform-admin §8, §15.1): every admin action and
   * support-session write, newest first (or oldest first from the Time
   * header): time, who, what, on what, which business, why. The server
   * filters by action, person, business and IST day and counts the match;
   * pages are cursors on (time, id). A row expands to its before/after (no
   * personal data is ever stored there). Clicking a person filters by them.
   * Filters apply before "Export filtered". Admin reads are hidden unless
   * asked for.
   */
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
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  // Refresh shows the latest rows: back to the first page, then read it.
  function refresh() {
    if (cursors.length > 1) cursors = [null];
    else void result.refetch();
  }

  const ALL = '';
  const actionOptions = [
    { value: ALL, label: 'Every action' },
    { value: 'admin.billing', label: 'Billing actions' },
    { value: 'admin.impersonation', label: 'Support sessions' },
    { value: 'impersonation.write', label: 'Changes in support sessions' },
    { value: 'admin.user', label: 'Users' },
    { value: 'admin.business', label: 'Businesses' },
    { value: 'admin.plan', label: 'Plans' },
    { value: 'admin.maintenance', label: 'Maintenance' },
    { value: 'admin.webhook', label: 'Webhook retries' },
    { value: 'admin.step_up', label: 'Step-up codes' },
    { value: 'admin.reveal', label: 'Customer reveals' },
    { value: 'admin.export', label: 'Exports' },
    { value: 'admin.read', label: 'Reads of business data' },
  ];

  const facet = (k: string) => list.view.facets[k] ?? ALL;

  function iconFor(action: string): IconName {
    if (action.startsWith('admin.billing')) return 'billing';
    if (action.includes('impersonation')) return 'eye';
    if (action.startsWith('admin.user')) return 'profile';
    if (action.startsWith('admin.business')) return 'businesses';
    if (action.startsWith('admin.plan')) return 'tag';
    if (action.startsWith('admin.maintenance')) return 'maintenance';
    if (action.startsWith('admin.webhook')) return 'link';
    if (action.startsWith('admin.step_up')) return 'two-factor';
    if (action.startsWith('admin.reveal')) return 'privacy';
    if (action.startsWith('admin.export')) return 'download';
    if (action.startsWith('admin.read')) return 'list';
    return 'history';
  }

  const expanded = new SvelteSet<string>();
  function toggle(id: string) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }
  const entries = (o: Record<string, unknown> | null | undefined) => (o ? Object.entries(o) : []);
  const show = (v: unknown) =>
    v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const changed = (row: PlatformAuditRow) =>
    entries(row.before).length > 0 || entries(row.after).length > 0;

  const exportHref = $derived(adminExportPath('platform-audit', exportFilters(list.filterParams)));
</script>

<svelte:head><title>Audit log · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Audit log"
    lead="Every admin action and every change made in a support session, with who, why and what changed. Nothing here can be edited or deleted."
  >
    {#snippet actions()}
      <Button variant="outline" href={exportHref} download
        ><Icon name="download" /> Export filtered</Button
      >
    {/snippet}
  </PageHeader>

  <AuditChainCheck subject="the platform audit log" run={() => verifyPlatformAuditChain(client)} />

  <ListToolbar
    {list}
    label="Filter the audit log"
    dateLabel="When"
    total={result.data?.total}
    noun={['entry', 'entries']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-60">
        <Field.Label>Action</Field.Label>
        <Select
          options={actionOptions}
          value={facet('action')}
          onValueChange={(v) => list.set({ action: v || null })}
        />
      </Field.Root>
    {/snippet}
    {#snippet meta()}
      {#if list.view.facets.actor}
        <Badge tone="info" class="gap-1.5">
          By one person
          <IconButton
            label="Clear the person filter"
            icon="close"
            size="sm"
            class="-my-1 size-6 after:-inset-2.5"
            onclick={() => list.set({ actor: null })}
          />
        </Badge>
      {/if}
      {#if list.view.facets.businessId}
        <Badge tone="info" class="gap-1.5">
          One business
          <IconButton
            label="Clear the business filter"
            icon="close"
            size="sm"
            class="-my-1 size-6 after:-inset-2.5"
            onclick={() => list.set({ businessId: null })}
          />
        </Badge>
      {/if}
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading the audit log"
      headers={['Time', 'Who', 'Action', 'Target', 'Business', 'Reason']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the audit log"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="history" title="Nothing recorded yet" />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Audit log, {list.view.sortOrder === 'asc' ? 'oldest' : 'newest'} first"
      class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <SortHead {list} key="createdAt" label="Time" class="w-44" />
          <Table.Head>Who</Table.Head>
          <Table.Head>Action</Table.Head>
          <Table.Head>Target</Table.Head>
          <Table.Head>Business</Table.Head>
          <Table.Head>Reason</Table.Head>
          <Table.Head><span class="sr-only">Details</span></Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as row (row.id)}
          {@const open = expanded.has(row.id)}
          <Table.Row>
            <Table.Cell class="h-12 text-sm text-muted-foreground tabular-nums"
              >{formatDateTime(row.createdAt)}</Table.Cell
            >
            <Table.Cell class="text-sm">
              {#if row.actorUserId}
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto px-0 text-foreground"
                  onclick={() => list.set({ actor: row.actorUserId })}
                  >{row.actorLabel ?? 'Unknown'}</Button
                >
              {:else}<span class="text-muted-foreground">System</span>{/if}
            </Table.Cell>
            <Table.Cell class="text-sm">
              <span class="inline-flex items-center gap-2 font-medium"
                ><Icon
                  name={iconFor(row.action)}
                  size={16}
                  class="text-muted-foreground"
                />{auditActionLabel(row.action)}</span
              >
              {#if row.impersonationSessionId}<Badge tone="warning" class="ml-2">Support</Badge
                >{/if}
            </Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground"
              >{row.targetType.replace(/_/g, ' ')}</Table.Cell
            >
            <Table.Cell class="text-sm">
              {#if row.businessId ?? row.restaurantId}<a
                  href="/admin/businesses/{row.businessId ?? row.restaurantId}"
                  class="hover:underline">{row.businessName ?? 'Open'}</a
                >{:else}<span class="text-muted-foreground">—</span>{/if}
            </Table.Cell>
            <Table.Cell class="max-w-xs truncate text-sm" title={row.reason ?? undefined}
              >{row.reason ?? '—'}</Table.Cell
            >
            <Table.Cell class="text-right">
              {#if changed(row)}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-expanded={open}
                  aria-label={open ? 'Hide what changed' : 'Show what changed'}
                  onclick={() => toggle(row.id)}
                  ><Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} /></Button
                >
              {/if}
            </Table.Cell>
          </Table.Row>
          {#if open}
            <tr class="border-b bg-muted/40">
              <td colspan="7" class="px-4 py-3">
                <div class="grid gap-6 text-sm sm:grid-cols-2">
                  {#each [['Before', row.before], ['After', row.after]] as [title, obj] (title)}
                    <div class="flex flex-col gap-1.5">
                      <p class="text-xs font-semibold text-muted-foreground uppercase">{title}</p>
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
                {#if row.ip}<p class="mt-2 text-xs text-muted-foreground">From {row.ip}</p>{/if}
              </td>
            </tr>
          {/if}
        {/each}
      </Table.Body>
    </Table.Root>
    <nav class="flex items-center justify-between gap-3 border-t pt-4" aria-label="Pages">
      <p class="text-sm text-muted-foreground">
        {list.view.sortOrder === 'asc' ? 'Oldest' : 'Newest'} first, 50 at a time · page {cursors.length}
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
