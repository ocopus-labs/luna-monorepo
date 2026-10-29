<script lang="ts">
  import {
    addDays,
    dateKey,
    expenseKeys,
    expensesExportPath,
    fetchExpenseSummary,
    isValidPeriod,
    periodLabel,
    stepPeriod,
    uiDateLocale,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, PageEmpty, PageHeader, PeriodStepper, Section, moneyText } from '@ocopus/ui';
  import { BarChart } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { money } from '$lib/finance/format';
  import CategoryBreakdown from '$lib/finance/expenses/CategoryBreakdown.svelte';
  import ExpenseFigures from '$lib/finance/expenses/ExpenseFigures.svelte';
  import ExpensesActions from '$lib/finance/expenses/ExpensesActions.svelte';
  import ExpensesGate from '$lib/finance/expenses/ExpensesGate.svelte';
  import ExpensesTabs from '$lib/finance/expenses/ExpensesTabs.svelte';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses over a range (finance-brief §5.3, FIN-FR-40): presets 7 / 30 /
   * 90 days and a year, or a custom range up to 366 days; the range's spend
   * by category and a monthly trend (pending hatched on top of approved and
   * paid), every figure from the server summary. No client PDF. UI-4c
   * Report: the shared `KpiGrid`, the months as stacked bars, the
   * categories as a donut; a range with no spend is one empty state.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();

  const PRESETS = $derived([
    { id: '7d', label: m.finance_preset_7d(), days: 7 },
    { id: '30d', label: m.finance_preset_30d(), days: 30 },
    { id: '90d', label: m.finance_preset_90d(), days: 90 },
    { id: '1y', label: m.finance_preset_1y(), days: 365 },
  ] as const);

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const params = $derived(page.url.searchParams);
  const range = $derived.by(() => {
    const f = params.get('from');
    const t = params.get('to');
    if (today && f && t && isValidPeriod(f, t, today)) return { from: f, to: t };
    return { from: today ? addDays(today, -89) : '', to: today };
  });
  const activePreset = $derived(
    PRESETS.find((x) => range.to === today && range.from === addDays(today, -(x.days - 1)))?.id ??
      null,
  );
  const label = $derived(
    activePreset
      ? (PRESETS.find((x) => x.id === activePreset)?.label ?? '')
      : today
        ? periodLabel(range, today)
        : '',
  );
  const ready = $derived(!!p && !!access?.read && !!access?.summary && !!range.from);

  const summary = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', range.from, range.to),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, range.from, range.to),
    enabled: ready,
  }));
  const s = $derived(summary.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');

  let categoriesOpen = $state(false);
  let formOpen = $state(false);
  let noCategories = $state(false);
  const nothing = $derived(!!s && s.totalAmount === 0 && s.rejectedAmount === 0);

  const monthName = (ym: string, long = false) =>
    new Intl.DateTimeFormat(uiDateLocale(), {
      timeZone: 'UTC',
      month: long ? 'long' : 'short',
      ...(long ? { year: 'numeric' } : {}),
    }).format(new Date(`${ym}-01T00:00:00Z`));
  const compact = (n: number) => moneyText(n, cur)?.short ?? '';

  const trend = $derived(
    (s?.monthlyTrend ?? []).map((t) => ({
      id: t.month,
      label: monthName(t.month),
      longLabel: monthName(t.month, true),
      values: { paid: t.paidAmount, approved: t.approvedAmount, pending: t.pendingAmount },
      display: {
        paid: money(t.paidAmount, cur),
        approved: money(t.approvedAmount, cur),
        pending: money(t.pendingAmount, cur),
      },
    })),
  );

  const exportHref = $derived(
    p && range.from
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { ...range, status: 'approved,paid' })}`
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
    <PageHeader title={m.finance_expenses_title()} description={m.finance_range_lead()}>
      {#snippet actions()}
        <ExpensesActions
          page={p}
          {access}
          {client}
          {today}
          defaultDate={today}
          {exportHref}
          bind:categoriesOpen
          bind:formOpen
          bind:noCategories
        />
      {/snippet}
      {#snippet tabs()}<ExpensesTabs page={p} {access} {client} current="range" />{/snippet}
    </PageHeader>

    {#if today}
      <PeriodStepper
        {label}
        from={range.from}
        to={range.to}
        max={today}
        presets={PRESETS}
        {activePreset}
        nextDisabled={!stepPeriod({ ...range, preset: 'custom' }, 1, today)}
        onPrev={() => {
          const r = stepPeriod({ ...range, preset: 'custom' }, -1, today);
          if (r) setQuery(page.url, { from: r.from, to: r.to });
        }}
        onNext={() => {
          const r = stepPeriod({ ...range, preset: 'custom' }, 1, today);
          if (r) setQuery(page.url, { from: r.from, to: r.to });
        }}
        onPreset={(id) => {
          const x = PRESETS.find((y) => y.id === id);
          if (x)
            setQuery(
              page.url,
              id === '90d'
                ? { from: null, to: null }
                : { from: addDays(today, -(x.days - 1)), to: today },
            );
        }}
        onCustom={(from, to) => setQuery(page.url, { from, to })}
        class="-mt-4 self-start"
      />
    {/if}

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
        kind="filtered"
        icon="receipts"
        title={m.finance_ui_exp_none_in({ period: label })}
        description={m.finance_ui_exp_none_in_range_desc()}
        action={access.create && !access.graceReadOnly && !noCategories
          ? { label: m.finance_form_add_title(), icon: 'plus', onclick: () => (formOpen = true) }
          : null}
      />
    {:else}
      <ExpenseFigures
        label={m.finance_expenses_on({ period: label })}
        leadLabel={m.finance_fig_spent()}
        summary={s}
        previous={null}
        vs=""
        currency={cur}
        loading={summary.isPending}
        error={summary.isError && !summary.data
          ? {
              message: m.finance_range_error(),
              onRetry: () => summary.refetch(),
              retrying: summary.isFetching,
            }
          : null}
        approvalsHref={access.queue ? `${p.tenant}/expenses/approvals` : null}
      />

      <Section
        title={m.finance_by_month()}
        loading={summary.isPending}
        description={m.finance_ui_exp_by_month_lead()}
      >
        {#if s && trend.length > 0}
          <BarChart
            label={m.finance_spend_by_month({ period: label })}
            data={trend}
            stacked
            series={[
              { key: 'paid', label: m.finance_expense_status_paid(), tone: 1 },
              { key: 'approved', label: m.finance_expense_status_approved(), tone: 3 },
              {
                key: 'pending',
                label: m.finance_expense_status_pending(),
                tone: 'warning',
                pending: true,
              },
            ]}
            formatTick={compact}
          />
        {/if}
      </Section>

      <CategoryBreakdown
        label={m.finance_spend_by_category({ period: label })}
        summary={summary.data}
        pending={summary.isPending}
        error={summary.error}
        onRetry={() => summary.refetch()}
      />
    {/if}
  </div>
{/if}
