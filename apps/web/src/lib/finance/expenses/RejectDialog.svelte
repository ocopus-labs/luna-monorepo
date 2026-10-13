<script lang="ts">
  import {
    rejectExpense,
    toPresentedError,
    type ExpenseRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { EXPENSE_REJECT_REASON_MAX_LENGTH } from '@ocopus/domain/browser';
  import { Alert, ConfirmDialog, Field, Textarea } from '@ocopus/ui';
  import { money } from '../format';

  /**
   * Reject a pending expense with a required reason (≤ 500, finance-brief
   * §5.3). The reason is stored apart from the notes and shows in the
   * expense's timeline.
   */
  interface Props {
    open: boolean;
    businessId: string;
    client: PolicyClient;
    expense: ExpenseRow | null;
    onDone: (expense: ExpenseRow) => void;
  }
  let { open = $bindable(false), businessId, client, expense, onDone }: Props = $props();

  let reason = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      reason = '';
      error = null;
    }
  });

  async function confirm() {
    if (!expense || !reason.trim() || busy) return;
    busy = true;
    error = null;
    try {
      const row = await rejectExpense(
        client,
        businessId,
        expense.id,
        reason.trim(),
        expense.updatedAt,
      );
      open = false;
      onDone(row);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<ConfirmDialog
  bind:open
  title={expense ? `Reject “${expense.title}”?` : 'Reject expense'}
  description={expense
    ? `${money(expense.amount, expense.currency)} added by ${expense.createdBy.name ?? 'a team member'}. They’ll see your reason.`
    : undefined}
  confirmLabel="Reject"
  tone="destructive"
  {busy}
  confirmDisabled={!reason.trim()}
  onConfirm={confirm}
>
  <Field.Root required>
    <Field.Label>Reason</Field.Label>
    <Textarea
      bind:value={reason}
      maxlength={EXPENSE_REJECT_REASON_MAX_LENGTH}
      rows={3}
      placeholder="Duplicate of yesterday’s bill"
    />
    <Field.Description>{reason.length}/{EXPENSE_REJECT_REASON_MAX_LENGTH}</Field.Description>
  </Field.Root>
  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
</ConfirmDialog>
