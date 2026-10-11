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
  import { Badge, Button, ErrorState, Field, Input, Select, StatusBadge, Table } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import WebhookDrawer from '$lib/admin/WebhookDrawer.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { listFreshness, livePoll, pageVisibility } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { SLUG_TOKEN } from '$lib/admin/list/list-url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa13 Webhooks (platform-admin §5, §15.1): every delivery from the
   * payment providers with its outcome, newest first, polled every 30 s
   * while the tab is visible. The server filters by provider, status (the
   * §5 set), event type, business and received day (IST); search is an
   * exact event, row or Dodo subscription id. "Needs attention" are
   * permanent failures; "Failed" are transient and retried on a schedule.
   * A row opens pa14.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();

  const list = new AdminList({
    facets: {
      provider: ['dodo', 'razorpay', 'stripe'],
      status: Object.keys(WEBHOOK_STATUS),
      eventType: SLUG_TOKEN,
      businessId: null,
    },
    sortKeys: ['createdAt', 'processedAt', 'attempts'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminWebhookQuery);

  const result = createQuery(() => ({
    queryKey: adminConsoleKeys.webhooks(query),
    queryFn: () => fetchAdminWebhooks(client, query),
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
    ...Object.entries(WEBHOOK_STATUS).map(([value, v]) => ({ value, label: v.label })),
  ];
  const providerOptions = [
    { value: ALL, label: 'Any provider' },
    { value: 'dodo', label: 'Dodo' },
    { value: 'razorpay', label: 'Razorpay' },
    { value: 'stripe', label: 'Stripe' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  let typeText = $state(list.view.facets.eventType ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const fromUrl = list.view.facets.eventType ?? '';
    if (timer === undefined && fromUrl !== typeText.trim()) typeText = fromUrl;
  });
  onMount(() => () => clearTimeout(timer));
  function onType(v: string) {
    typeText = v;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      list.set({ eventType: v.trim() || null });
    }, 300);
  }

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
    lead="Deliveries from Dodo and the payment gateways, with what our handler did with each. The list refreshes every 30 seconds while it’s open."
  />

  <ListToolbar
    {list}
    label="Filter webhook events"
    searchPlaceholder="Event, row or Dodo subscription id"
    dateLabel="Received"
    total={result.data?.total}
    noun={['event', 'events']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-44">
        <Field.Label>Status</Field.Label>
        <Select
          options={statusOptions}
          value={facet('status')}
          onValueChange={(v) => list.set({ status: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Provider</Field.Label>
        <Select
          options={providerOptions}
          value={facet('provider')}
          onValueChange={(v) => list.set({ provider: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-52">
        <Field.Label>Event type</Field.Label>
        <Input
          type="search"
          value={typeText}
          placeholder="subscription.renewed"
          class="font-mono"
          oninput={(e) => onType((e.currentTarget as HTMLInputElement).value)}
        />
      </Field.Root>
    {/snippet}
    {#snippet meta()}
      {#if list.view.facets.businessId}
        <Badge tone="info">One business</Badge>
      {/if}
      {#if result.data && result.data.needsAttention > 0}
        <Button
          variant="link"
          size="sm"
          class="px-0 text-warning-soft-foreground"
          onclick={() => list.set({ status: 'needs_attention' })}
          >{fmt.format(result.data.needsAttention)}
          {result.data.needsAttention === 1 ? 'needs' : 'need'} attention platform-wide</Button
        >
      {/if}
    {/snippet}
  </ListToolbar>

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
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="link" title="No webhook events yet" />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Webhook events, page {data.page} of {Math.max(1, data.totalPages)}"
      rowNavigation
      class={result.isFetching && !result.isRefetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Event</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Business</Table.Head>
          <SortHead {list} key="attempts" label="Attempts" numeric />
          <SortHead {list} key="createdAt" label="Received" />
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as w (w.id)}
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
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</div>

<WebhookDrawer bind:open={drawerOpen} id={openId} {client} />
