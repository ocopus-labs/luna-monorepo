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
  import { EXPENSE_STATUSES, type ExpenseStatus } from '@ocopus/domain';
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

  const cur = $derived(summary.data?.currency ?? p?.currency ?? 'INR');
  const own = $derived(!access?.summary || list.data?.scope === 'own');
  const vs = $derived(before ? shortDay(before) : '');
  const prev = $derived(previous.data ?? null);
  const s = $derived(summary.data ?? null);
  const lead = $derived<Figure>({
    id: 'spent',
    label: 'Spent',
    title: 'Pending + approved + paid. Rejected spend never counts.',
    value: s ? money(s.totalAmount, cur) : null,
    hint: s ? (prev ? compareHint(prev.totalAmount, cur, `on ${vs}`) : 'Pending, approved and paid') : null,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'pending',
      label: 'Pending',
      value: s ? money(s.pendingAmount, cur) : null,
      hint: s ? (s.counts.pending ? `${s.counts.pending} waiting for approval` : 'None waiting') : null,
      pending: !!s && s.pendingAmount > 0,
    },
    {
      id: 'approved',
      label: 'Approved',
      value: s ? money(s.approvedAmount, cur) : null,
      hint: s && prev ? compareHint(prev.approvedAmount, cur, `on ${vs}`) : null,
    },
    {
      id: 'paid',
      label: 'Paid',
      value: s ? money(s.paidAmount, cur) : null,
      hint: s && prev ? compareHint(prev.paidAmount, cur, `on ${vs}`) : null,
    },
    ...(s && s.rejectedAmount > 0
      ? [
          {
            id: 'rejected',
            label: 'Rejected',
            value: money(s.rejectedAmount, cur),
            hint: 'not counted',
            tone: 'muted' as const,
          },
        ]
      : []),
  ]);

  const counts = $derived(list.data?.counts);
  const tabs = $derived(
    (
      [
        [null, 'All', counts?.all],
        ['pending', 'Pending', counts?.pending],
        ['approved', 'Approved', counts?.approved],
        ['paid', 'Paid', counts?.paid],
        ['rejected', 'Rejected', counts?.rejected],
      ] as const
    ).map(([value, label, count]) => ({
      href: tabHref(page.url, 'status', value),
      label,
      count: count ?? null,
      current: (status ?? null) === value,
      attention: value === 'pending' && (count ?? 0) > 0,
    })),
  );
  const categoryOptions = $derived([
    { value: '', label: 'All categories' },
    ...(categories.data ?? []).map((c) => ({ value: c.id, label: c.isActive ? c.name : `${c.name} (hidden)` })),
  ]);

  const total = $derived(list.data?.total ?? 0);
  const firstRow = $derived(total === 0 ? 0 : (pageNo - 1) * PAGE_SIZE + 1);
  const lastRow = $derived(Math.min(total, pageNo * PAGE_SIZE));
  const exportHref = $derived(
    p
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { from: day, to: day, status, categoryId })}`
      : null,
  );
  const dayLabel = $derived(day === today ? `Today, ${shortDay(day)}` : day ? formatDayKey(day) : '');
</script>

<ExpensesShell
  page={p}
  {access}
  {client}
  current="day"
  {today}
  defaultDate={day}
  lead={own
    ? 'The expenses you added, and where each one stands.'
    : 'What was spent, by day, and what still needs approving.'}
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

  {#if !totals}
    <!-- No business totals for this role: the list below is their own. -->
  {:else if summary.isError && !summary.data}
    <ErrorState
      title="Couldn’t load the day’s totals"
      message={summary.error.message}
      onRetry={() => summary.refetch()}
      class="items-start text-left"
    />
  {:else}
    <FigureStrip label="Expenses, {dayLabel}" caption={dayLabel} loading={summary.isPending} {lead} {figures} />
  {/if}

  <section aria-labelledby="list-h" class="flex flex-col gap-3">
    <h2 id="list-h" class="sr-only">Expenses, {dayLabel}</h2>
    <div class="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div class="border-b lg:flex-1"><PageTabs label="Expense status" {tabs} /></div>
      <div class="flex items-center gap-2">
        <Select
          value={categoryId ?? ''}
          options={categoryOptions}
          onValueChange={(v) => setQuery(page.url, { category: v || null })}
          aria-label={categoryId
            ? `Category: ${categoryOptions.find((o) => o.value === categoryId)?.label ?? ''}`
            : 'All categories'}
          class="w-full sm:w-52"
        />
        {#if status || categoryId}
          <Button variant="ghost" size="sm" onclick={() => setQuery(page.url, { status: null, category: null })}
            >Clear filters</Button
          >
        {/if}
      </div>
    </div>

    {#if list.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">Loading expenses…</span>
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
        title="Couldn’t load expenses"
        message={list.error.message}
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if (list.data?.expenses.length ?? 0) === 0}
      <EmptyState
        icon="receipts"
        align="start"
        title={status || categoryId
          ? 'No expenses match these filters'
          : own
            ? `You added no expenses on ${dayLabel}`
            : `Nothing spent on ${dayLabel}`}
        description={status || categoryId
          ? 'Try another day or clear the filters.'
          : access?.create
            ? 'Add a bill, a market run or a repair as it happens.'
            : 'Expenses added for this day appear here.'}
      />
    {:else if list.data && p}
      <ExpenseList
        rows={list.data.expenses}
        label="Expenses, {dayLabel}"
        {today}
        {openId}
        dimmed={list.isFetching}
        onOpen={(id) => setQuery(page.url, { expense: id }, false)}
      />
      {#if total > PAGE_SIZE}
        <nav class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground" aria-label="Pages">
          <span class="tabular-nums" role="status">{firstRow}–{lastRow} of {total}</span>
          <span class="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pageNo <= 1}
              onclick={() => setQuery(page.url, { page: pageNo - 1 > 1 ? String(pageNo - 1) : null })}
              ><Icon name="chevron-left" size={16} />Previous</Button
            >
            <Button
              variant="outline"
              size="sm"
              disabled={lastRow >= total}
              onclick={() => setQuery(page.url, { page: String(pageNo + 1) })}
              >Next<Icon name="chevron-right" size={16} /></Button
            >
          </span>
        </nav>
      {/if}
    {/if}
  </section>
</ExpensesShell>
