<script lang="ts">
  import {
    adminConsoleKeys,
    adminExportPath,
    auditActionLabel,
    fetchPlatformAudit,
    formatDateTime,
    type PlatformAuditQuery,
    type PlatformAuditRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    Table,
    type IconName,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa15 Audit log (platform-admin §8, §15.1): every admin action and
   * support-session write, newest first: time, who, what, on what, which
   * business, why. A row expands to its before/after (no personal data is
   * ever stored there). Clicking a person filters by them. Filters apply
   * before "Export filtered". Admin reads are hidden unless asked for.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const filters = $derived.by((): PlatformAuditQuery => {
    const p = page.url.searchParams;
    const day = (v: string | null, end = false) =>
      v ? new Date(`${v}T${end ? '23:59:59.999' : '00:00:00'}+05:30`).toISOString() : null;
    return {
      action: p.get('action'),
      actor: p.get('actor'),
      businessId: p.get('business'),
      from: day(p.get('from')),
      to: day(p.get('to'), true),
    };
  });

  let cursors = $state<(string | null)[]>([null]);
  const cursor = $derived(cursors[cursors.length - 1]);
  $effect(() => {
    void filters.action;
    void filters.actor;
    void filters.businessId;
    void filters.from;
    void filters.to;
    cursors = [null];
  });

  const list = createQuery(() => ({
    queryKey: adminConsoleKeys.audit({ ...filters, cursor }),
    queryFn: () => fetchPlatformAudit(client, { ...filters, cursor }),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );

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

  const set = (next: Record<string, string | null>) => setUrlParams(page.url, next, true);
  const filtered = $derived(
    !!(filters.action || filters.actor || filters.businessId || filters.from || filters.to),
  );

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

  const exportHref = $derived(
    adminExportPath('platform-audit', {
      action: filters.action,
      actor: filters.actor,
      businessId: filters.businessId,
      from: filters.from,
      to: filters.to,
    }),
  );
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

  <div class="flex flex-wrap items-end gap-3 pb-5" role="search" aria-label="Filter the audit log">
    <Field.Root class="w-60">
      <Field.Label>Action</Field.Label>
      <Select
        options={actionOptions}
        value={filters.action ?? ALL}
        onValueChange={(v) => set({ action: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-44">
      <Field.Label>From</Field.Label>
      <Input
        type="date"
        value={page.url.searchParams.get('from') ?? ''}
        onchange={(e) => set({ from: (e.currentTarget as HTMLInputElement).value || null })}
      />
    </Field.Root>
    <Field.Root class="w-44">
      <Field.Label>To</Field.Label>
      <Input
        type="date"
        value={page.url.searchParams.get('to') ?? ''}
        onchange={(e) => set({ to: (e.currentTarget as HTMLInputElement).value || null })}
      />
    </Field.Root>
    {#if filters.actor}
      <Badge tone="info" class="h-9 gap-1.5 px-3">
        By one person
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Clear the person filter"
          onclick={() => set({ actor: null })}><Icon name="close" size={16} /></Button
        >
      </Badge>
    {/if}
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => set({ action: null, actor: null, business: null, from: null, to: null })}
        >Clear filters</Button
      >
    {/if}
  </div>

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
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="history"
      title={filtered ? 'Nothing matches' : 'Nothing recorded yet'}
      description={filtered ? 'Try a wider range or another action.' : undefined}
    />
  {:else if list.data}
    <Table.Root
      label="Audit log, newest first"
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head class="w-44">Time</Table.Head>
          <Table.Head>Who</Table.Head>
          <Table.Head>Action</Table.Head>
          <Table.Head>Target</Table.Head>
          <Table.Head>Business</Table.Head>
          <Table.Head>Reason</Table.Head>
          <Table.Head><span class="sr-only">Details</span></Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each list.data.data as row (row.id)}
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
                  onclick={() => set({ actor: row.actorUserId })}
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
              {#if row.restaurantId}<a
                  href="/admin/businesses/{row.restaurantId}"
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
      <p class="text-sm text-muted-foreground">Newest first, 50 at a time.</p>
      <div class="flex gap-2">
        <Button
          variant="outline"
          disabled={cursors.length <= 1}
          onclick={() => (cursors = cursors.slice(0, -1))}
          ><Icon name="chevron-left" size={16} /> Newer</Button
        >
        <Button
          variant="outline"
          disabled={!list.data.nextCursor}
          onclick={() => (cursors = [...cursors, list.data!.nextCursor])}
          >Older <Icon name="chevron-right" size={16} /></Button
        >
      </div>
    </nav>
  {/if}
</div>
