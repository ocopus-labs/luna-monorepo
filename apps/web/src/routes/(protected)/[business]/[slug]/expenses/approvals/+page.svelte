<script lang="ts">
  import {
    approveExpense,
    dateKey,
    expenseKeys,
    fetchPendingExpenses,
    toPresentedError,
    type ExpenseRow,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { canDecideExpense } from '@ocopus/domain/browser';
  import { Alert, Badge, Button, EmptyState, ErrorState, Skeleton, cn } from '@ocopus/ui';
  import { chartToneClass } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { money } from '$lib/finance/format';
  import ExpensesShell from '$lib/finance/expenses/ExpensesShell.svelte';
  import RejectDialog from '$lib/finance/expenses/RejectDialog.svelte';
  import { categoryTone, keyShort } from '$lib/finance/expenses/format';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The approval queue (finance-brief §5.3, FIN-FR-31), MANAGER+: every
   * pending expense, oldest first, with Approve and Reject inline. Your own
   * rows say "Yours" instead: someone else approves them (BE-FIN-11).
   * Rejecting asks for a reason.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const openId = $derived(page.url.searchParams.get('expense'));
  const ready = $derived(!!p && !!access?.read && !!access?.queue);
  const writable = $derived(!!access && !access.graceReadOnly && access.approve);

  const queue = createQuery(() => ({
    queryKey: expenseKeys.pending(p?.businessId ?? '', 0),
    queryFn: () => fetchPendingExpenses(client, p!.businessId, 0, 50),
    enabled: ready,
    refetchOnWindowFocus: true,
  }));

  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let rejecting = $state<ExpenseRow | null>(null);
  let rejectOpen = $state(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: expenseKeys.all(p!.businessId) });

  async function approve(row: ExpenseRow) {
    if (busy) return;
    busy = row.id;
    error = null;
    try {
      await approveExpense(client, p!.businessId, row.id, row.updatedAt);
    } catch (e) {
      error = `${row.title}: ${toPresentedError(e).message}`;
    } finally {
      busy = null;
      await refresh();
    }
  }
</script>

<ExpensesShell
  page={p}
  {access}
  {client}
  current="approvals"
  {today}
  defaultDate={today}
  lead={m.finance_approvals_lead()}
>
  {#if access && !access.queue}
    <StateNotice
      icon="forbidden"
      level={2}
      title={m.finance_approvals_forbidden()}
      body={m.finance_approvals_forbidden_body()}
    />
  {:else if queue.isPending}
    <div class="divide-y border-y" aria-busy="true">
      <span class="sr-only">{m.finance_queue_loading()}</span>
      {#each [0, 1, 2, 3] as i (i)}
        <div class="flex items-center gap-4 py-4">
          <Skeleton class="h-4 w-16" /><Skeleton class="h-4 w-44" /><Skeleton
            class="ml-auto h-9 w-40 rounded-lg"
          />
        </div>
      {/each}
    </div>
  {:else if queue.isError && !queue.data}
    <ErrorState
      title={m.finance_queue_error()}
      message={queue.error.message}
      onRetry={() => queue.refetch()}
      class="items-start text-left"
    />
  {:else if (queue.data?.expenses.length ?? 0) === 0}
    <EmptyState
      icon="approval"
      align="start"
      title={m.finance_queue_empty()}
      description={m.finance_queue_empty_desc()}
    />
  {:else if queue.data && p}
    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    <ul class="divide-y border-y" aria-label={m.finance_pending_expenses()}>
      {#each queue.data.expenses as row (row.id)}
        {@const mine = row.createdBy.id === p.userId}
        <li
          class={cn(
            'flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:gap-4',
            openId === row.id && 'bg-muted/60',
          )}
        >
          <span
            class="w-16 shrink-0 text-[0.8125rem] text-muted-foreground tabular-nums max-sm:hidden"
            >{keyShort(row.expenseDate, today)}</span
          >
          <Button
            variant="ghost"
            class="h-auto min-h-11 min-w-0 flex-1 justify-between gap-4 px-1 py-1 text-left font-normal"
            onclick={() => setQuery(page.url, { expense: row.id }, false)}
          >
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="truncate text-[0.9375rem] font-medium text-foreground">{row.title}</span>
              <span class="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                <span
                  class={cn(
                    'inline-block size-2 shrink-0 rounded-[2px] bg-current',
                    chartToneClass(categoryTone(row.category.color, row.category.id)),
                  )}
                  aria-hidden="true"
                ></span>
                <span class="sm:hidden">{keyShort(row.expenseDate, today)} ·</span>
                {row.category.name} · {row.recurringSourceId
                  ? m.finance_expense_repeating()
                  : m.finance_by_name({ name: row.createdBy.name ?? m.finance_team_member() })}
              </span>
            </span>
            <span class="shrink-0 text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{money(row.amount, row.currency)}</span
            >
          </Button>
          <div class="flex shrink-0 items-center justify-end gap-2 sm:w-52">
            {#if mine}
              <Badge tone="neutral" title={m.finance_expense_someone_else()}
                >{m.finance_yours()}</Badge
              >
            {:else if !canDecideExpense(p.role, row.pendingApprover)}
              <span class="text-xs text-muted-foreground">{m.finance_waiting_owner()}</span>
            {:else if writable}
              <Button
                variant="outline"
                size="sm"
                disabled={!!busy}
                onclick={() => {
                  rejecting = row;
                  rejectOpen = true;
                }}>{m.finance_reject()}</Button
              >
              <Button
                size="sm"
                loading={busy === row.id}
                disabled={!!busy && busy !== row.id}
                onclick={() => approve(row)}>{m.finance_expense_approve()}</Button
              >
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if queue.data.total > queue.data.expenses.length}
      <p class="text-[0.8125rem] text-muted-foreground">
        {m.finance_queue_more({ shown: queue.data.expenses.length, total: queue.data.total })}
      </p>
    {/if}
  {/if}

  {#if p}
    <RejectDialog
      bind:open={rejectOpen}
      businessId={p.businessId}
      {client}
      expense={rejecting}
      onDone={() => refresh()}
    />
  {/if}
</ExpensesShell>
