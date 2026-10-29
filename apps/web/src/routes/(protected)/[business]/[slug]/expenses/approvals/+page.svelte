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
  import {
    Alert,
    Button,
    DataTable,
    PageEmpty,
    PageHeader,
    StatusBadge,
    createDataTable,
    moneyColumn,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import ExpensesActions from '$lib/finance/expenses/ExpensesActions.svelte';
  import ExpensesGate from '$lib/finance/expenses/ExpensesGate.svelte';
  import ExpensesTabs from '$lib/finance/expenses/ExpensesTabs.svelte';
  import RejectDialog from '$lib/finance/expenses/RejectDialog.svelte';
  import { expenseHref } from '$lib/finance/expenses/columns';
  import { keyShort } from '$lib/finance/expenses/format';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The approval queue (finance-brief §5.3, FIN-FR-31), MANAGER+: every
   * pending expense, oldest first, with Approve and Reject inline. Your own
   * rows say "Yours" instead: someone else approves them (BE-FIN-11).
   * Rejecting asks for a reason. UI-4c List: the shared `DataTable`, oldest
   * first, Approve / Reject as 40 px buttons in the last column.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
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

  const columns: ColumnDef<ExpenseRow>[] = [
    textColumn<ExpenseRow>({
      id: 'title',
      header: m.finance_col_expense(),
      value: (r) => r.title,
      sub: (r) =>
        [
          keyShort(r.expenseDate, today),
          r.category.name,
          r.recurringSourceId
            ? m.finance_expense_repeating()
            : m.finance_by_name({ name: r.createdBy.name ?? m.finance_team_member() }),
        ].join(' · '),
      primary: true,
      def: { enableSorting: false, size: 320 },
    }),
    moneyColumn<ExpenseRow>({
      id: 'amount',
      header: m.finance_col_amount(),
      amount: (r) => r.amount,
      currency: (r) => r.currency,
      def: { enableSorting: false },
    }),
    {
      id: 'decide',
      header: () => '',
      enableSorting: false,
      meta: { label: m.finance_ui_exp_decide(), align: 'end' },
      cell: ({ row }) => renderSnippet(decideCell, row.original),
    },
  ];
  const model = createDataTable<ExpenseRow>({
    get data() {
      return queue.data?.expenses ?? [];
    },
    columns,
    getRowId: (r) => r.id,
  });
</script>

{#snippet decideCell(row: ExpenseRow)}
  {@const mine = row.createdBy.id === p?.userId}
  <span class="flex items-center justify-end gap-2">
    {#if mine}
      <StatusBadge tone="neutral" label={m.finance_yours()} />
    {:else if p && !canDecideExpense(p.role, row.pendingApprover)}
      <span class="text-xs text-muted-foreground">{m.finance_waiting_owner()}</span>
    {:else if writable}
      <Button
        variant="outline"
        class="h-10"
        disabled={!!busy}
        onclick={() => {
          rejecting = row;
          rejectOpen = true;
        }}>{m.finance_reject()}</Button
      >
      <Button
        class="h-10"
        loading={busy === row.id}
        disabled={!!busy && busy !== row.id}
        onclick={() => approve(row)}>{m.finance_expense_approve()}</Button
      >
    {/if}
  </span>
{/snippet}

<svelte:head
  ><title
    >{m.finance_tab_approvals()} · {m.finance_expenses_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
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
    <PageHeader title={m.finance_expenses_title()} description={m.finance_approvals_lead()}>
      {#snippet actions()}
        <ExpensesActions page={p} {access} {client} {today} defaultDate={today} />
      {/snippet}
      {#snippet tabs()}<ExpensesTabs page={p} {access} {client} current="approvals" />{/snippet}
    </PageHeader>

    {#if !access.queue}
      <PageEmpty
        kind="restricted"
        title={m.finance_approvals_forbidden()}
        description={m.finance_approvals_forbidden_body()}
      />
    {:else}
      {#if access.graceReadOnly}
        <Alert tone="warning">{m.finance_expenses_grace()}</Alert>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <DataTable
        {model}
        label={m.finance_pending_expenses()}
        status={queue.isPending ? 'loading' : queue.isError && !queue.data ? 'error' : 'data'}
        errorMessage={m.finance_queue_error()}
        onRetry={() => queue.refetch()}
        retrying={queue.isFetching}
        rowHref={(r) => expenseHref(page.url, r.id)}
        rowLabel={(r) => r.title}
        stickyFirstColumn
        skeletonRows={4}
        exportFilename={null}
      >
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            icon="approval"
            title={m.finance_queue_empty()}
            description={m.finance_queue_empty_desc()}
          />
        {/snippet}
      </DataTable>
      {#if queue.data && queue.data.total > queue.data.expenses.length}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.finance_queue_more({ shown: queue.data.expenses.length, total: queue.data.total })}
        </p>
      {/if}
    {/if}
  </div>

  <RejectDialog
    bind:open={rejectOpen}
    businessId={p.businessId}
    {client}
    expense={rejecting}
    onDone={() => refresh()}
  />
{/if}
