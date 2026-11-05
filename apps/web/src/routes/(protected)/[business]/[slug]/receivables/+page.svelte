<script lang="ts">
  import {
    fetchReceivables,
    formatDateKey,
    formatDateTime,
    receivableKeys,
    toSectionState,
    type CustomerReceivable,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    BucketBar,
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    cellMoneyText,
    createDataTable,
    moneyColumn,
    moneyText,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { absMoney, isNegative, isZero } from '$lib/inventory/payables';
  import { ageingBuckets } from '$lib/inventory/purchasing-figures';
  import { RECEIVABLE_FILTERS, type ReceivableFilterId } from '$lib/receivables/format';
  import { browserStaffClient } from '$lib/session/staff';
  import DuesReminderDialog from '$lib/receivables/DuesReminderDialog.svelte';
  import DuesReminderSettingsDialog from '$lib/receivables/DuesReminderSettingsDialog.svelte';
  import type { PageProps } from './$types';

  /**
   * Finance › Receivables (RX-31; UI-4c Report): what customers owe on
   * account. The lead is the balance with its ageing as one bar (days past
   * the due date, business calendar), then what is past due and the
   * credits; the customers below on the shared server `DataTable`, most
   * overdue first. MANAGER+ and the accountant; STAFF never (money). Search,
   * filter and page live in the URL. RX-69: who to remind (the "Due a
   * reminder" filter, last reminded per customer), a reminder by hand per
   * customer or for the ticked rows (preview first), and the schedule.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE: TableUrlOptions = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const filter = $derived<ReceivableFilterId>(
    RECEIVABLE_FILTERS.find((f) => f.id === params.get('filter'))?.id ?? 'all',
  );
  const q = $derived(view.globalFilter ?? '');
  const filters = $derived({
    filter,
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: view.pagination.pageIndex * PAGE_SIZE,
  });

  const list = createQuery(() => ({
    queryKey: receivableKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchReceivables(client, p!.businessId, filters),
    enabled: !!p && !!access?.read,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchReceivables>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(filter !== 'all' || !!q);
  const section = $derived(
    toSectionState(list, { isEmpty: (d) => d.customers.length === 0 && !filtered }),
  );
  const firstRun = $derived(section.status === 'empty');
  const totals = $derived(list.data?.totals[0] ?? null);
  const cur = $derived(totals?.currency ?? p?.currency ?? 'INR');
  const short = (v: string) => moneyText(v, cur)?.short ?? '';
  const cell = (v: string, c: string) => cellMoneyText(v, c)?.short ?? '';
  const filterOptions = $derived(
    RECEIVABLE_FILTERS.map((f) => ({ value: f.id, label: f.label() })),
  );

  function setFilter(v: string) {
    const url = new URL(page.url);
    if (v && v !== 'all') url.searchParams.set('filter', v);
    else url.searchParams.delete('filter');
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function clearFilters() {
    const url = new URL(page.url);
    for (const k of ['q', 'filter', 'page']) url.searchParams.delete(k);
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  const detail = (r: CustomerReceivable) => `${p!.tenant}/receivables/${r.customerId}`;

  // ── RX-69: dues reminders ──────────────────────────────────────────────
  let remindIds = $state<string[]>([]);
  let remindOpen = $state(false);
  let scheduleOpen = $state(false);
  function remind(ids: readonly string[]) {
    remindIds = [...ids];
    remindOpen = true;
  }
  const owesSomething = (r: CustomerReceivable) => !isNegative(r.balance) && !isZero(r.balance);
  const remindedSub = (r: CustomerReceivable) => (r.remindDue ? m.finance_dues_due_now() : null);

  /** Owed, or "Credit ₹500" when the business owes the customer. */
  const owedSub = (r: CustomerReceivable) =>
    r.oldestDue && !isZero(r.overdue)
      ? m.finance_ui_recv_oldest_due({ date: formatDateKey(r.oldestDue) })
      : r.oldestDue
        ? m.finance_ui_recv_next_due({ date: formatDateKey(r.oldestDue) })
        : null;
  const creditSub = (r: CustomerReceivable) =>
    r.creditLimit === null
      ? null
      : m.finance_ui_recv_of_limit({ amount: cell(r.creditLimit, r.currency) });

  const columns: ColumnDef<CustomerReceivable>[] = [
    textColumn<CustomerReceivable>({
      id: 'name',
      header: m.finance_recv_col_customer(),
      value: (r) => r.name,
      sub: owedSub,
      primary: true,
      def: { enableSorting: false, size: 280 },
    }),
    moneyColumn<CustomerReceivable>({
      id: 'balance',
      header: m.finance_recv_col_balance(),
      amount: (r) => (isNegative(r.balance) ? null : r.balance),
      currency: (r) => r.currency,
      sub: (r) =>
        isNegative(r.balance)
          ? m.finance_recv_credit_of({ amount: cell(absMoney(r.balance), r.currency) })
          : null,
      def: { enableSorting: false },
    }),
    moneyColumn<CustomerReceivable>({
      id: 'overdue',
      header: m.finance_recv_overdue(),
      amount: (r) => r.overdue,
      currency: (r) => r.currency,
      tone: (r) => (isZero(r.overdue) ? 'default' : 'warning'),
      def: { enableSorting: false },
    }),
    ...(access?.reminderLog
      ? [
          textColumn<CustomerReceivable>({
            id: 'reminded',
            header: m.finance_dues_col_reminded(),
            value: (r) =>
              r.lastRemindedAt ? formatDateTime(r.lastRemindedAt) : m.finance_dues_never(),
            sub: remindedSub,
            def: { enableSorting: false, meta: { hideOnMobile: true } },
          }),
        ]
      : []),
    moneyColumn<CustomerReceivable>({
      id: 'available',
      header: m.finance_ui_recv_col_credit_left(),
      amount: (r) => r.available,
      currency: (r) => r.currency,
      sub: creditSub,
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    actionsColumn<CustomerReceivable>({
      label: (r) => r.name,
      actions: (r) => [
        { label: m.finance_ui_recv_open_account(), href: detail(r) },
        ...(access?.remind && owesSomething(r)
          ? [{ label: m.finance_dues_remind(), onSelect: () => remind([r.customerId]) }]
          : []),
        {
          label: m.finance_recv_receipts_link(),
          href: `${p!.tenant}/receivables/receipts?customer=${encodeURIComponent(r.customerId)}`,
        },
      ],
    }),
  ];

  const model = createDataTable<CustomerReceivable>({
    get data() {
      return list.data?.customers ?? [];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.customerId,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.finance_recv_search() },
      pagination: { pageSizes: [PAGE_SIZE] },
      selection: !!access?.remind,
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: (next, previous) => {
      const reset = next.globalFilter !== previous.globalFilter;
      const qs = tableStateToSearchParams(
        { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
        URL_STATE,
        page.url.searchParams,
      );
      void goto(`?${qs}`, { keepFocus: true, noScroll: true, replaceState: reset });
    },
  });
  const status = $derived(
    section.status === 'loading' ? 'loading' : section.status === 'error' ? 'error' : 'data',
  );
</script>

<svelte:head><title>{m.finance_recv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_recv_title()} />
    <PageEmpty
      kind="restricted"
      title={m.finance_ui_recv_restricted_title()}
      description={m.finance_recv_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.finance_recv_title()} description={m.finance_ui_recv_lead()}>
      {#snippet meta()}
        {#if list.data}{m.finance_ui_recv_as_of({ date: formatDateKey(list.data.asOf) })}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access.reminderSettings}
          <Button variant="outline" onclick={() => (scheduleOpen = true)} data-dues-schedule-open
            ><Icon name="bell" size={16} />{m.finance_dues_schedule_button()}</Button
          >
        {/if}
        <Button variant="outline" href={`${p.tenant}/receivables/receipts`} data-receipts-link
          ><Icon name="receipts" size={16} />{m.finance_recv_receipts_title()}</Button
        >
      {/snippet}
    </PageHeader>

    {#if firstRun}
      <PageEmpty
        kind="first-run"
        icon="receipts"
        title={m.finance_recv_empty_title()}
        description={m.finance_ui_recv_empty_desc()}
        action={{
          label: m.finance_ui_recv_open_customers(),
          href: `${p.tenant}/customers`,
          icon: 'customers',
        }}
      />
    {:else}
      {#if totals || list.isPending}
        <KpiGrid
          label={m.finance_ui_recv_summary()}
          loading={list.isPending}
          error={list.isError && !list.data
            ? {
                message: m.finance_ui_recv_error(),
                onRetry: () => list.refetch(),
                retrying: list.isFetching,
              }
            : null}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.finance_recv_total_owed()}
              amount={totals && !isNegative(totals.balance) ? totals.balance : '0'}
              currency={cur}
              sub={totals
                ? [
                    isZero(totals.overdue)
                      ? m.finance_ui_recv_nothing_late()
                      : m.finance_ui_recv_past_due_sub({ amount: short(totals.overdue) }),
                    m.finance_ui_recv_customers_owe({ count: totals.customers }),
                  ].join(' · ')
                : null}
              subTone={totals && !isZero(totals.overdue) ? 'warning' : 'default'}
              action={totals && !isZero(totals.overdue) && filter !== 'overdue'
                ? {
                    href: `${p.tenant}/receivables?filter=overdue`,
                    label: m.finance_ui_recv_show_late(),
                  }
                : null}
              loading={list.isPending}
            >
              {#if totals && !isNegative(totals.balance) && !isZero(totals.balance)}
                <BucketBar
                  label={m.finance_ui_recv_ageing()}
                  buckets={ageingBuckets(totals)}
                  total={Number(totals.open)}
                />
              {/if}
            </Kpi>
          {/snippet}
          {#if totals && !isZero(totals.credit)}
            <Kpi
              label={m.finance_recv_credits()}
              amount={totals.credit}
              currency={cur}
              sub={m.finance_ui_recv_credits_sub()}
              action={filter === 'credit'
                ? null
                : {
                    href: `${p.tenant}/receivables?filter=credit`,
                    label: m.finance_ui_recv_show_credits(),
                  }}
            />
          {:else}
            <Kpi
              label={m.finance_recv_credits()}
              value="0"
              quietLine={m.finance_ui_recv_no_credits()}
              loading={list.isPending}
            />
          {/if}
        </KpiGrid>
      {/if}

      <DataTable
        {model}
        label={m.finance_recv_caption()}
        {status}
        errorMessage={m.finance_ui_recv_error()}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={detail}
        rowLabel={(r) => r.name}
        stickyFirstColumn
        skeletonRows={6}
        exportFilename={null}
      >
        {#snippet selectionBar({ count, ids, clear })}
          <Button
            size="sm"
            onclick={() => {
              remind(ids);
              clear();
            }}
            data-dues-bulk
            ><Icon name="bell" size={16} />{m.finance_dues_send_selected({ count })}</Button
          >
        {/snippet}
        {#snippet toolbarEnd()}
          <Select
            aria-label={`${m.finance_recv_filter()}: ${filterOptions.find((o) => o.value === filter)?.label ?? ''}`}
            value={filter}
            options={filterOptions}
            onValueChange={setFilter}
            class="w-48"
          />
        {/snippet}
        {#snippet noResults()}
          <PageEmpty
            kind="filtered"
            title={q
              ? m.finance_ui_recv_no_match_q({ q })
              : m.finance_ui_recv_no_match_filter({
                  filter: filterOptions.find((o) => o.value === filter)?.label ?? '',
                })}
            onClear={clearFilters}
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title={q
              ? m.finance_ui_recv_no_match_q({ q })
              : m.finance_ui_recv_no_match_filter({
                  filter: filterOptions.find((o) => o.value === filter)?.label ?? '',
                })}
            onClear={clearFilters}
          />
        {/snippet}
      </DataTable>
    {/if}
  </div>

  {#if access.remind}
    <DuesReminderDialog
      bind:open={remindOpen}
      {client}
      businessId={p.businessId}
      customerIds={remindIds}
    />
  {/if}
  {#if access.reminderSettings}
    <DuesReminderSettingsDialog
      bind:open={scheduleOpen}
      {client}
      businessId={p.businessId}
      canEdit={access.reminderSchedule}
    />
  {/if}
{/if}
