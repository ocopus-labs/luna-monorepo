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
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { EXPENSE_STATUSES, type ExpenseStatus } from '@ocopus/domain/browser';
  import {
    Button,
    DateStepper,
    EmptyState,
    ErrorState,
    FigureStrip,
    Icon,
    PageTabs,
    Select,
    Skeleton,
    type Figure,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { money } from '$lib/finance/format';
  import ExpensesShell from '$lib/finance/expenses/ExpensesShell.svelte';
  import ExpenseList from '$lib/finance/expenses/ExpenseList.svelte';
  import { compareHint } from '$lib/finance/expenses/format';
  import { setQuery, tabHref } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses, one day (finance-brief §5.3, FIN-FR-29/-30/-62/-63): the day's
   * server summary as a figure strip with deltas against the day before,
   * status tabs with the server's counts, a category filter, and the day's
   * expenses. `?date=` holds the day (a business-timezone key), so a past
   * day is a link; filters and the page survive reload. Without the summary
   * (STAFF) there is no figure strip: the list is their own expenses, with
   * each one's amount and approval status, and no totals.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();

  const PAGE_SIZE = 20;
  const params = $derived(page.url.searchParams);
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
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const openId = $derived(params.get('expense'));
  const ready = $derived(!!p && !!access?.read);
  const totals = $derived(ready && !!access?.summary);

  const filters = $derived<ExpenseListFilters>({
    from: day,
    to: day,
    status,
    categoryId,
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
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
  const vs = $derived(before ? shortDay(before) : '');
  const prev = $derived(previous.data ?? null);
  const s = $derived(summary.data ?? null);
  const lead = $derived<Figure>({
    id: 'spent',
    label: m.finance_fig_spent(),
    title: m.finance_fig_spent_title(),
    value: s ? money(s.totalAmount, cur) : null,
    hint: s
      ? prev
        ? compareHint(prev.totalAmount, cur, { on: vs })
        : m.finance_fig_spent_hint()
      : null,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'pending',
      label: m.finance_expense_status_pending(),
      value: s ? money(s.pendingAmount, cur) : null,
      hint: s
        ? s.counts.pending
          ? m.finance_fig_waiting_approval({ count: s.counts.pending })
          : m.finance_fig_none_waiting()
        : null,
      pending: !!s && s.pendingAmount > 0,
    },
    {
      id: 'approved',
      label: m.finance_expense_status_approved(),
      value: s ? money(s.approvedAmount, cur) : null,
      hint: s && prev ? compareHint(prev.approvedAmount, cur, { on: vs }) : null,
    },
    {
      id: 'paid',
      label: m.finance_expense_status_paid(),
      value: s ? money(s.paidAmount, cur) : null,
      hint: s && prev ? compareHint(prev.paidAmount, cur, { on: vs }) : null,
    },
    ...(s && s.rejectedAmount > 0
      ? [
          {
            id: 'rejected',
            label: m.finance_expense_status_rejected(),
            value: money(s.rejectedAmount, cur),
            hint: m.finance_fig_not_counted(),
            tone: 'muted' as const,
          },
        ]
      : []),
  ]);

  const counts = $derived(list.data?.counts);
  const tabs = $derived(
    (
      [
        [null, m.common_all, counts?.all],
        ['pending', m.finance_expense_status_pending, counts?.pending],
        ['approved', m.finance_expense_status_approved, counts?.approved],
        ['paid', m.finance_expense_status_paid, counts?.paid],
        ['rejected', m.finance_expense_status_rejected, counts?.rejected],
      ] as const
    ).map(([value, label, count]) => ({
      href: tabHref(page.url, 'status', value),
      label: label(),
      count: count ?? null,
      current: (status ?? null) === value,
      attention: value === 'pending' && (count ?? 0) > 0,
    })),
  );
  const categoryOptions = $derived([
    { value: '', label: m.finance_all_categories() },
    ...(categories.data ?? []).map((c) => ({
      value: c.id,
      label: c.isActive ? c.name : m.finance_cat_hidden({ name: c.name }),
    })),
  ]);

  const total = $derived(list.data?.total ?? 0);
  const firstRow = $derived(total === 0 ? 0 : (pageNo - 1) * PAGE_SIZE + 1);
  const lastRow = $derived(Math.min(total, pageNo * PAGE_SIZE));
  const exportHref = $derived(
    p
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { from: day, to: day, status, categoryId })}`
      : null,
  );
  const dayLabel = $derived(
    day === today ? m.finance_today_day({ day: shortDay(day) }) : day ? formatDayKey(day) : '',
  );
</script>

<ExpensesShell
  page={p}
  {access}
  {client}
  current="day"
  {today}
  defaultDate={day}
  lead={own ? m.finance_day_lead_own() : m.finance_day_lead()}
  {exportHref}
>
  {#snippet controls()}
    <DateStepper
      value={day}
      {today}
      max={today}
      format={(k) => formatDayKey(k)}
      onchange={(k) => setQuery(page.url, { date: k === today ? null : k })}
    />
  {/snippet}

  {#if totals}
    {#if summary.isError && !summary.data}
      <ErrorState
        title={m.finance_day_totals_error()}
        message={summary.error.message}
        onRetry={() => summary.refetch()}
        class="items-start text-left"
      />
    {:else}
      <FigureStrip
        label={m.finance_expenses_on({ period: dayLabel })}
        caption={dayLabel}
        loading={summary.isPending}
        {lead}
        {figures}
      />
    {/if}
  {/if}

  <section aria-labelledby="list-h" class="flex flex-col gap-3">
    <h2 id="list-h" class="sr-only">{m.finance_expenses_on({ period: dayLabel })}</h2>
    <div class="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div class="border-b lg:flex-1">
        <PageTabs label={m.finance_expense_status_tabs()} {tabs} />
      </div>
      <div class="flex items-center gap-2">
        <Select
          value={categoryId ?? ''}
          options={categoryOptions}
          onValueChange={(v) => setQuery(page.url, { category: v || null })}
          aria-label={categoryId
            ? m.finance_category_filter_aria({
                name: categoryOptions.find((o) => o.value === categoryId)?.label ?? '',
              })
            : m.finance_all_categories()}
          class="w-full sm:w-52"
        />
        {#if status || categoryId}
          <Button
            variant="ghost"
            size="sm"
            onclick={() => setQuery(page.url, { status: null, category: null })}
            >{m.finance_clear_filters()}</Button
          >
        {/if}
      </div>
    </div>

    {#if list.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">{m.finance_expenses_loading()}</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24 max-md:hidden" /><Skeleton
              class="h-5 w-20 rounded-full"
            /><Skeleton class="ml-auto h-4 w-20" />
          </div>
        {/each}
      </div>
    {:else if list.isError && !list.data}
      <ErrorState
        title={m.finance_expenses_error()}
        message={list.error.message}
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if (list.data?.expenses.length ?? 0) === 0}
      <EmptyState
        icon="receipts"
        align="start"
        title={status || categoryId
          ? m.finance_expenses_no_match()
          : own
            ? m.finance_expenses_none_own({ day: dayLabel })
            : m.finance_expenses_none({ day: dayLabel })}
        description={status || categoryId
          ? m.finance_expenses_no_match_desc()
          : access?.create
            ? m.finance_expenses_none_desc_add()
            : m.finance_expenses_none_desc()}
      />
    {:else if list.data && p}
      <ExpenseList
        rows={list.data.expenses}
        label={m.finance_expenses_on({ period: dayLabel })}
        {today}
        {openId}
        dimmed={list.isFetching}
        onOpen={(id) => setQuery(page.url, { expense: id }, false)}
      />
      {#if total > PAGE_SIZE}
        <nav
          class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
          aria-label={m.finance_pages()}
        >
          <span class="tabular-nums" role="status"
            >{m.finance_rows_of({ first: firstRow, last: lastRow, total })}</span
          >
          <span class="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pageNo <= 1}
              onclick={() =>
                setQuery(page.url, { page: pageNo - 1 > 1 ? String(pageNo - 1) : null })}
              ><Icon name="chevron-left" size={16} />{m.finance_previous()}</Button
            >
            <Button
              variant="outline"
              size="sm"
              disabled={lastRow >= total}
              onclick={() => setQuery(page.url, { page: String(pageNo + 1) })}
              >{m.finance_next()}<Icon name="chevron-right" size={16} /></Button
            >
          </span>
        </nav>
      {/if}
    {/if}
  </section>
</ExpensesShell>
