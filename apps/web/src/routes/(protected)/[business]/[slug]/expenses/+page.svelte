<script lang="ts">
  import {
    addDays,
    dateKey,
    expenseKeys,
    expensesExportPath,
    fetchExpenseCategories,
    fetchExpenseList,
    fetchExpenseSummary,
    formatDayKey,
    isDateKey,
    shortDay,
    type ExpenseListFilters,
    type ExpenseRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { EXPENSE_STATUSES, type ExpenseStatus } from '@ocopus/domain/browser';
  import {
    Alert,
    DataTable,
    DateStepper,
    PageEmpty,
    PageHeader,
    SegmentedControl,
    Select,
    createDataTable,
    searchParamsToTableState,
    tableStateToSearchParams,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import ExpenseFigures from '$lib/finance/expenses/ExpenseFigures.svelte';
  import ExpensesActions from '$lib/finance/expenses/ExpensesActions.svelte';
  import ExpensesGate from '$lib/finance/expenses/ExpensesGate.svelte';
  import ExpensesTabs from '$lib/finance/expenses/ExpensesTabs.svelte';
  import { expenseColumns, expenseHref } from '$lib/finance/expenses/columns';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses, one day (finance-brief §5.3, FIN-FR-29/-30/-62/-63; UI-4c
   * List): the day's server figures against the day before (roles that read
   * totals), a status filter with the server's counts, a category filter,
   * and the day's expenses on the shared `DataTable` (a row opens its
   * sheet). `?date=` holds the day (a business-timezone key). With no
   * categories yet the page is one first run with "Add a category" (the
   * old "··· → Categories" banner). STAFF see only their own expenses and
   * no totals.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();

  const PAGE_SIZE = 20;
  const URL_STATE: TableUrlOptions = { defaultPageSize: PAGE_SIZE };
  const params = $derived(page.url.searchParams);
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const day = $derived.by(() => {
    const d = params.get('date');
    return d && isDateKey(d) && d <= today ? d : today;
  });
  const before = $derived(today ? addDays(day, -1) : '');
  const status = $derived(
    (Object.values(EXPENSE_STATUSES) as string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as ExpenseStatus)
      : undefined,
  );
  const categoryId = $derived(params.get('category') || undefined);
  const ready = $derived(!!p && !!access?.read);
  const totals = $derived(ready && !!access?.summary);

  const filters = $derived<ExpenseListFilters>({
    from: day,
    to: day,
    status,
    categoryId,
    limit: PAGE_SIZE,
    offset: view.pagination.pageIndex * PAGE_SIZE,
  });

  const summary = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', day, day),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, day, day),
    enabled: totals && !!day,
  }));
  const previous = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', before, before),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, before, before),
    enabled: totals && !!before,
  }));
  const list = createQuery(() => ({
    queryKey: expenseKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchExpenseList(client, p!.businessId, filters),
    enabled: ready && !!day,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchExpenseList>> | undefined) => prev,
  }));
  const categories = createQuery(() => ({
    queryKey: expenseKeys.categories(p?.businessId ?? '', true),
    queryFn: () => fetchExpenseCategories(client, p!.businessId, true),
    enabled: ready,
  }));

  const cur = $derived(summary.data?.currency ?? list.data?.currency ?? p?.currency ?? 'INR');
  const own = $derived(!access?.summary || list.data?.scope === 'own');
  const counts = $derived(list.data?.counts);
  const statusOptions = $derived(
    (
      [
        ['all', m.common_all, counts?.all],
        ['pending', m.finance_expense_status_pending, counts?.pending],
        ['approved', m.finance_expense_status_approved, counts?.approved],
        ['paid', m.finance_expense_status_paid, counts?.paid],
        ['rejected', m.finance_expense_status_rejected, counts?.rejected],
      ] as const
    )
      .filter(([value, , count]) => value === 'all' || value === status || (count ?? 0) > 0)
      .map(([value, label, count]) => ({ value, label: label(), count: count ?? undefined })),
  );
  const categoryOptions = $derived([
    { value: '', label: m.finance_all_categories() },
    ...(categories.data ?? []).map((c) => ({
      value: c.id,
      label: c.isActive ? c.name : m.finance_cat_hidden({ name: c.name }),
    })),
  ]);
  const exportHref = $derived(
    p
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { from: day, to: day, status, categoryId })}`
      : null,
  );
  const dayLabel = $derived(
    day === today ? m.finance_today_day({ day: shortDay(day) }) : day ? formatDayKey(day) : '',
  );
  const filtered = $derived(!!status || !!categoryId);
  const nothingThisDay = $derived(
    !!list.data &&
      list.data.total === 0 &&
      !filtered &&
      (!totals || summary.data?.totalAmount === 0),
  );

  let categoriesOpen = $state(false);
  let formOpen = $state(false);
  let noCategories = $state(false);

  const model = createDataTable<ExpenseRow>({
    get data() {
      return list.data?.expenses ?? [];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    get columns() {
      return expenseColumns({ today });
    },
    getRowId: (e) => e.id,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: (next) => {
      const qs = tableStateToSearchParams(next, URL_STATE, page.url.searchParams);
      void goto(`?${qs}`, { keepFocus: true, noScroll: true });
    },
  });
</script>

<svelte:head
  ><title>{m.finance_expenses_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_expenses_title()} />
    <ExpensesGate page={p} {access} />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_expenses_title()}
      description={own ? m.finance_day_lead_own() : m.finance_day_lead()}
    >
      {#snippet actions()}
        <DateStepper
          value={day}
          {today}
          max={today}
          format={(k) => formatDayKey(k)}
          onchange={(k) => setQuery(page.url, { date: k === today ? null : k })}
        />
        <ExpensesActions
          page={p}
          {access}
          {client}
          {today}
          defaultDate={day}
          {exportHref}
          bind:categoriesOpen
          bind:formOpen
          bind:noCategories
        />
      {/snippet}
      {#snippet tabs()}<ExpensesTabs page={p} {access} {client} current="day" />{/snippet}
    </PageHeader>

    {#if access.graceReadOnly}
      <Alert tone="warning">{m.finance_expenses_grace()}</Alert>
    {/if}

    {#if noCategories && access.create && !access.graceReadOnly}
      <PageEmpty
        kind="first-run"
        icon="tag"
        title={m.finance_ui_exp_no_categories_title()}
        description={access.categories
          ? m.finance_ui_exp_no_categories_body()
          : m.finance_expense_no_categories_staff()}
        action={access.categories
          ? {
              label: m.finance_ui_exp_add_category(),
              icon: 'plus',
              onclick: () => (categoriesOpen = true),
            }
          : null}
      />
    {:else if nothingThisDay}
      <PageEmpty
        kind={day === today ? 'first-run' : 'filtered'}
        icon="receipts"
        title={own
          ? m.finance_expenses_none_own({ day: dayLabel })
          : m.finance_expenses_none({ day: dayLabel })}
        description={access.create
          ? m.finance_expenses_none_desc_add()
          : m.finance_expenses_none_desc()}
        action={day === today && access.create && !access.graceReadOnly
          ? { label: m.finance_form_add_title(), icon: 'plus', onclick: () => (formOpen = true) }
          : null}
        onClear={day === today ? undefined : () => setQuery(page.url, { date: null })}
      />
    {:else}
      {#if totals}
        <ExpenseFigures
          label={m.finance_expenses_on({ period: dayLabel })}
          leadLabel={m.finance_fig_spent()}
          summary={summary.data ?? null}
          previous={previous.data ?? null}
          vs={m.finance_ui_exp_vs({ period: before ? shortDay(before) : '' })}
          currency={cur}
          loading={summary.isPending}
          error={summary.isError && !summary.data
            ? {
                message: m.finance_day_totals_error(),
                onRetry: () => summary.refetch(),
                retrying: summary.isFetching,
              }
            : null}
          approvalsHref={access.queue ? `${p.tenant}/expenses/approvals` : null}
        />
      {/if}

      <DataTable
        {model}
        label={m.finance_expenses_on({ period: dayLabel })}
        status={list.isPending ? 'loading' : list.isError && !list.data ? 'error' : 'data'}
        errorMessage={m.finance_expenses_error()}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={(e) => expenseHref(page.url, e.id)}
        rowLabel={(e) => e.title}
        stickyFirstColumn
        skeletonRows={5}
        exportFilename={null}
      >
        {#snippet toolbarEnd()}
          <div class="flex flex-wrap items-center gap-2">
            {#if statusOptions.length > 1}
              <SegmentedControl
                size="touch"
                aria-label={m.finance_expense_status_tabs()}
                value={status ?? 'all'}
                options={statusOptions}
                onValueChange={(v) => setQuery(page.url, { status: v === 'all' ? null : v })}
              />
            {/if}
            <Select
              value={categoryId ?? ''}
              options={categoryOptions}
              onValueChange={(v) => setQuery(page.url, { category: v || null })}
              aria-label={categoryId
                ? m.finance_category_filter_aria({
                    name: categoryOptions.find((o) => o.value === categoryId)?.label ?? '',
                  })
                : m.finance_all_categories()}
              class="w-52"
            />
          </div>
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title={m.finance_expenses_no_match()}
            description={m.finance_expenses_no_match_desc()}
            onClear={() => setQuery(page.url, { status: null, category: null })}
          />
        {/snippet}
      </DataTable>
    {/if}
  </div>
{/if}
