<script lang="ts">
  import {
    fetchBusinessPrivacyRequest,
    fetchBusinessPrivacyRequests,
    privacyRequestKeys,
    updateBusinessPrivacyRequest,
    type BusinessPrivacyRequestListParams,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { DSR_KIND_LABELS, guestNoticePath, type DsrKind } from '@ocopus/domain/browser';
  import { Badge, ErrorState, Field, Select, Sheet, Skeleton } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import PrivacyRequestPanel from '$lib/privacy/PrivacyRequestPanel.svelte';
  import PrivacyRequestTable from '$lib/privacy/PrivacyRequestTable.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * Settings › Privacy requests (compliance PR-4). Your business is the data
   * fiduciary for its guests: when one asks (through the request form Luna
   * runs, or by writing to us) the request lands here with the days left to
   * answer. Owners and managers answer it with the customer export or erase
   * and close it with the outcome. Newest first; filters and search in the
   * URL (the email links search by reference).
   */
  const ws = settingsWorkspace();
  const canEdit = $derived(ws.access.sections['privacy-requests'].write);

  const list = new AdminList({
    facets: { state: ['active', 'closed'] },
    sortKeys: ['createdAt', 'receivedAt', 'dueAt'],
    defaultSort: 'createdAt',
    dates: false,
    search: true,
  });
  const query = $derived(list.params as BusinessPrivacyRequestListParams);

  const result = createQuery(() => ({
    queryKey: privacyRequestKeys.businessList(ws.businessId, query),
    queryFn: () => fetchBusinessPrivacyRequests(ws.client, ws.businessId, query),
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );

  const ALL = '';
  const stateOptions = [
    { value: ALL, label: 'Open and closed' },
    { value: 'active', label: 'Open' },
    { value: 'closed', label: 'Closed' },
  ];

  let openId = $state<string | null>(null);
  const detail = createQuery(() => ({
    queryKey: privacyRequestKeys.businessDetail(ws.businessId, openId ?? ''),
    queryFn: () => fetchBusinessPrivacyRequest(ws.client, ws.businessId, openId!),
    enabled: !!openId,
    staleTime: 10_000,
  }));

  // The owners' email links search by reference: open it when it is the only match.
  let autoOpened = false;
  $effect(() => {
    const d = result.data;
    if (
      !autoOpened &&
      d &&
      !result.isPlaceholderData &&
      list.view.search &&
      d.data.length === 1 &&
      openId === null
    ) {
      autoOpened = true;
      openId = d.data[0]!.id;
    }
  });

  async function update(body: UpdatePrivacyRequestBody) {
    const next = await updateBusinessPrivacyRequest(ws.client, ws.businessId, openId!, body);
    ws.queryClient.setQueryData(privacyRequestKeys.businessDetail(ws.businessId, next.id), next);
    await ws.queryClient.invalidateQueries({
      queryKey: ['privacy-requests', 'business', ws.businessId, 'list'],
    });
    return next;
  }
</script>

<svelte:head><title>Privacy requests · {ws.name}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Privacy requests"
    lead="Guests can ask what you hold about them, to correct it, or to erase it. You decide and reply: the law gives you 90 days, or 30 for guests in the EU and UK."
  />

  <p class="mb-4 max-w-2xl text-sm leading-6 text-muted-foreground">
    Guests reach you through your privacy page (<span class="font-mono text-xs"
      >{guestNoticePath(ws.slug)}</span
    >) or Luna’s request form. We email the owners when one arrives and again when three quarters of
    the time has gone.
  </p>

  <ListToolbar
    {list}
    label="Filter privacy requests"
    searchPlaceholder="Reference, like DSR-20261018-AB12"
    total={result.data?.total}
    noun={['request', 'requests']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={() => {
      list.release();
      void result.refetch();
    }}
  >
    {#snippet filters()}
      <Field.Root class="w-44">
        <Field.Label>State</Field.Label>
        <Select
          options={stateOptions}
          value={list.view.facets.state ?? ALL}
          onValueChange={(v) => list.set({ state: v || null })}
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
      headers={['Request', 'Received', 'Days left', 'Status']}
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
    <ListEmpty {list} icon="privacy" title="No privacy requests yet" />
  {:else if result.data}
    <PrivacyRequestTable
      data={result.data}
      {list}
      fetching={result.isFetching && !result.isRefetching}
      hrefOf={(id) => `${ws.base}/privacy-requests?q=${id}`}
      onOpen={(id) => (openId = id)}
    />
    <Pager
      page={result.data.page}
      totalPages={result.data.totalPages}
      onPage={(p) => list.setPage(p)}
    />
  {/if}
</div>

<Sheet.Root
  open={!!openId}
  onOpenChange={(v) => {
    if (!v) openId = null;
  }}
>
  <Sheet.Content side="right" class="w-[min(36rem,100%-2rem)] gap-6 overflow-y-auto p-6">
    <Sheet.Header class="pr-12">
      <Sheet.Title
        >{detail.data
          ? (DSR_KIND_LABELS[detail.data.kind as DsrKind] ?? detail.data.kind)
          : 'Privacy request'}</Sheet.Title
      >
      <Sheet.Description>A guest’s request about the data your business holds.</Sheet.Description>
    </Sheet.Header>
    {#if detail.data}
      <PrivacyRequestPanel
        request={detail.data}
        {canEdit}
        onUpdate={update}
        customersHref={`${ws.tenant}/customers`}
      />
    {:else if detail.isError}
      <ErrorState
        level={3}
        title="Couldn’t load this request"
        message={detail.error?.message ?? ''}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
      />
    {:else}
      <div
        class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[9rem_minmax(0,1fr)]"
        aria-busy="true"
        aria-label="Loading the request"
      >
        {#each Array.from({ length: 8 }, (_, i) => i) as i (i)}
          <Skeleton class="h-4 w-20" /><Skeleton class="h-4 {i % 3 === 0 ? 'w-40' : 'w-28'}" />
        {/each}
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
