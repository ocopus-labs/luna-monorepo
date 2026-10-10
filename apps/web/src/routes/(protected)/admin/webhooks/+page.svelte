<script lang="ts">
  import {
    WEBHOOK_STATUS,
    adminConsoleKeys,
    fetchAdminWebhooks,
    formatDateTime,
    webhookStatus,
    type AdminWebhookQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    ErrorState,
    Field,
    Input,
    Select,
    StatusBadge,
    Table,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import WebhookDrawer from '$lib/admin/WebhookDrawer.svelte';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa13 Webhooks (platform-admin §5, §15.1): every delivery from the
   * payment providers with its outcome; filter by status (the §5 set),
   * event type and business. "Needs attention" are permanent failures (no
   * matching subscription or plan); "Failed" are transient and retried on a
   * schedule. A row opens pa14.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const query = $derived.by((): AdminWebhookQuery => {
    const p = page.url.searchParams;
    return {
      page: pageParam(page.url),
      status: p.get('status'),
      eventType: p.get('type'),
      businessId: p.get('business'),
    };
  });
  const list = createQuery(() => ({
    queryKey: adminConsoleKeys.webhooks(query),
    queryFn: () => fetchAdminWebhooks(client, query),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );

  const ALL = '';
  const statusOptions = [
    { value: ALL, label: 'Any status' },
    ...Object.entries(WEBHOOK_STATUS).map(([value, v]) => ({ value, label: v.label })),
  ];
  const set = (next: Record<string, string | null>, keepPage = false) =>
    setUrlParams(page.url, next, keepPage);
  let typeText = $state(page.url.searchParams.get('type') ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onType(v: string) {
    typeText = v;
    clearTimeout(timer);
    timer = setTimeout(() => set({ type: v.trim() || null }), 300);
  }
  const filtered = $derived(!!(query.status || query.eventType || query.businessId));

  let openId = $state<string | null>(null);
  let drawerOpen = $state(false);
  function open(id: string) {
    openId = id;
    drawerOpen = true;
  }
  $effect(() => {
    const id = page.url.searchParams.get('open');
    if (id && id !== openId) open(id);
  });
  const fmt = new Intl.NumberFormat('en-IN');
</script>

<svelte:head><title>Webhooks · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Webhooks"
    lead={list.data && list.data.needsAttention > 0
      ? `${fmt.format(list.data.needsAttention)} ${list.data.needsAttention === 1 ? 'event needs' : 'events need'} attention across the platform. Open one to see why and retry it.`
      : 'Deliveries from Dodo and the payment gateways, with what our handler did with each.'}
  />

  <div class="flex flex-wrap items-end gap-3 pb-5" role="search" aria-label="Filter webhook events">
    <Field.Root class="w-48">
      <Field.Label>Status</Field.Label>
      <Select
        options={statusOptions}
        value={query.status ?? ALL}
        onValueChange={(v) => set({ status: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-full max-w-xs">
      <Field.Label>Event type</Field.Label>
      <Input
        type="search"
        value={typeText}
        placeholder="subscription.renewed"
        class="font-mono"
        oninput={(e) => onType((e.currentTarget as HTMLInputElement).value)}
      />
    </Field.Root>
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => {
          typeText = '';
          set({ status: null, type: null, business: null });
        }}>Clear filters</Button
      >
    {/if}
  </div>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading webhook events"
      headers={['Event', 'Status', 'Business', 'Attempts', 'Received']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the webhook events"
      message={section.current.error.message}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="link"
      title={filtered ? 'No events match' : 'No webhook events yet'}
      description={filtered ? 'Try another status or event type.' : undefined}
    />
  {:else if list.data}
    {@const result = list.data}
    <Table.Root
      label="Webhook events, newest first"
      rowNavigation
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Event</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Business</Table.Head>
          <Table.Head numeric>Attempts</Table.Head>
          <Table.Head>Received</Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each result.data as w (w.id)}
          {@const status = webhookStatus(w.status)}
          <Table.Row interactive class="cursor-pointer" onclick={() => open(w.id)}>
            <Table.Cell class="h-14 py-2">
              <div class="flex min-w-0 flex-col items-start">
                <Button
                  variant="link"
                  size="sm"
                  class="px-0 font-mono font-medium text-foreground"
                  data-row-primary
                  onclick={(e: MouseEvent) => {
                    e.stopPropagation();
                    open(w.id);
                  }}>{w.eventType}</Button
                >
                {#if w.errorMessage}<span class="max-w-md truncate text-xs text-destructive"
                    >{w.errorMessage}</span
                  >{:else}<span class="text-xs text-muted-foreground">{w.provider}</span>{/if}
              </div>
            </Table.Cell>
            <Table.Cell><StatusBadge tone={status.tone} label={status.label} /></Table.Cell>
            <Table.Cell class="text-sm">{w.businessName ?? '—'}</Table.Cell>
            <Table.Cell numeric class="text-sm tabular-nums">{w.attempts}</Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{formatDateTime(w.createdAt)}</Table.Cell
            >
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager
      page={result.page}
      totalPages={result.totalPages}
      total={result.total}
      noun={['event', 'events']}
      onPage={(p) => set({ page: String(p) }, true)}
    />
  {/if}
</div>

<WebhookDrawer bind:open={drawerOpen} id={openId} {client} />
