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
  import { guestNoticePath } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { kindLabel } from '$lib/privacy/labels';
  import { Badge, ErrorState, Field, Select, Sheet, Skeleton } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import PrivacyRequestPanel from '$lib/privacy/PrivacyRequestPanel.svelte';
  import { customersHrefForRequest } from '$lib/customers/privacy-handoff';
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
  const stateOptions = $derived([
    { value: ALL, label: m.privacy_settings_state_all() },
    { value: 'active', label: m.privacy_settings_state_open() },
    { value: 'closed', label: m.privacy_settings_state_closed() },
  ]);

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

<svelte:head><title>{m.privacy_settings_head_title({ business: ws.name })}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader title={m.privacy_settings_title()} lead={m.privacy_settings_lead()} />

  <p class="mb-4 max-w-2xl text-sm leading-6 text-muted-foreground">
    <RichText text={m.privacy_settings_how({ path: slot('path') })}
      >{#snippet part()}<span class="font-mono text-xs">{guestNoticePath(ws.slug)}</span
        >{/snippet}</RichText
    >
  </p>

  <ListToolbar
    {list}
    label={m.privacy_settings_filter()}
    searchPlaceholder={m.privacy_settings_search()}
    total={result.data?.total}
    noun={[m.privacy_noun_request(), m.privacy_noun_requests()]}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={() => {
      list.release();
      void result.refetch();
    }}
  >
    {#snippet filters()}
      <Field.Root class="w-44">
        <Field.Label>{m.privacy_settings_state()}</Field.Label>
        <Select
          options={stateOptions}
          value={list.view.facets.state ?? ALL}
          onValueChange={(v) => list.set({ state: v || null })}
        />
      </Field.Root>
    {/snippet}
    {#snippet meta()}
      {#if result.data && result.data.overdueCount > 0}
        <Badge tone="destructive"
          >{m.privacy_settings_overdue({ count: result.data.overdueCount })}</Badge
        >
      {/if}
      {#if result.data && result.data.openCount > 0}
        <Badge tone="warning">{m.privacy_settings_open({ count: result.data.openCount })}</Badge>
      {/if}
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label={m.privacy_settings_loading()}
      headers={[
        m.privacy_head_request(),
        m.privacy_head_received(),
        m.privacy_head_days_left(),
        m.privacy_head_status(),
      ]}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title={m.privacy_settings_load_failed()}
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="privacy" title={m.privacy_settings_empty()} />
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
        >{detail.data ? kindLabel(detail.data.kind) : m.privacy_settings_sheet_title()}</Sheet.Title
      >
      <Sheet.Description>{m.privacy_settings_sheet_desc()}</Sheet.Description>
    </Sheet.Header>
    {#if detail.data}
      <PrivacyRequestPanel
        request={detail.data}
        {canEdit}
        onUpdate={update}
        customersHref={customersHrefForRequest(ws.tenant, detail.data)}
      />
    {:else if detail.isError}
      <ErrorState
        level={3}
        title={m.privacy_settings_detail_failed()}
        message={detail.error?.message ?? ''}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
      />
    {:else}
      <div
        class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[9rem_minmax(0,1fr)]"
        aria-busy="true"
        aria-label={m.privacy_settings_detail_loading()}
      >
        {#each Array.from({ length: 8 }, (_, i) => i) as i (i)}
          <Skeleton class="h-4 w-20" /><Skeleton class="h-4 {i % 3 === 0 ? 'w-40' : 'w-28'}" />
        {/each}
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
