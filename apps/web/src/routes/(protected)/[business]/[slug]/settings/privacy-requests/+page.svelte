<script lang="ts">
  import {
    fetchBusinessPrivacyRequest,
    fetchBusinessPrivacyRequests,
    formatCount,
    formatDate,
    privacyRequestKeys,
    updateBusinessPrivacyRequest,
    type BusinessPrivacyRequestListParams,
    type PrivacyRequestRow,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { guestNoticePath } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import {
    clockLabel,
    daysRemainingLabel,
    kindLabel,
    statusLabel,
    subjectKindLabel,
  } from '$lib/privacy/labels';
  import {
    Badge,
    Button,
    Cell,
    DataTable,
    ErrorState,
    FilterBar,
    Icon,
    Input,
    FactList,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    Sheet,
    createDataTable,
    renderComponent,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import RequestActions from '$lib/privacy/RequestActions.svelte';
  import { contactFacts, contactNote, requestFacts } from '$lib/privacy/request-facts';
  import { customersHrefForRequest } from '$lib/customers/privacy-handoff';
  import { settingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * Settings › Privacy requests (compliance PR-4; UI-4e List). Your business
   * is the data fiduciary for its guests: when one asks (through the request
   * form Luna runs, or by writing to us) the request lands here with the days
   * left to answer. Owners and managers answer it with the customer export
   * or erase and close it with the outcome. Newest first; filters, search
   * and sort in the URL (the email links search by reference). A row holds
   * what is asked and its clock, never the guest's contact details.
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
    () => ({ isEmpty: (r) => r.data.length === 0 && list.view.activeFilters === 0 }),
  );

  const ALL = '';
  const stateOptions = $derived([
    { value: ALL, label: m.privacy_settings_state_all() },
    { value: 'active', label: m.privacy_settings_state_open() },
    { value: 'closed', label: m.privacy_settings_state_closed() },
  ]);

  // ── search, debounced into the URL ──
  let searchText = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const fromUrl = list.view.search ?? '';
    if (timer === undefined && fromUrl !== searchText.trim()) searchText = fromUrl;
  });
  onMount(() => () => clearTimeout(timer));
  function onSearch(value: string) {
    searchText = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      list.set({ q: value.trim() || null });
    }, 300);
  }
  function clearFilters() {
    clearTimeout(timer);
    timer = undefined;
    searchText = '';
    list.reset();
  }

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

  const clockTone = (state: string) =>
    state === 'overdue' ? 'destructive' : state === 'alert' ? 'warning' : 'default';
  const quietClock = (r: PrivacyRequestRow) =>
    r.clock.state === 'not_started' || r.clock.state === 'closed';

  const columns: ColumnDef<PrivacyRequestRow>[] = [
    {
      id: 'request',
      header: m.privacy_head_request(),
      accessorFn: (r) => kindLabel(r.kind),
      enableSorting: false,
      size: 260,
      meta: { label: m.privacy_head_request(), primary: true },
      cell: ({ row }) => renderSnippet(requestCell, row.original),
    },
    textColumn<PrivacyRequestRow>({
      id: 'receivedAt',
      header: m.privacy_head_received(),
      value: (r) => (r.receivedAt ? formatDate(r.receivedAt) : m.privacy_not_verified()),
      def: { size: 150 },
    }),
    {
      id: 'dueAt',
      header: m.privacy_head_days_left(),
      accessorFn: (r) => r.clock.daysRemaining ?? Number.MAX_SAFE_INTEGER,
      size: 150,
      meta: { label: m.privacy_head_days_left() },
      cell: ({ row }) =>
        renderComponent(Cell, {
          value: quietClock(row.original)
            ? clockLabel(row.original.clock.state)
            : daysRemainingLabel(row.original.clock.daysRemaining),
          tone: clockTone(row.original.clock.state),
          quiet: quietClock(row.original),
        }),
    },
  ];

  const model = createDataTable<PrivacyRequestRow>({
    get data() {
      return result.data?.data ?? [];
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: { sorting: true, pagination: { pageSizes: [result.data?.limit ?? 25] } },
    state: {
      get sorting() {
        const v = list.view;
        return v.sortBy === 'receivedAt' || v.sortBy === 'dueAt'
          ? [{ id: v.sortBy, desc: v.sortOrder === 'desc' }]
          : [];
      },
      get pagination() {
        return { pageIndex: list.view.page - 1, pageSize: result.data?.limit ?? 25 };
      },
    },
    onStateChange: (next, previous) => {
      if (JSON.stringify(next.sorting) !== JSON.stringify(previous.sorting)) {
        const s = next.sorting[0];
        list.set(s ? { sort: s.id, order: s.desc ? 'desc' : 'asc' } : { sort: null, order: null });
        return;
      }
      const idx = next.pagination.pageIndex;
      if (idx !== list.view.page - 1) list.setPage(idx + 1);
    },
  });
  const tableStatus = $derived(
    section.current.status === 'loading'
      ? 'loading'
      : section.current.status === 'error'
        ? 'error'
        : 'data',
  );
  const metaLine = $derived(
    result.data
      ? [
          result.data.openCount > 0
            ? m.privacy_settings_open({ count: result.data.openCount })
            : null,
          result.data.overdueCount > 0
            ? m.privacy_settings_overdue({ count: result.data.overdueCount })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '',
  );
  const countText = $derived(
    result.data && list.view.activeFilters > 0
      ? m.cust_u4_count({ count: result.data.total, shown: formatCount(result.data.total) })
      : null,
  );
</script>

<svelte:head><title>{m.privacy_settings_head_title({ business: ws.name })}</title></svelte:head>

{#snippet requestCell(r: PrivacyRequestRow)}
  <div class="flex min-w-0 flex-col items-start">
    <Button
      variant="link"
      class="h-auto min-h-10 px-0 font-medium text-foreground"
      data-row-primary
      href={`${ws.base}/privacy-requests?q=${r.reference}`}
      onclick={(e: MouseEvent) => {
        e.preventDefault();
        openId = r.id;
      }}>{kindLabel(r.kind)}</Button
    >
    <span class="text-xs text-muted-foreground">
      <span class="tabular-nums">{r.reference}</span> · {subjectKindLabel(r.subjectKind)}
    </span>
    <!-- Exceptions only: "Days left" already says closed or not started. -->
    {#if r.status === 'rejected' || r.status === 'withdrawn'}
      <Badge tone="neutral" class="mt-1 h-5 px-2">{statusLabel(r.status)}</Badge>
    {/if}
  </div>
{/snippet}

{#snippet how()}
  <RichText text={m.privacy_settings_how({ path: slot('path') })}
    >{#snippet part()}<span class="font-mono text-xs">{guestNoticePath(ws.slug)}</span
      >{/snippet}</RichText
  >
{/snippet}

<div class="flex flex-col gap-8">
  <PageHeader title={m.privacy_settings_title()} description={m.privacy_settings_lead()}>
    {#snippet meta()}{metaLine}{/snippet}
  </PageHeader>

  {#if section.current.status === 'empty'}
    <PageEmpty kind="first-run" icon="privacy" title={m.privacy_settings_empty()}>
      {#snippet actions()}<p class="max-w-prose text-sm text-muted-foreground">
          {@render how()}
        </p>{/snippet}
    </PageEmpty>
  {:else}
    <Section title={m.privacy_settings_title()} count={result.data?.total ?? null}>
      <div class="flex flex-col gap-4" role="search" aria-label={m.privacy_settings_filter()}>
        <FilterBar count={countText}>
          {#snippet search()}
            <div class="relative min-w-0 flex-1">
              <Icon
                name="search"
                size={16}
                class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                value={searchText}
                placeholder={m.privacy_settings_search()}
                aria-label={m.cust_u4_dsr_search()}
                oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
                class="h-11 pl-9"
              />
            </div>
          {/snippet}
          {#snippet filters()}
            <Select
              options={stateOptions}
              value={list.view.facets.state ?? ALL}
              aria-label={`${m.privacy_settings_state()}: ${
                stateOptions.find((o) => o.value === (list.view.facets.state ?? ALL))?.label ?? ''
              }`}
              onValueChange={(v) => list.set({ state: v || null })}
              class="w-44"
            />
          {/snippet}
          {#snippet end()}
            <Button
              variant="ghost"
              class="min-h-11"
              loading={result.isFetching}
              onclick={() => {
                list.release();
                void result.refetch();
              }}><Icon name="refresh" size={16} />{m.cust_u4_dsr_refresh()}</Button
            >
          {/snippet}
        </FilterBar>
        <DataTable
          {model}
          label={m.privacy_settings_title()}
          status={tableStatus}
          errorMessage={m.privacy_settings_load_failed()}
          onRetry={() => result.refetch()}
          retrying={result.isFetching}
          rowLabel={(r) => kindLabel(r.kind)}
          stickyFirstColumn
          skeletonRows={5}
        >
          {#snippet empty()}
            <PageEmpty kind="filtered" title={m.cust_u4_dsr_no_match()} onClear={clearFilters} />
          {/snippet}
        </DataTable>
      </div>
      {#snippet footnote()}{@render how()}{/snippet}
    </Section>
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
      {@const r = detail.data}
      <div class="flex flex-col gap-8">
        <FactList label={m.privacy_settings_sheet_title()} facts={requestFacts(r)} />
        {#if r.contact}
          <Section title={m.privacy_panel_what_they_wrote()} description={contactNote(r)} level={3}>
            <div class="flex flex-col gap-3">
              <FactList label={m.privacy_panel_what_they_wrote()} facts={contactFacts(r)} />
              {#if r.contact.message}
                <p class="text-sm leading-6 whitespace-pre-line">{r.contact.message}</p>
              {/if}
            </div>
          </Section>
        {/if}
        {#if canEdit && (r.status === 'open' || r.status === 'in_progress')}
          <Section title={m.privacy_panel_answer_it()} level={3}>
            <RequestActions
              request={r}
              {canEdit}
              onUpdate={update}
              customersHref={customersHrefForRequest(ws.tenant, r)}
            />
          </Section>
        {/if}
      </div>
    {:else if detail.isError}
      <ErrorState
        level={3}
        title={m.privacy_settings_detail_failed()}
        message={detail.error?.message ?? ''}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
      />
    {:else}
      <FactList label={m.privacy_settings_detail_loading()} facts={[]} loading skeleton={5} />
    {/if}
  </Sheet.Content>
</Sheet.Root>
