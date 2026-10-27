<script lang="ts">
  import {
    ApiError,
    createVendorPayment,
    fetchSupplierPayable,
    formatDateKey,
    formatMoney,
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    type CreateVendorPaymentInput,
    type PayableOpenItem,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Field,
    Icon,
    Input,
    MoneyInput,
    SegmentedControl,
    Skeleton,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import type { VendorPaymentMethod, VendorPaymentSource } from '@ocopus/domain/browser';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    absMoney,
    isNegative,
    isZero,
    moneyGt,
    negateMoney,
    paymentMethodOptions,
    sumPaise,
  } from '$lib/inventory/payables';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Record a payment to a supplier (RX-07): how much, how (cash, bank
   * transfer, UPI, cheque with its number), from which money account, and
   * what it pays: the oldest due first, the bills you pick, or nothing yet
   * (an advance to apply later). Cash from the till's drawer lowers the
   * drawer's expected cash. The server checks every amount against what each
   * bill still owes and decides the allocation again on save.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const presetBill = page.url.searchParams.get('bill') ?? '';

  let supplierId = $state(page.url.searchParams.get('supplier') ?? '');
  let amount = $state('');
  let method = $state<VendorPaymentMethod>('bank_transfer');
  let cashFrom = $state<VendorPaymentSource>('cash_in_hand');
  let reference = $state('');
  let paidOn = $state('');
  let mode = $state<'auto' | 'manual' | 'advance'>(presetBill ? 'manual' : 'auto');
  let note = $state('');
  let picks = $state<Record<string, string>>({});
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state(crypto.randomUUID());

  const detail = createQuery(() => ({
    queryKey: purchasingKeys.supplierPayable(p?.businessId ?? '', supplierId),
    queryFn: () => fetchSupplierPayable(client, p!.businessId, supplierId),
    enabled: !!p && !!access?.recordPayment && !!supplierId,
  }));
  const currency = $derived(detail.data?.payable.currency ?? p?.currency ?? 'INR');
  const money = (v: string) => formatMoney(v, currency);
  const keyOf = (it: PayableOpenItem) => it.billId ?? 'opening';
  /** Only what still owes something can be paid. */
  const payable = $derived(
    (detail.data?.openItems ?? []).filter(
      (it) => !isNegative(it.outstanding) && !isZero(it.outstanding),
    ),
  );
  const openSection = $derived(toSectionState(detail, { isEmpty: () => payable.length === 0 }));
  // A bill opened from its page starts with what it still owes; one with
  // nothing left falls back to oldest first, saying so. (The URL is read once:
  // every way here is a navigation from another route.)
  let seeded = false;
  let presetMissing = $state(false);
  $effect(() => {
    if (seeded || !presetBill || !detail.data) return;
    const it = payable.find((x) => x.billId === presetBill);
    seeded = true;
    if (it) {
      picks = { [keyOf(it)]: it.outstanding };
      if (!amount) amount = it.outstanding;
    } else {
      mode = 'auto';
      presetMissing = true;
    }
  });
  function onSupplier(v: string) {
    supplierId = v;
    picks = {};
  }

  const paidFrom = $derived<VendorPaymentSource>(method === 'cash' ? cashFrom : 'bank');
  const amountOk = $derived(!!amount.trim() && !isZero(amount));
  const picked = $derived(
    payable
      .map((it) => ({ it, v: (picks[keyOf(it)] ?? '').trim() }))
      .filter((x) => x.v && !isZero(x.v)),
  );
  const allocatedSum = $derived(sumPaise(picked.map((x) => x.v)));
  const advanceLeft = $derived(amountOk ? sumPaise([amount, negateMoney(allocatedSum)]) : '0.00');
  const overItem = (it: PayableOpenItem) => {
    const v = (picks[keyOf(it)] ?? '').trim();
    return !!v && moneyGt(v, it.outstanding);
  };
  const problems = $derived(
    [
      supplierId ? null : m.inv_grn_err_supplier(),
      amountOk ? null : m.inv_pay_err_amount(),
      method === 'cheque' && !reference.trim() ? m.inv_pay_err_cheque() : null,
      mode === 'manual' && picked.length === 0 ? m.inv_pay_err_pick() : null,
      mode === 'manual' && payable.some(overItem) ? m.inv_pay_err_over_item() : null,
      mode === 'manual' && amountOk && isNegative(advanceLeft) ? m.inv_pay_err_over_amount() : null,
    ].filter(Boolean) as string[],
  );
  const body = $derived<CreateVendorPaymentInput>({
    supplierId,
    amount: Number(amount || '0'),
    method,
    paidFrom,
    ...(reference.trim() ? { reference: reference.trim() } : {}),
    // Cash from the drawer is always today: a date picked before is not sent.
    ...(paidOn && paidFrom !== 'cash_drawer' ? { paidOn } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(mode === 'advance'
      ? { allocations: [] }
      : mode === 'manual'
        ? {
            allocations: picked.map(({ it, v }) =>
              it.billId
                ? { target: 'bill' as const, billId: it.billId, amount: Number(v) }
                : { target: 'opening' as const, amount: Number(v) },
            ),
          }
        : {}),
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy || !p || problems.length) return;
    busy = true;
    try {
      const res = await createVendorPayment(client, p.businessId, {
        ...body,
        idempotencyKey: attemptKey,
      });
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(
        isZero(res.payment.unallocatedAmount)
          ? m.inv_pay_toast_saved({ number: res.payment.paymentNumber })
          : m.inv_pay_toast_saved_advance({
              number: res.payment.paymentNumber,
              left: money(res.payment.unallocatedAmount),
            }),
      );
      await goto(`${p.tenant}/inventory/payables/${supplierId}`);
    } catch (e) {
      error = toPresentedError(e).message;
      // A refused request can be fixed and sent again as a new payment. The
      // key already used for another body means the first one was recorded
      // (its answer was lost): keep the key so nothing is paid twice.
      if (
        e instanceof ApiError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.code !== 'IDEMPOTENCY_KEY_REUSED'
      ) {
        attemptKey = crypto.randomUUID();
      }
      if (e instanceof ApiError && e.code === 'IDEMPOTENCY_KEY_REUSED') {
        error = m.inv_pay_err_already_recorded();
      }
    } finally {
      busy = false;
    }
  }
  const backHref = $derived(
    p
      ? supplierId
        ? `${p.tenant}/inventory/payables/${supplierId}`
        : `${p.tenant}/inventory/payables`
      : '',
  );
</script>

<svelte:head
  ><title>{m.inv_pay_record()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.recordPayment}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_pay_forbidden_record({ business: p.businessName })}
  />
{:else}
  <form class="flex flex-col gap-10 pb-28 sm:pb-8" onsubmit={submit} novalidate>
    <div class="flex flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        href={backHref}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.inv_tab_payables()}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.inv_pay_record()}
      </h1>
      <p class="text-sm text-muted-foreground">{m.inv_pay_record_lead()}</p>
    </div>

    <section class="flex max-w-2xl flex-col gap-5">
      <Field.Root invalid={touched && !supplierId} required>
        <Field.Label>{m.inv_supplier()}</Field.Label>
        <SupplierPicker
          bind:value={() => supplierId, onSupplier}
          businessId={p.businessId}
          {client}
          canCreate={false}
        />
        <Field.Error message={touched && !supplierId ? m.inv_grn_err_supplier() : undefined} />
      </Field.Root>
      {#if supplierId}
        {#if detail.isPending}
          <Skeleton class="h-5 w-64" />
        {:else if detail.isError && !detail.data}
          <Alert tone="destructive">{toPresentedError(detail.error).message}</Alert>
        {:else if detail.data}
          <p class="text-sm text-muted-foreground tabular-nums">
            {isNegative(detail.data.payable.balance)
              ? m.inv_pay_they_owe({ amount: money(absMoney(detail.data.payable.balance)) })
              : m.inv_pay_you_owe({
                  amount: money(detail.data.payable.balance),
                  overdue: money(detail.data.payable.overdue),
                })}
          </p>
        {/if}
      {/if}
    </section>

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="pay-how">
      <h2 id="pay-how" class="text-base font-semibold text-foreground">{m.inv_pay_how()}</h2>
      <Field.Root invalid={touched && !amountOk} required>
        <Field.Label>{m.inv_pay_amount()}</Field.Label>
        <MoneyInput bind:value={amount} {currency} class="h-12 max-w-xs" />
        <Field.Error message={touched && !amountOk ? m.inv_pay_err_amount() : undefined} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.inv_pay_method()}</Field.Label>
        <SegmentedControl
          value={method}
          options={paymentMethodOptions()}
          onValueChange={(v) => (method = v as VendorPaymentMethod)}
          size="touch"
        />
      </Field.Root>
      {#if method === 'cash'}
        <Field.Root>
          <Field.Label>{m.inv_pay_paid_from()}</Field.Label>
          <SegmentedControl
            value={cashFrom}
            options={[
              { value: 'cash_in_hand', label: m.inv_pay_from_cash_in_hand() },
              { value: 'cash_drawer', label: m.inv_pay_from_cash_drawer() },
            ]}
            onValueChange={(v) => (cashFrom = v as VendorPaymentSource)}
            size="touch"
          />
          <Field.Description
            >{cashFrom === 'cash_drawer'
              ? m.inv_pay_drawer_help()
              : m.inv_pay_cash_in_hand_help()}</Field.Description
          >
        </Field.Root>
      {:else}
        <p class="text-sm text-muted-foreground">{m.inv_pay_from_bank_help()}</p>
      {/if}
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root
          invalid={touched && method === 'cheque' && !reference.trim()}
          required={method === 'cheque'}
        >
          <Field.Label
            >{method === 'cheque' ? m.inv_pay_cheque_no() : m.inv_pay_reference()}</Field.Label
          >
          <Input bind:value={reference} maxlength={60} autocomplete="off" class="h-12" />
          <Field.Description>{m.inv_pay_reference_help()}</Field.Description>
          <Field.Error
            message={touched && method === 'cheque' && !reference.trim()
              ? m.inv_pay_err_cheque()
              : undefined}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.inv_pay_paid_on()}</Field.Label>
          <Input
            type="date"
            value={paidFrom === 'cash_drawer' ? '' : paidOn}
            oninput={(e) => (paidOn = e.currentTarget.value)}
            max={detail.data?.asOf}
            disabled={paidFrom === 'cash_drawer'}
            class="h-12"
          />
          <Field.Description
            >{paidFrom === 'cash_drawer'
              ? m.inv_pay_drawer_today()
              : m.inv_pay_paid_on_help()}</Field.Description
          >
        </Field.Root>
      </div>
    </section>

    <section class="flex flex-col gap-5" aria-labelledby="pay-what">
      <h2 id="pay-what" class="text-base font-semibold text-foreground">{m.inv_pay_what()}</h2>
      <Field.Root class="max-w-2xl">
        <SegmentedControl
          aria-labelledby="pay-what"
          value={mode}
          options={[
            { value: 'auto', label: m.inv_pay_mode_auto() },
            { value: 'manual', label: m.inv_pay_mode_manual() },
            { value: 'advance', label: m.inv_pay_mode_advance() },
          ]}
          onValueChange={(v) => (mode = v as typeof mode)}
          size="touch"
        />
        <Field.Description
          >{mode === 'auto'
            ? m.inv_pay_mode_auto_help()
            : mode === 'manual'
              ? m.inv_pay_mode_manual_help()
              : m.inv_pay_mode_advance_help()}</Field.Description
        >
      </Field.Root>
      {#if presetMissing}
        <Alert tone="info">{m.inv_pay_bill_settled()}</Alert>
      {/if}
      {#if supplierId && mode !== 'advance'}
        <SectionView
          state={openSection}
          noun={m.inv_pay_noun_one()}
          featureLabel={m.inv_title()}
          onRetry={() => detail.refetch()}
          retrying={detail.isFetching}
        >
          {#snippet loading()}
            <div class="divide-y border-y">
              {#each [0, 1, 2] as i (i)}
                <div class="flex gap-4 py-3">
                  <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-11 w-36" />
                </div>
              {/each}
            </div>
          {/snippet}
          {#snippet empty()}
            <p class="border-y py-6 text-sm text-muted-foreground">
              {m.inv_pay_nothing_open_advance()}
            </p>
          {/snippet}
          {#snippet data()}
            <Table.Root caption={m.inv_pay_open_items()}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.inv_pay_col_document()}</Table.Head>
                  <Table.Head class="max-sm:hidden">{m.inv_pay_col_due()}</Table.Head>
                  <Table.Head numeric>{m.inv_pay_col_outstanding()}</Table.Head>
                  {#if mode === 'manual'}<Table.Head numeric>{m.inv_pay_col_pay()}</Table.Head>{/if}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each payable as it (keyOf(it))}
                  {@const over = touched && overItem(it)}
                  <Table.Row>
                    <Table.Cell class="font-medium text-foreground tabular-nums">
                      {it.billId
                        ? `${it.billNumber} · ${it.supplierInvoiceNo}`
                        : m.inv_pay_kind_opening()}
                    </Table.Cell>
                    <Table.Cell class="tabular-nums max-sm:hidden"
                      >{formatDateKey(it.dueDate)}</Table.Cell
                    >
                    <Table.Cell numeric>{money(it.outstanding)}</Table.Cell>
                    {#if mode === 'manual'}
                      <Table.Cell numeric>
                        <Field.Root invalid={over} class="ml-auto w-36">
                          <Field.Label class="sr-only"
                            >{m.inv_pay_pay_on({
                              document: it.billNumber ?? m.inv_pay_kind_opening(),
                            })}</Field.Label
                          >
                          <MoneyInput
                            bind:value={() => picks[keyOf(it)] ?? '', (v) => (picks[keyOf(it)] = v)}
                            {currency}
                            class="h-11"
                          />
                          <Field.Error message={over ? m.inv_pay_err_over_item() : undefined} />
                        </Field.Root>
                      </Table.Cell>
                    {/if}
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            {#if mode === 'manual'}
              <dl class="grid max-w-md gap-1 text-sm">
                <div class="flex justify-between gap-4">
                  <dt class="text-muted-foreground">{m.inv_pay_allocated()}</dt>
                  <dd class="tabular-nums">{money(allocatedSum)}</dd>
                </div>
                <div class="flex justify-between gap-4">
                  <dt class="text-muted-foreground">{m.inv_pay_left_as_advance()}</dt>
                  <dd class="tabular-nums">{isNegative(advanceLeft) ? '—' : money(advanceLeft)}</dd>
                </div>
              </dl>
            {/if}
          {/snippet}
        </SectionView>
      {/if}
    </section>

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="pay-note">
      <h2 id="pay-note" class="sr-only">{m.inv_pay_note()}</h2>
      <Field.Root>
        <Field.Label>{m.inv_pay_note()}</Field.Label>
        <Textarea bind:value={note} rows={2} maxlength={500} />
      </Field.Root>
    </section>

    <div
      class="flex flex-col gap-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-16 max-sm:z-20 max-sm:border-t max-sm:bg-background max-sm:px-4 max-sm:py-3"
    >
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      {#if touched && problems.length}
        <p class="text-sm font-medium text-destructive" role="alert">{problems[0]}</p>
      {/if}
      <div class="flex gap-2">
        <Button type="submit" size="touch" loading={busy} class="max-sm:flex-1">
          {#if !busy}<Icon name="receipts" size={16} />{/if}{amountOk
            ? m.inv_pay_save_amount({ amount: money(amount) })
            : m.inv_pay_save()}
        </Button>
        <Button variant="outline" size="touch" href={backHref}>{m.common_cancel()}</Button>
      </div>
    </div>
  </form>
{/if}
