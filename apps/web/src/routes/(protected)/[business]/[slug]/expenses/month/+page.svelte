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
  import { ErrorState, FigureStrip, IconButton, type Figure } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { money } from '$lib/finance/format';
  import ExpensesShell from '$lib/finance/expenses/ExpensesShell.svelte';
  import CategoryBreakdown from '$lib/finance/expenses/CategoryBreakdown.svelte';
  import { compareHint } from '$lib/finance/expenses/format';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses, one calendar month (finance-brief §5.3, FIN-FR-37/-39): the
   * month's spend against the month before, rejected spend apart (BE-FIN-08),
   * spend by category, and the month's CSV (approved + paid by default).
   * `?month=YYYY-MM`; the current month runs to today.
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
  const lead = $derived<Figure>({
    id: 'spent',
    label: m.finance_fig_spent_in({ month: name(month, false) }),
    title: m.finance_fig_spent_title(),
    value: s ? money(s.totalAmount, cur) : null,
    hint: s
      ? prev
        ? compareHint(prev.totalAmount, cur, { in: name(prevMonth, false) })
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
      hint: s
        ? s.counts.approved
          ? m.finance_fig_not_paid_yet({ count: s.counts.approved })
          : m.finance_fig_none_unpaid()
        : null,
    },
    {
      id: 'paid',
      label: m.finance_expense_status_paid(),
      value: s ? money(s.paidAmount, cur) : null,
      hint: s ? m.finance_fig_n_paid({ count: s.counts.paid }) : null,
    },
    {
      id: 'rejected',
      label: m.finance_expense_status_rejected(),
      value: s ? money(s.rejectedAmount, cur) : null,
      hint: s
        ? s.counts.rejected
          ? m.finance_fig_n_not_counted({ count: s.counts.rejected })
          : m.finance_fig_none()
        : null,
      tone: 'muted',
    },
  ]);
  const exportHref = $derived(
    p && from
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { from, to, status: 'approved,paid' })}`
      : null,
  );
</script>

<ExpensesShell
  page={p}
  {access}
  {client}
  current="month"
  {today}
  defaultDate={to || today}
  lead={m.finance_month_lead()}
  {exportHref}
>
  {#snippet controls()}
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
  {/snippet}

  {#if summary.isError && !summary.data}
    <ErrorState
      title={m.finance_month_error()}
      message={summary.error.message}
      onRetry={() => summary.refetch()}
      class="items-start text-left"
    />
  {:else}
    <FigureStrip
      label={m.finance_expenses_on({ period: name(month) })}
      caption={month === thisMonth
        ? `1 – ${Number(today.slice(8))} ${name(month, false)}`
        : name(month)}
      loading={summary.isPending}
      {lead}
      {figures}
    />
  {/if}

  <CategoryBreakdown
    label={m.finance_spend_by_category({ period: name(month) })}
    summary={summary.data}
    pending={summary.isPending}
    error={summary.error}
    onRetry={() => summary.refetch()}
  />
</ExpensesShell>
