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
  import { m } from '@ocopus/i18n/messages';

  /**
   * Add or edit an expense (finance-brief §5.3, FIN-FR-33/-34). The date
   * defaults to the viewed day; the amount is a `MoneyInput` sent as a 2 dp
   * decimal; "Repeats" is collapsed until switched on. The server re-checks
   * every rule (calendar date, end ≥ date, active category).
   *
   * CQ-30: an owner adding an expense can save it "Already paid" (on by
   * default, the payment method is already picked; picking another method
   * turns it back on). Only shown to whoever may mark expenses paid and is
   * saving it approved; the server re-checks both.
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
    /** May mark expenses paid (owners): offers "Already paid" when adding. */
    canMarkPaid?: boolean;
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
    canMarkPaid = false,
    expense = null,
    onSaved,
    onConflict,
  }: Props = $props();

  const editing = $derived(!!expense);
  const approver = $derived(expensePendingApprover(role));
  /** Saved approved by an owner who may also mark it paid (CQ-30). */
  const offerPaid = $derived(!editing && canMarkPaid && approver === null);
  const note = $derived.by(() => {
    if (approver === null)
      return editing ? m.finance_form_note_owner_edit() : m.finance_form_note_owner_add();
    if (approver === 'owner')
      return editing ? m.finance_form_note_manager_edit() : m.finance_form_note_manager_add();
    return m.finance_form_note_staff();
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
  let paid = $state(true);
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
    paid = true;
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
    title: !title.trim() ? m.finance_form_err_title() : null,
    amount: minor === null || minor <= 0n ? m.finance_form_err_amount() : null,
    category: !categoryId ? m.finance_form_err_category() : null,
    date: !date ? m.finance_form_err_date() : date > today ? m.finance_form_err_future() : null,
    receiptUrl: urlOk ? null : m.finance_form_err_url(),
    endDate: repeats && endDate && date && endDate < date ? m.finance_form_err_end() : null,
  });
  const invalid = $derived(Object.values(errors).some(Boolean));

  const categoryOptions = $derived(categories.map((c) => ({ value: c.id, label: c.name })));
  const methodOptions = $derived(
    EXPENSE_PAYMENT_METHODS.map((pm) => ({
      value: pm,
      label: EXPENSE_METHOD_LABELS[pm]?.() ?? pm,
    })),
  );
  const frequencyOptions = $derived(
    Object.values(RECURRING_FREQUENCIES).map((f) => ({
      value: f,
      label: FREQUENCY_LABELS[f]?.() ?? f,
    })),
  );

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
        : await createExpense(client, businessId, {
            ...body,
            ...(offerPaid && paid ? { paid: true } : {}),
          });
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
          {editing ? m.finance_form_edit_title() : m.finance_form_add_title()}
        </Sheet.Title>
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground">
          {note}
        </Sheet.Description>
      </header>

      <div class="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root invalid={touched && !!errors.title} required>
          <Field.Label>{m.finance_form_title()}</Field.Label>
          <Input
            bind:value={title}
            maxlength={100}
            placeholder={m.finance_form_title_placeholder()}
          />
          {#if touched && errors.title}<Field.Error>{errors.title}</Field.Error>{/if}
        </Field.Root>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={touched && !!errors.amount} required>
            <Field.Label>{m.finance_col_amount()}</Field.Label>
            <MoneyInput bind:value={amount} {currency} class="h-12 text-lg" />
            {#if touched && errors.amount}<Field.Error>{errors.amount}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={touched && !!errors.date} required>
            <Field.Label>{m.finance_col_date()}</Field.Label>
            <Input type="date" bind:value={date} max={today} class="h-12" />
            {#if touched && errors.date}<Field.Error>{errors.date}</Field.Error>{/if}
          </Field.Root>
        </div>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={touched && !!errors.category} required>
            <Field.Label>{m.finance_col_category()}</Field.Label>
            <Select
              value={categoryId}
              options={categoryOptions}
              placeholder={m.finance_form_category_placeholder()}
              onValueChange={(v) => (categoryId = v)}
            />
            {#if touched && errors.category}<Field.Error>{errors.category}</Field.Error>{/if}
          </Field.Root>
          <Field.Root required>
            <Field.Label>{m.finance_form_paid_by()}</Field.Label>
            <Select
              value={method}
              options={methodOptions}
              onValueChange={(v) => {
                method = v;
                paid = true;
              }}
            />
          </Field.Root>
        </div>

        {#if offerPaid}
          <Field.Root orientation="horizontal" class="justify-between" data-expense-paid>
            <div class="flex flex-col gap-0.5">
              <Field.Label>{m.finance_form_already_paid()}</Field.Label>
              <Field.Description>{m.finance_form_already_paid_desc()}</Field.Description>
            </div>
            <Switch bind:checked={paid} class="mt-0.5" />
          </Field.Root>
        {/if}

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>{m.finance_form_vendor()}</Field.Label>
            <Input bind:value={vendor} maxlength={100} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.finance_form_receipt_no()}</Field.Label>
            <Input bind:value={receiptNo} maxlength={50} />
          </Field.Root>
        </div>

        <Field.Root invalid={touched && !!errors.receiptUrl}>
          <Field.Label>{m.finance_form_receipt_link()}</Field.Label>
          <Input bind:value={receiptUrl} type="url" inputmode="url" placeholder="https://" />
          {#if touched && errors.receiptUrl}<Field.Error>{errors.receiptUrl}</Field.Error
            >{:else}<Field.Description>{m.finance_form_receipt_link_desc()}</Field.Description>{/if}
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.finance_form_description()}</Field.Label>
          <Textarea bind:value={description} maxlength={500} rows={2} />
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.finance_form_notes()}</Field.Label>
          <Textarea bind:value={notes} maxlength={500} rows={2} />
          <Field.Description>{m.finance_form_notes_desc()}</Field.Description>
        </Field.Root>

        <section class="flex flex-col gap-4 border-t pt-5" aria-labelledby="repeat-h">
          <div class="flex items-start justify-between gap-4">
            <div class="flex flex-col gap-0.5">
              <h3
                id="repeat-h"
                class="flex items-center gap-2 text-[0.9375rem] font-medium text-foreground"
              >
                <Icon name="repeat" size={16} />{m.finance_form_repeats()}
              </h3>
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.finance_form_repeats_desc()}
              </p>
            </div>
            <Switch bind:checked={repeats} aria-label={m.finance_form_repeat_aria()} />
          </div>
          {#if repeats}
            <div class="grid gap-5 sm:grid-cols-2">
              <Field.Root required>
                <Field.Label>{m.finance_form_how_often()}</Field.Label>
                <Select
                  value={frequency}
                  options={frequencyOptions}
                  onValueChange={(v) => (frequency = v)}
                />
              </Field.Root>
              <Field.Root invalid={touched && !!errors.endDate}>
                <Field.Label>{m.finance_form_until()}</Field.Label>
                <Input type="date" bind:value={endDate} min={date || undefined} />
                {#if touched && errors.endDate}<Field.Error>{errors.endDate}</Field.Error>{/if}
              </Field.Root>
            </div>
          {/if}
        </section>

        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      </div>

      <footer class="flex justify-end gap-2 border-t px-6 py-4">
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" loading={busy}
          >{editing ? m.finance_form_save_changes() : m.finance_form_add_title()}</Button
        >
      </footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
