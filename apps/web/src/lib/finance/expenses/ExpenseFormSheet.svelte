<script lang="ts">
  import {
    ApiError,
    createExpense,
    currencyMinorDigits,
    toMinorUnits,
    toPresentedError,
    updateExpense,
    type ExpenseCategory,
    type ExpenseRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import {
    EXPENSE_PAYMENT_METHODS,
    RECURRING_FREQUENCIES,
    expensePendingApprover,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    Input,
    MoneyInput,
    Select,
    Sheet,
    Switch,
    Textarea,
  } from '@ocopus/ui';
  import { EXPENSE_METHOD_LABELS, FREQUENCY_LABELS } from './format';

  /**
   * Add or edit an expense (finance-brief §5.3, FIN-FR-33/-34). The date
   * defaults to the viewed day; the amount is a `MoneyInput` sent as a 2 dp
   * decimal; "Repeats" is collapsed until switched on. The server re-checks
   * every rule (calendar date, end ≥ date, active category).
   */
  interface Props {
    open: boolean;
    businessId: string;
    currency: string;
    client: PolicyClient;
    categories: readonly ExpenseCategory[];
    /** Date key the form starts on (the day being viewed). */
    defaultDate: string;
    today: string;
    /** The caller's business role: who approves what they save (D8). */
    role: string;
    /** Editing this expense (pending or approved); absent = add. */
    expense?: ExpenseRow | null;
    onSaved: (expense: ExpenseRow) => void;
    onConflict?: () => void;
  }
  let {
    open = $bindable(false),
    businessId,
    currency,
    client,
    categories,
    defaultDate,
    today,
    role,
    expense = null,
    onSaved,
    onConflict,
  }: Props = $props();

  const editing = $derived(!!expense);
  const approver = $derived(expensePendingApprover(role));
  const note = $derived.by(() => {
    if (approver === null)
      return editing
        ? 'Your changes keep it approved.'
        : 'Saved as approved: an owner’s expenses don’t need approval.';
    if (approver === 'owner')
      return editing
        ? 'Saving sends it to an owner to approve. You can’t approve it yourself.'
        : 'An owner approves it.';
    return 'A manager or owner approves it.';
  });

  let title = $state('');
  let amount = $state('');
  let categoryId = $state('');
  let date = $state('');
  let method = $state<string>('cash');
  let vendor = $state('');
  let receiptNo = $state('');
  let receiptUrl = $state('');
  let description = $state('');
  let notes = $state('');
  let repeats = $state(false);
  let frequency = $state<string>('monthly');
  let endDate = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    const e = expense;
    title = e?.title ?? '';
    amount = e ? e.amount.toFixed(currencyMinorDigits(e.currency) ?? 2) : '';
    categoryId = e?.categoryId ?? categories[0]?.id ?? '';
    date = e?.expenseDate ?? defaultDate;
    method = e?.paymentMethod ?? 'cash';
    vendor = e?.vendorName ?? '';
    receiptNo = e?.receiptNumber ?? '';
    receiptUrl = e?.receiptUrl ?? '';
    description = e?.description ?? '';
    notes = e?.notes ?? '';
    repeats = e?.isRecurring ?? false;
    frequency = e?.recurringFrequency ?? 'monthly';
    endDate = e?.recurringEndDate ?? '';
    touched = false;
    error = null;
  });

  const minor = $derived.by(() => {
    try {
      return amount.trim() ? toMinorUnits(amount, currency) : null;
    } catch {
      return null;
    }
  });
  const urlOk = $derived(!receiptUrl.trim() || /^https?:\/\/\S+$/i.test(receiptUrl.trim()));
  const errors = $derived({
    title: !title.trim() ? 'Give it a short title (what was bought).' : null,
    amount: minor === null || minor <= 0n ? 'Enter the amount on the receipt.' : null,
    category: !categoryId ? 'Pick a category.' : null,
    date: !date
      ? 'Pick the date on the receipt.'
      : date > today
        ? 'The date can’t be in the future.'
        : null,
    receiptUrl: urlOk ? null : 'Paste a full link starting with https://',
    endDate:
      repeats && endDate && date && endDate < date
        ? 'The end must be on or after the expense date.'
        : null,
  });
  const invalid = $derived(Object.values(errors).some(Boolean));

  const categoryOptions = $derived(categories.map((c) => ({ value: c.id, label: c.name })));
  const methodOptions = EXPENSE_PAYMENT_METHODS.map((m) => ({
    value: m,
    label: EXPENSE_METHOD_LABELS[m] ?? m,
  }));
  const frequencyOptions = Object.values(RECURRING_FREQUENCIES).map((f) => ({
    value: f,
    label: FREQUENCY_LABELS[f] ?? f,
  }));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || busy) return;
    busy = true;
    error = null;
    const body = {
      title: title.trim(),
      amount: Number(amount),
      categoryId,
      expenseDate: date,
      paymentMethod: method as (typeof EXPENSE_PAYMENT_METHODS)[number],
      ...(vendor.trim() ? { vendorName: vendor.trim() } : {}),
      ...(receiptNo.trim() ? { receiptNumber: receiptNo.trim() } : {}),
      ...(receiptUrl.trim() ? { receiptUrl: receiptUrl.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      isRecurring: repeats,
      ...(repeats
        ? {
            recurringFrequency: frequency as 'daily' | 'weekly' | 'monthly' | 'yearly',
            ...(endDate ? { recurringEndDate: endDate } : {}),
          }
        : {}),
    };
    try {
      const saved = expense
        ? await updateExpense(client, businessId, expense.id, {
            ...body,
            expectedUpdatedAt: expense.updatedAt,
          })
        : await createExpense(client, businessId, body);
      open = false;
      onSaved(saved);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EXPENSE_STATUS_CHANGED') {
        open = false;
        onConflict?.();
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={submit} novalidate>
      <header class="flex flex-col gap-1 border-b px-6 pt-6 pb-5">
        <Sheet.Title class="text-[1.25rem] leading-7 font-semibold tracking-tight">
          {editing ? 'Edit expense' : 'Add expense'}
        </Sheet.Title>
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground">
          {note}
        </Sheet.Description>
      </header>

      <div class="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root invalid={touched && !!errors.title} required>
          <Field.Label>Title</Field.Label>
          <Input bind:value={title} maxlength={100} placeholder="Vegetables from the market" />
          {#if touched && errors.title}<Field.Error>{errors.title}</Field.Error>{/if}
        </Field.Root>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={touched && !!errors.amount} required>
            <Field.Label>Amount</Field.Label>
            <MoneyInput bind:value={amount} {currency} class="h-12 text-lg" />
            {#if touched && errors.amount}<Field.Error>{errors.amount}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={touched && !!errors.date} required>
            <Field.Label>Date</Field.Label>
            <Input type="date" bind:value={date} max={today} class="h-12" />
            {#if touched && errors.date}<Field.Error>{errors.date}</Field.Error>{/if}
          </Field.Root>
        </div>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={touched && !!errors.category} required>
            <Field.Label>Category</Field.Label>
            <Select
              value={categoryId}
              options={categoryOptions}
              placeholder="Pick a category"
              onValueChange={(v) => (categoryId = v)}
            />
            {#if touched && errors.category}<Field.Error>{errors.category}</Field.Error>{/if}
          </Field.Root>
          <Field.Root required>
            <Field.Label>Paid by</Field.Label>
            <Select value={method} options={methodOptions} onValueChange={(v) => (method = v)} />
          </Field.Root>
        </div>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>Vendor</Field.Label>
            <Input bind:value={vendor} maxlength={100} />
          </Field.Root>
          <Field.Root>
            <Field.Label>Receipt no.</Field.Label>
            <Input bind:value={receiptNo} maxlength={50} />
          </Field.Root>
        </div>

        <Field.Root invalid={touched && !!errors.receiptUrl}>
          <Field.Label>Receipt link</Field.Label>
          <Input bind:value={receiptUrl} type="url" inputmode="url" placeholder="https://" />
          {#if touched && errors.receiptUrl}<Field.Error>{errors.receiptUrl}</Field.Error
            >{:else}<Field.Description
              >A link to the bill (a shared photo or PDF).</Field.Description
            >{/if}
        </Field.Root>

        <Field.Root>
          <Field.Label>Description</Field.Label>
          <Textarea bind:value={description} maxlength={500} rows={2} />
        </Field.Root>

        <Field.Root>
          <Field.Label>Notes</Field.Label>
          <Textarea bind:value={notes} maxlength={500} rows={2} />
          <Field.Description>For whoever approves it.</Field.Description>
        </Field.Root>

        <section class="flex flex-col gap-4 border-t pt-5" aria-labelledby="repeat-h">
          <div class="flex items-start justify-between gap-4">
            <div class="flex flex-col gap-0.5">
              <h3
                id="repeat-h"
                class="flex items-center gap-2 text-[0.9375rem] font-medium text-foreground"
              >
                <Icon name="repeat" size={16} />Repeats
              </h3>
              <p class="text-[0.8125rem] text-muted-foreground">
                A copy is added at 1 AM on each due date, approved the same way as this one.
              </p>
            </div>
            <Switch bind:checked={repeats} aria-label="Repeat this expense" />
          </div>
          {#if repeats}
            <div class="grid gap-5 sm:grid-cols-2">
              <Field.Root required>
                <Field.Label>How often</Field.Label>
                <Select
                  value={frequency}
                  options={frequencyOptions}
                  onValueChange={(v) => (frequency = v)}
                />
              </Field.Root>
              <Field.Root invalid={touched && !!errors.endDate}>
                <Field.Label>Until (optional)</Field.Label>
                <Input type="date" bind:value={endDate} min={date || undefined} />
                {#if touched && errors.endDate}<Field.Error>{errors.endDate}</Field.Error>{/if}
              </Field.Root>
            </div>
          {/if}
        </section>

        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      </div>

      <footer class="flex justify-end gap-2 border-t px-6 py-4">
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" loading={busy}>{editing ? 'Save changes' : 'Add expense'}</Button>
      </footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
