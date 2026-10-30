<script lang="ts">
  import {
    dateKey,
    expenseKeys,
    expensesExportPath,
    fetchExpenseSummary,
    monthEnd,
    uiDateLocale,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, IconButton, PageEmpty, PageHeader } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import CategoryBreakdown from '$lib/finance/expenses/CategoryBreakdown.svelte';
  import ExpenseFigures from '$lib/finance/expenses/ExpenseFigures.svelte';
  import ExpensesActions from '$lib/finance/expenses/ExpensesActions.svelte';
  import ExpensesGate from '$lib/finance/expenses/ExpensesGate.svelte';
  import ExpensesTabs from '$lib/finance/expenses/ExpensesTabs.svelte';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses, one calendar month (finance-brief §5.3, FIN-FR-37/-39): the
   * month's spend against the month before, rejected spend apart (BE-FIN-08),
   * spend by category, and the month's CSV (approved + paid by default).
   * `?month=YYYY-MM`; the current month runs to today. UI-4c Report: the
   * shared `KpiGrid` (spend against last month, its status split as one
   * bar), the categories as a donut; a month with no spend is one empty
   * state that names the cause (no categories yet, or nothing added).
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const thisMonth = $derived(today.slice(0, 7));
  const month = $derived.by(() => {
    const q = page.url.searchParams.get('month');
    return q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) && q <= thisMonth ? q : thisMonth;
  });
  const shift = (ym: string, n: number) => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local arithmetic, not state
    const d = new Date(`${ym}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 7);
  };
  const from = $derived(month ? `${month}-01` : '');
  const to = $derived(month ? (month === thisMonth ? today : monthEnd(from)) : '');
  const prevMonth = $derived(month ? shift(month, -1) : '');
  const prevFrom = $derived(prevMonth ? `${prevMonth}-01` : '');
  const prevTo = $derived(prevFrom ? monthEnd(prevFrom) : '');
  const ready = $derived(!!p && !!access?.read && !!access?.summary && !!month);

  const name = (ym: string, withYear = true) =>
    ym
      ? new Intl.DateTimeFormat(uiDateLocale(), {
          timeZone: 'UTC',
          month: 'long',
          ...(withYear ? { year: 'numeric' } : {}),
        }).format(new Date(`${ym}-01T00:00:00Z`))
      : '';

  const summary = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', from, to),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, from, to),
    enabled: ready,
  }));
  const previous = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', prevFrom, prevTo),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, prevFrom, prevTo),
    enabled: ready,
  }));

  const s = $derived(summary.data ?? null);
  const prev = $derived(previous.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');
  let categoriesOpen = $state(false);
  let formOpen = $state(false);
  let noCategories = $state(false);
  const nothing = $derived(!!s && s.totalAmount === 0 && s.rejectedAmount === 0);

  const exportHref = $derived(
    p && from
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { from, to, status: 'approved,paid' })}`
      : null,
  );
</script>

<svelte:head
  ><title>{m.finance_expenses_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read || !access.summary}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_expenses_title()} />
    <ExpensesGate page={p} {access} totals />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.finance_expenses_title()} description={m.finance_month_lead()}>
      {#snippet actions()}
        <div class="flex items-center gap-1" role="group" aria-label={m.finance_month()}>
          <IconButton
            icon="chevron-left"
            label={m.finance_prev_month()}
            variant="ghost"
            onclick={() => setQuery(page.url, { month: shift(month, -1) })}
          />
          <span
            class="min-w-36 text-center text-[0.9375rem] font-medium text-foreground tabular-nums"
            aria-live="polite">{name(month)}</span
          >
          <IconButton
            icon="chevron-right"
            label={m.finance_next_month()}
            variant="ghost"
            disabled={month >= thisMonth}
            onclick={() => {
              const n = shift(month, 1);
              setQuery(page.url, { month: n === thisMonth ? null : n });
            }}
          />
        </div>
        <ExpensesActions
          page={p}
          {access}
          {client}
          {today}
          defaultDate={to || today}
          {exportHref}
          bind:categoriesOpen
          bind:formOpen
          bind:noCategories
        />
      {/snippet}
      {#snippet tabs()}<ExpensesTabs page={p} {access} {client} current="month" />{/snippet}
    </PageHeader>

    {#if access.graceReadOnly}
      <Alert tone="warning">{m.finance_expenses_grace()}</Alert>
    {/if}

    {#if nothing && noCategories && access.categories}
      <PageEmpty
        kind="first-run"
        icon="tag"
        title={m.finance_ui_exp_no_categories_title()}
        description={m.finance_ui_exp_no_categories_body()}
        action={{
          label: m.finance_ui_exp_add_category(),
          icon: 'plus',
          onclick: () => (categoriesOpen = true),
        }}
      />
    {:else if nothing}
      <PageEmpty
        kind={month === thisMonth ? 'first-run' : 'filtered'}
        icon="receipts"
        title={m.finance_ui_exp_none_in({ period: name(month) })}
        description={m.finance_expenses_none_desc_add()}
        action={month === thisMonth && access.create && !access.graceReadOnly && !noCategories
          ? { label: m.finance_form_add_title(), icon: 'plus', onclick: () => (formOpen = true) }
          : null}
        onClear={month === thisMonth ? undefined : () => setQuery(page.url, { month: null })}
      />
    {:else}
      <ExpenseFigures
        label={m.finance_expenses_on({ period: name(month) })}
        leadLabel={m.finance_fig_spent_in({ month: name(month, false) })}
        summary={s}
        previous={prev}
        vs={m.finance_ui_exp_vs({ period: name(prevMonth, false) })}
        currency={cur}
        loading={summary.isPending}
        error={summary.isError && !summary.data
          ? {
              message: m.finance_month_error(),
              onRetry: () => summary.refetch(),
              retrying: summary.isFetching,
            }
          : null}
        approvalsHref={access.queue ? `${p.tenant}/expenses/approvals` : null}
      />

      <CategoryBreakdown
        label={m.finance_spend_by_category({ period: name(month) })}
        summary={summary.data}
        pending={summary.isPending}
        error={summary.error}
        onRetry={() => summary.refetch()}
      />
    {/if}
  </div>
{/if}
