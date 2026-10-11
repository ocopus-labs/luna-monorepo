<script lang="ts">
  import {
    dateKey,
    expenseKeys,
    expensesExportPath,
    fetchExpenseSummary,
    monthEnd,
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
    const m = page.url.searchParams.get('month');
    return m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m <= thisMonth ? m : thisMonth;
  });
  const shift = (m: string, n: number) => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local arithmetic, not state
    const d = new Date(`${m}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 7);
  };
  const from = $derived(month ? `${month}-01` : '');
  const to = $derived(month ? (month === thisMonth ? today : monthEnd(from)) : '');
  const prevMonth = $derived(month ? shift(month, -1) : '');
  const prevFrom = $derived(prevMonth ? `${prevMonth}-01` : '');
  const prevTo = $derived(prevFrom ? monthEnd(prevFrom) : '');
  const ready = $derived(!!p && !!access?.read && !!access?.summary && !!month);

  const name = (m: string, withYear = true) =>
    m
      ? new Intl.DateTimeFormat('en-IN', {
          timeZone: 'UTC',
          month: 'long',
          ...(withYear ? { year: 'numeric' } : {}),
        }).format(new Date(`${m}-01T00:00:00Z`))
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
    label: `Spent in ${name(month, false)}`,
    title: 'Pending + approved + paid. Rejected spend never counts.',
    value: s ? money(s.totalAmount, cur) : null,
    hint: s
      ? prev
        ? compareHint(prev.totalAmount, cur, `in ${name(prevMonth, false)}`)
        : 'Pending, approved and paid'
      : null,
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
      hint: s ? (s.counts.approved ? `${s.counts.approved} not paid yet` : 'None unpaid') : null,
    },
    {
      id: 'paid',
      label: 'Paid',
      value: s ? money(s.paidAmount, cur) : null,
      hint: s ? `${s.counts.paid} paid` : null,
    },
    {
      id: 'rejected',
      label: 'Rejected',
      value: s ? money(s.rejectedAmount, cur) : null,
      hint: s ? (s.counts.rejected ? `${s.counts.rejected} not counted` : 'None') : null,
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
  lead="A month of spend by category. The export holds approved and paid expenses."
  {exportHref}
>
  {#snippet controls()}
    <div class="flex items-center gap-1" role="group" aria-label="Month">
      <IconButton
        icon="chevron-left"
        label="Previous month"
        variant="ghost"
        onclick={() => setQuery(page.url, { month: shift(month, -1) })}
      />
      <span class="min-w-36 text-center text-[0.9375rem] font-medium text-foreground tabular-nums" aria-live="polite"
        >{name(month)}</span
      >
      <IconButton
        icon="chevron-right"
        label="Next month"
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
    <ErrorState title="Couldn’t load the month" message={summary.error.message} onRetry={() => summary.refetch()} class="items-start text-left" />
  {:else}
    <FigureStrip
      label="Expenses, {name(month)}"
      caption={month === thisMonth ? `1 – ${Number(today.slice(8))} ${name(month, false)}` : name(month)}
      loading={summary.isPending}
      {lead}
      {figures}
    />
  {/if}

  <CategoryBreakdown
    label="Spend by category, {name(month)}"
    summary={summary.data}
    pending={summary.isPending}
    error={summary.error}
    onRetry={() => summary.refetch()}
  />
</ExpensesShell>
