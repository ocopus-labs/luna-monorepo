<script lang="ts">
  import {
    ApiError,
    approveExpense,
    deleteExpense,
    expenseKeys,
    fetchExpense,
    formatDateKey,
    markExpensePaid,
    toPresentedError,
    updateExpenseRecurrence,
    type ExpenseRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { canDecideExpense } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    ErrorState,
    Icon,
    Sheet,
    Skeleton,
    StatusTimeline,
    cn,
  } from '@ocopus/ui';
  import { chartToneClass } from '@ocopus/ui/charts';
  import type { ExpensesAccess, FinancePage } from '../access';
  import { money } from '../format';
  import {
    categoryTone,
    expenseMethodLabel,
    expenseStatus,
    expenseTimeline,
    repeatLabel,
  } from './format';
  import RejectDialog from './RejectDialog.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One expense (finance-brief §5.3): amount and status, the status timeline
   * (Mercury), label/value rows, and the actions its status and the caller's
   * role allow — Edit (pending, MGR+), Approve / Reject (pending, MGR+, never
   * your own), Mark paid (approved, owners), Stop repeating (templates),
   * Delete (pending or rejected, owners). Every action re-reads the lists.
   */
  interface Props {
    page: FinancePage;
    client: PolicyClient;
    access: ExpensesAccess;
    expenseId: string | null;
    today: string;
    onClose: () => void;
    onEdit: (expense: ExpenseRow) => void;
  }
  let { page: p, client, access, expenseId, today, onClose, onEdit }: Props = $props();

  const queryClient = useQueryClient();
  const open = $derived(!!expenseId);
  const one = createQuery(() => ({
    queryKey: expenseKeys.one(p.businessId, expenseId ?? ''),
    queryFn: () => fetchExpense(client, p.businessId, expenseId!),
    enabled: !!expenseId,
  }));
  const e = $derived(one.data ?? null);
  const status = $derived(e ? expenseStatus(e.status) : null);
  const mine = $derived(!!e && e.createdBy.id === p.userId);
  const writable = $derived(!access.graceReadOnly);

  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let rejectOpen = $state(false);
  let stopOpen = $state(false);
  let deleteOpen = $state(false);

  $effect(() => {
    if (expenseId) error = null;
  });

  async function refresh(row?: ExpenseRow) {
    if (row) queryClient.setQueryData(expenseKeys.one(p.businessId, row.id), row);
    await queryClient.invalidateQueries({ queryKey: expenseKeys.all(p.businessId) });
  }

  async function act(name: string, run: () => Promise<ExpenseRow | void>) {
    if (busy) return;
    busy = name;
    error = null;
    try {
      const row = await run();
      await refresh(row ?? undefined);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EXPENSE_STATUS_CHANGED') {
        await refresh();
      }
      error = toPresentedError(err).message;
      return false;
    } finally {
      busy = null;
    }
  }

  const approve = () =>
    act('approve', () => approveExpense(client, p.businessId, e!.id, e!.updatedAt));
  const markPaid = () =>
    act('paid', () => markExpensePaid(client, p.businessId, e!.id, e!.updatedAt));
  async function stopRepeating() {
    if (
      await act('stop', () =>
        updateExpenseRecurrence(client, p.businessId, e!.id, { isRecurring: false }),
      )
    )
      stopOpen = false;
  }
  async function remove() {
    const id = e!.id;
    if (await act('delete', () => deleteExpense(client, p.businessId, id))) {
      deleteOpen = false;
      queryClient.removeQueries({ queryKey: expenseKeys.one(p.businessId, id) });
      onClose();
    }
  }

  const canEdit = $derived(
    !!e && (e.status === 'pending' || e.status === 'approved') && access.edit && writable,
  );
  /** D8: a manager's expense is decided by an owner; nobody decides on their own. */
  const mayDecide = $derived(!!e && canDecideExpense(p.role, e.pendingApprover));
  const canDecide = $derived(
    !!e && e.status === 'pending' && access.approve && writable && mayDecide,
  );
  const canPay = $derived(!!e && e.status === 'approved' && access.markPaid && writable);
  const canStop = $derived(
    !!e && e.isRecurring && e.status !== 'rejected' && access.stopRepeat && writable,
  );
  const canDelete = $derived(
    !!e && (e.status === 'pending' || e.status === 'rejected') && access.remove && writable,
  );
</script>

<Sheet.Root
  {open}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    {#if one.isPending}
      <div class="flex flex-col gap-4 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">{m.finance_expense_loading()}</Sheet.Title>
        <Skeleton class="h-9 w-40" /><Skeleton class="h-5 w-28" />
        {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton class="h-5 w-full" />{/each}
      </div>
    {:else if one.isError || !e}
      <div class="p-6">
        <Sheet.Title class="sr-only">{m.finance_col_expense()}</Sheet.Title>
        <ErrorState
          title={m.finance_expense_error()}
          message={one.error?.message ?? ''}
          onRetry={() => one.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else}
      <header class="flex flex-col gap-2 border-b px-6 pt-6 pb-5">
        <Sheet.Description class="truncate text-[0.875rem] text-muted-foreground"
          >{e.title}</Sheet.Description
        >
        <Sheet.Title class="text-[2rem] leading-10 font-semibold tracking-[-0.03em] tabular-nums">
          {money(e.amount, e.currency)}
        </Sheet.Title>
        <div class="flex flex-wrap items-center gap-2">
          {#if status}<Badge tone={status.tone}>{status.label}</Badge>{/if}
          {#if repeatLabel(e, today)}<Badge tone="outline"
              ><Icon name="repeat" size={16} />{repeatLabel(e, today)}</Badge
            >{/if}
          {#if e.recurringSourceId}<Badge tone="neutral">{m.finance_expense_auto_generated()}</Badge
            >{/if}
        </div>
      </header>

      <div class="flex-1 overflow-y-auto">
        <section class="px-6 pt-5 pb-5" aria-label={m.finance_expense_history()}>
          <StatusTimeline steps={expenseTimeline(e, p.timezone)} />
          {#if e.status === 'pending' && mine}
            <p class="mt-4 text-[0.8125rem] text-muted-foreground">
              {e.pendingApprover === 'owner'
                ? m.finance_expense_owner_approves_manager()
                : m.finance_expense_someone_else()}
            </p>
          {:else if e.status === 'pending' && access.approve && !mayDecide}
            <p class="mt-4 text-[0.8125rem] text-muted-foreground">
              {m.finance_expense_manager_added()}
            </p>
          {/if}
        </section>

        <dl class="divide-y border-t px-6 text-[0.9375rem]">
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_col_date()}</dt>
            <dd class="text-foreground tabular-nums">{formatDateKey(e.expenseDate)}</dd>
          </div>
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_col_category()}</dt>
            <dd class="flex items-center gap-2 text-foreground">
              <span
                class={cn(
                  'inline-block size-2.5 rounded-[3px] bg-current',
                  chartToneClass(categoryTone(e.category.color, e.category.id)),
                )}
                aria-hidden="true"
              ></span>
              {e.category.name}
            </dd>
          </div>
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_form_paid_by()}</dt>
            <dd class="text-foreground">{expenseMethodLabel(e.paymentMethod)}</dd>
          </div>
          {#if e.vendorName}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{m.finance_form_vendor()}</dt>
              <dd class="truncate text-foreground">{e.vendorName}</dd>
            </div>
          {/if}
          {#if e.receiptNumber}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{m.finance_form_receipt_no()}</dt>
              <dd class="text-foreground tabular-nums">{e.receiptNumber}</dd>
            </div>
          {/if}
          {#if e.receiptUrl && /^https?:\/\//i.test(e.receiptUrl)}
            <div class="flex items-center justify-between gap-4 py-1">
              <dt class="text-muted-foreground">{m.finance_payment_receipt()}</dt>
              <dd>
                <Button
                  variant="link"
                  href={e.receiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="h-auto min-h-11 px-0"
                  >{m.finance_expense_open_receipt()}<Icon
                    name="arrow-up-right"
                    size={16}
                  /></Button
                >
              </dd>
            </div>
          {/if}
          {#if e.taxAmount !== null}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{m.finance_expense_tax()}</dt>
              <dd class="text-foreground tabular-nums">{money(e.taxAmount, e.currency)}</dd>
            </div>
          {/if}
          {#if e.description}
            <div class="flex flex-col gap-1 py-3">
              <dt class="text-muted-foreground">{m.finance_form_description()}</dt>
              <dd class="text-foreground">{e.description}</dd>
            </div>
          {/if}
          {#if e.notes}
            <div class="flex flex-col gap-1 py-3">
              <dt class="text-muted-foreground">{m.finance_form_notes()}</dt>
              <dd class="text-foreground">{e.notes}</dd>
            </div>
          {/if}
        </dl>
        {#if error}<div class="px-6 py-4"><Alert tone="destructive">{error}</Alert></div>{/if}
      </div>

      {#if canEdit || (canDecide && !mine) || canPay || canStop || canDelete}
        <footer class="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-4">
          {#if canDelete}
            <Button variant="destructive-ghost" class="mr-auto" onclick={() => (deleteOpen = true)}
              ><Icon name="trash" size={16} />{m.common_delete()}</Button
            >
          {/if}
          {#if canStop}
            <Button variant="outline" onclick={() => (stopOpen = true)}
              ><Icon name="stop-repeat" size={16} />{m.finance_expense_stop()}</Button
            >
          {/if}
          {#if canEdit}
            <Button variant="outline" onclick={() => onEdit(e)}
              ><Icon name="edit" size={16} />{m.common_edit()}</Button
            >
          {/if}
          {#if canDecide && !mine}
            <Button variant="outline" onclick={() => (rejectOpen = true)}
              >{m.finance_reject()}</Button
            >
            <Button loading={busy === 'approve'} onclick={approve}
              ><Icon name="check" size={16} />{m.finance_expense_approve()}</Button
            >
          {/if}
          {#if canPay}
            <Button loading={busy === 'paid'} onclick={markPaid}
              >{m.finance_expense_mark_paid()}</Button
            >
          {/if}
        </footer>
      {/if}

      <RejectDialog
        bind:open={rejectOpen}
        businessId={p.businessId}
        {client}
        expense={e}
        onDone={(row) => refresh(row)}
      />
      <ConfirmDialog
        bind:open={stopOpen}
        title={m.finance_expense_stop_title({ title: e.title })}
        description={m.finance_expense_stop_desc()}
        confirmLabel={m.finance_expense_stop()}
        busy={busy === 'stop'}
        onConfirm={stopRepeating}
      />
      <ConfirmDialog
        bind:open={deleteOpen}
        title={m.finance_expense_delete_title({ title: e.title })}
        description={m.finance_expense_delete_desc({
          amount: money(e.amount, e.currency),
          date: formatDateKey(e.expenseDate),
        })}
        confirmLabel={m.finance_expense_delete()}
        tone="destructive"
        busy={busy === 'delete'}
        onConfirm={remove}
      />
    {/if}
  </Sheet.Content>
</Sheet.Root>
