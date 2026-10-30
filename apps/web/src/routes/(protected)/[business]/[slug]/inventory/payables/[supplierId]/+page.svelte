<script lang="ts">
  import {
    ApiError,
    applyVendorPayment,
    emailSupplierStatement,
    fetchSupplierPayable,
    fetchSupplierStatement,
    fetchSupplierStatementPdf,
    formatDateKey,
    formatMoney,
    formatMonthYear,
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    BucketBar,
    Button,
    Cell,
    ConfirmDialog,
    DataTable,
    Dialog,
    FactList,
    Field,
    Icon,
    Input,
    PageEmpty,
    PageHeader,
    Section,
    Textarea,
    actionsColumn,
    createDataTable,
    moneyColumn,
    cellMoneyText,
    moneyText,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { ComboChart } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
    statementKindLabel,
  } from '$lib/inventory/payables';
  import { ageingBuckets, daysAgo, statementMonths } from '$lib/inventory/purchasing-figures';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { saveFile } from '$lib/files/save';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One supplier's account (RX-07; UI-4c Detail): what is owed with its
   * ageing as one bar, goods from them not billed yet, what each open bill
   * still owes, advances waiting to be applied, billed and paid by month
   * (ComboChart: "are we keeping up with this supplier?"), and the
   * statement with its running balance (PDF, share, email only when it has
   * rows). A supplier with nothing billed is a first run that names the
   * receipts waiting for bills, never a wall of zeros. Every figure is the
   * server's.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const supplierId = $derived(page.params.supplierId ?? '');
  const params = $derived(page.url.searchParams);
  const from = $derived(params.get('from') ?? '');
  const to = $derived(params.get('to') ?? '');
  const range = $derived({ ...(from ? { from } : {}), ...(to ? { to } : {}) });

  const detail = createQuery(() => ({
    queryKey: purchasingKeys.supplierPayable(p?.businessId ?? '', supplierId),
    queryFn: () => fetchSupplierPayable(client, p!.businessId, supplierId),
    enabled: !!p && !!access?.payables && !!supplierId,
  }));
  const statement = createQuery(() => ({
    queryKey: purchasingKeys.statement(p?.businessId ?? '', supplierId, range),
    queryFn: () => fetchSupplierStatement(client, p!.businessId, supplierId, range),
    enabled: !!p && !!access?.payables && !!supplierId,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchSupplierStatement>> | undefined) => prev,
  }));
  const section = $derived(toSectionState(detail, { isEmpty: () => false }));
  const stSection = $derived(toSectionState(statement, { isEmpty: () => false }));
  const currency = $derived(detail.data?.payable.currency ?? p?.currency ?? 'INR');
  const money = (v: string | null | undefined) => (v == null ? '—' : formatMoney(v, currency));
  /** Statement balances: Cr = we owe, Dr = they owe us. */
  const ledgerBalance = (v: string) =>
    isZero(v)
      ? money('0')
      : isNegative(v)
        ? m.inv_pay_dr({ amount: money(absMoney(v)) })
        : m.inv_pay_cr({ amount: money(v) });

  const d = $derived(detail.data);
  const pay = $derived(d?.payable ?? null);
  const short = (v: string | null | undefined) => moneyText(v ?? '0', currency)?.short ?? '';
  const exact = (v: string | null | undefined) => moneyText(v ?? '0', currency)?.exact;
  const owes = $derived(!!pay && !isZero(pay.balance) && !isNegative(pay.balance));
  const late = $derived(!!pay && !isZero(pay.overdue));
  /** Nothing ever billed, paid or opened with this supplier. */
  const untouched = $derived(
    !!pay &&
      isZero(pay.opening) &&
      isZero(pay.billed) &&
      isZero(pay.paid) &&
      isZero(pay.returned) &&
      isZero(pay.balance),
  );
  const toBill = $derived(d?.toBill ?? null);
  const facts = $derived<Fact[]>(
    pay
      ? [
          {
            id: 'owed',
            label: isNegative(pay.balance) ? m.inv_u4_sup_in_favour() : m.inv_pay_total_owed(),
            value: short(isNegative(pay.balance) ? absMoney(pay.balance) : pay.balance),
            exact: exact(isNegative(pay.balance) ? absMoney(pay.balance) : pay.balance),
            sub: late
              ? m.inv_pay_overdue_amount({ amount: short(pay.overdue) })
              : owes
                ? m.inv_u4_pay_nothing_past_due()
                : null,
            tone: late ? 'warning' : 'default',
          },
          ...(toBill
            ? [
                {
                  id: 'to-bill',
                  label: m.inv_u4_pay_to_bill(),
                  value: short(toBill.value),
                  exact: exact(toBill.value),
                  sub: m.inv_u4_pay_to_bill_sub({
                    count: toBill.receipts,
                    date: toBill.oldest ? formatDateKey(toBill.oldest) : '',
                  }),
                  tone:
                    daysAgo(d?.asOf, toBill.oldest) > 30
                      ? ('warning' as const)
                      : ('default' as const),
                },
              ]
            : []),
          {
            id: 'paid',
            label: m.inv_u4_sup_paid_so_far(),
            value: short(pay.paid),
            exact: exact(pay.paid),
            sub: isZero(pay.returned)
              ? null
              : m.inv_u4_sup_returned_sub({ amount: short(pay.returned) }),
          },
          ...(!isZero(pay.credit)
            ? [
                {
                  id: 'credit',
                  label: m.inv_pay_credits(),
                  value: short(pay.credit),
                  exact: exact(pay.credit),
                },
              ]
            : []),
          {
            id: 'terms',
            label: m.inv_u4_sup_col_terms(),
            value:
              pay.supplier.creditDays != null
                ? m.inv_pay_credit_days({ days: pay.supplier.creditDays })
                : m.inv_u4_sup_no_terms(),
            sub: d?.bankAccountLast4 ? m.inv_pay_bank_last4({ last4: d.bankAccountLast4 }) : null,
          },
        ]
      : [],
  );

  // ── Still owed: each open bill (and the opening balance) ──
  type OpenItem = NonNullable<typeof d>['openItems'][number];
  const openColumns: ColumnDef<OpenItem>[] = [
    textColumn<OpenItem>({
      id: 'doc',
      header: m.inv_pay_col_document(),
      primary: true,
      value: (it) => (it.billId ? (it.billNumber ?? '') : m.inv_pay_kind_opening()),
      sub: (it) => it.supplierInvoiceNo,
      def: { size: 220, enableSorting: false },
    }),
    {
      id: 'due',
      header: () => m.inv_pay_col_due(),
      enableSorting: false,
      meta: { label: m.inv_pay_col_due() },
      cell: ({ row }) => renderSnippet(dueCell, row.original),
    },
    moneyColumn<OpenItem>({
      id: 'total',
      header: m.inv_pay_col_total(),
      amount: (it) => it.total,
      currency: () => currency,
      sub: (it) =>
        isZero(it.paid) && isZero(it.returned)
          ? null
          : m.inv_u4_sup_settled_sub({
              amount: short(String(Number(it.paid) + Number(it.returned))),
            }),
      def: { enableSorting: false },
    }),
    moneyColumn<OpenItem>({
      id: 'outstanding',
      header: m.inv_pay_col_outstanding(),
      amount: (it) => (isNegative(it.outstanding) ? null : it.outstanding),
      currency: () => currency,
      sub: (it) =>
        isNegative(it.outstanding)
          ? m.inv_pay_credit_of({ amount: short(absMoney(it.outstanding)) })
          : null,
      tone: (it) =>
        it.bucket !== 'not_due' && !isNegative(it.outstanding) ? 'warning' : 'default',
      def: { enableSorting: false },
    }),
  ];
  const openModel = createDataTable<OpenItem>({
    get data() {
      return d?.openItems ?? [];
    },
    columns: openColumns,
    getRowId: (it) => it.billId ?? 'opening',
  });

  // ── Advances to apply ──
  type Advance = NonNullable<typeof d>['advances'][number];
  const advanceColumns = $derived<ColumnDef<Advance>[]>([
    textColumn<Advance>({
      id: 'payment',
      header: m.inv_pay_col_payment(),
      primary: true,
      value: (a) => a.paymentNumber,
      sub: (a) => formatDateKey(a.paidOn),
      def: { enableSorting: false },
    }),
    moneyColumn<Advance>({
      id: 'amount',
      header: m.inv_pay_col_amount(),
      amount: (a) => a.amount,
      currency: () => currency,
      def: { enableSorting: false },
    }),
    moneyColumn<Advance>({
      id: 'left',
      header: m.inv_pay_col_left(),
      amount: (a) => a.unallocated,
      currency: () => currency,
      def: { enableSorting: false },
    }),
    ...(access?.recordPayment && pay && !isZero(pay.open)
      ? [
          actionsColumn<Advance>({
            label: (a) => a.paymentNumber,
            actions: (a) => [
              {
                label: m.inv_pay_apply(),
                icon: 'payments',
                onSelect: () => {
                  actionError = null;
                  applying = { id: a.paymentId, number: a.paymentNumber, amount: a.unallocated };
                  applyOpen = true;
                },
              },
            ],
          }),
        ]
      : []),
  ]);
  const advanceModel = createDataTable<Advance>({
    get data() {
      return d?.advances ?? [];
    },
    get columns() {
      return advanceColumns;
    },
    getRowId: (a) => a.paymentId,
  });

  // ── Billed and paid by month (from the statement's rows) ──
  const months = $derived(statementMonths(statement.data?.rows ?? []));
  const flowData = $derived(
    months.map((f) => ({
      id: f.month,
      label: formatMonthYear(`${f.month}-15T00:00:00Z`),
      values: { billed: f.billed, settled: f.settled },
      display: { billed: short(String(f.billed)), settled: short(String(f.settled)) },
    })),
  );

  // ── Statement rows ──
  type StRow = NonNullable<typeof statement.data>['rows'][number];
  const stColumns: ColumnDef<StRow>[] = [
    textColumn<StRow>({
      id: 'date',
      header: m.inv_pay_col_date(),
      primary: true,
      value: (r) => formatDateKey(r.date),
      def: { size: 130, enableSorting: false },
    }),
    textColumn<StRow>({
      id: 'what',
      header: m.inv_pay_col_particulars(),
      value: (r) => statementKindLabel(r.kind),
      sub: (r) => r.reference,
      def: { enableSorting: false },
    }),
    moneyColumn<StRow>({
      id: 'debit',
      header: m.inv_pay_col_debit(),
      amount: (r) => r.debit,
      currency: () => currency,
      def: { enableSorting: false },
    }),
    moneyColumn<StRow>({
      id: 'credit',
      header: m.inv_pay_col_credit(),
      amount: (r) => r.credit,
      currency: () => currency,
      def: { enableSorting: false },
    }),
    {
      id: 'balance',
      header: () => m.inv_pay_col_running(),
      enableSorting: false,
      meta: { label: m.inv_pay_col_running(), numeric: true },
      cell: ({ row }) => wholeBalance(row.original.balance),
    },
  ];
  const stModel = createDataTable<StRow>({
    get data() {
      return statement.data?.rows ?? [];
    },
    columns: stColumns,
    getRowId: (r) => `${r.kind}-${r.id ?? 'opening'}-${r.date}`,
  });
  /** Tables show whole rupees (archetypes, decisions 2). */
  function wholeBalance(v: string): string {
    const amount = cellMoneyText(absMoney(v), currency)?.short ?? '';
    return isZero(v)
      ? (cellMoneyText('0', currency)?.short ?? '')
      : isNegative(v)
        ? m.inv_pay_dr({ amount })
        : m.inv_pay_cr({ amount });
  }
  const stHasRows = $derived((statement.data?.rows.length ?? 0) > 0);
  const stStatus = $derived(
    stSection.status === 'loading' ? 'loading' : stSection.status === 'error' ? 'error' : 'data',
  );

  function setRange(key: 'from' | 'to', value: string) {
    const url = new URL(page.url);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  // ── Apply an advance ──
  let applying = $state<{ id: string; number: string; amount: string } | null>(null);
  let applyOpen = $state(false);
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  let applyKey = $state(crypto.randomUUID());
  async function apply() {
    if (!p || !applying || busy) return;
    busy = true;
    actionError = null;
    try {
      const res = await applyVendorPayment(client, p.businessId, applying.id, {
        idempotencyKey: applyKey,
      });
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(
        m.inv_pay_toast_applied({
          number: res.payment.paymentNumber,
          left: money(res.payment.unallocatedAmount),
        }),
      );
      applyOpen = false;
      applying = null;
      applyKey = crypto.randomUUID();
    } catch (e) {
      actionError = toPresentedError(e).message;
      // A refusal is final for this attempt; a lost answer retries the same key.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        applyKey = crypto.randomUUID();
      }
    } finally {
      busy = false;
    }
  }

  // ── Statement PDF, share, email ──
  let pdfBusy = $state(false);
  let pdfError = $state<string | null>(null);
  const fileName = (name: string) =>
    `Statement-${name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'supplier'}.pdf`;
  async function pdfFile(name: string): Promise<File> {
    const blob = await fetchSupplierStatementPdf(client, p!.businessId, supplierId, range);
    return new File([blob], fileName(name), { type: 'application/pdf' });
  }
  async function downloadPdf(name: string) {
    if (!p || pdfBusy) return;
    pdfBusy = true;
    pdfError = null;
    try {
      const file = await pdfFile(name);
      await saveFile(file, file.name);
    } catch (e) {
      pdfError = toPresentedError(e).message;
    } finally {
      pdfBusy = false;
    }
  }
  /** The device's share sheet with the PDF (phones, tablets); else a download. */
  async function share(name: string) {
    if (!p || pdfBusy) return;
    pdfBusy = true;
    pdfError = null;
    try {
      const file = await pdfFile(name);
      if (typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: m.inv_pay_statement(),
          text: m.inv_pay_share_text({ business: p.businessName }),
        });
      } else {
        await saveFile(file, file.name);
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        pdfError = toPresentedError(e).message;
      }
    } finally {
      pdfBusy = false;
    }
  }
  let emailing = $state(false);
  let emailTo = $state('');
  let emailNote = $state('');
  async function sendEmail(event?: SubmitEvent) {
    event?.preventDefault();
    if (!p || busy) return;
    busy = true;
    actionError = null;
    try {
      const res = await emailSupplierStatement(client, p.businessId, supplierId, {
        ...(emailTo.trim() ? { email: emailTo.trim() } : {}),
        ...(emailNote.trim() ? { message: emailNote.trim() } : {}),
        ...range,
      });
      toast.success(m.inv_pay_toast_emailed({ to: res.sentTo }));
      emailing = false;
      emailNote = '';
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  const backHref = $derived(p ? `${p.tenant}/inventory/payables` : '');
  const payHref = $derived(p ? `${p.tenant}/inventory/payables/pay?supplier=${supplierId}` : '');
  const billHref = (id: string) => `${p!.tenant}/inventory/bills/${id}`;
</script>

<svelte:head
  ><title
    >{detail.data?.payable.supplier.name ?? m.inv_tab_payables()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#snippet dueCell(it: OpenItem)}
  <Cell
    value={formatDateKey(it.dueDate)}
    sub={ageingBucketLabel(it.bucket)}
    tone={it.bucket === 'not_due' ? 'default' : 'warning'}
  />
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.payables}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_tab_payables()}
      back={{ href: backHref, label: m.inv_tab_payables() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_pay_forbidden_title()}
      forbiddenBody={m.inv_pay_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={pay?.supplier.name ?? m.inv_supplier()}
      back={{ href: backHref, label: m.inv_tab_payables() }}
    >
      {#snippet meta()}{#if pay?.supplier.code}{pay.supplier.code}{/if}{/snippet}
      {#snippet actions()}
        {#if access.recordPayment && owes}
          <Button href={payHref}><Icon name="plus" size={16} />{m.inv_pay_record()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    {#if detail.isError && !d}
      <PageEmpty
        kind="restricted"
        title={m.inv_u4_sup_load_error()}
        description={section.status === 'error' ? section.error.message : undefined}
        action={{ label: m.common_retry(), onclick: () => detail.refetch() }}
      />
    {:else if pay && untouched}
      <PageEmpty
        kind="first-run"
        icon="receipts"
        title={m.inv_u4_sup_nothing_billed({ supplier: pay.supplier.name })}
        description={toBill
          ? m.inv_u4_bill_first_run_waiting({ count: toBill.receipts, amount: short(toBill.value) })
          : m.inv_u4_sup_nothing_billed_desc()}
        action={access.enterBill && toBill
          ? {
              label: m.inv_u4_enter_bill(),
              href: `${p.tenant}/inventory/bills/new?supplier=${supplierId}`,
              icon: 'plus',
            }
          : null}
      />
    {:else}
      <FactList label={m.inv_pay_totals_heading()} {facts} loading={detail.isPending} />

      {#if pay && owes}
        <Section
          title={m.inv_u4_sup_by_age()}
          description={m.inv_u4_pay_meta({ date: formatDateKey(d?.asOf ?? '') })}
        >
          <BucketBar
            label={m.inv_u4_pay_ageing_label()}
            buckets={ageingBuckets({ ageing: pay.ageing, currency })}
            total={Number(pay.balance)}
          />
        </Section>
      {/if}

      {#if d && d.openItems.length}
        <Section title={m.inv_pay_open_items()} count={d.openItems.length}>
          <DataTable
            model={openModel}
            label={m.inv_pay_open_items()}
            rowHref={(it) => (it.billId ? billHref(it.billId) : '')}
            rowLabel={(it) => it.billNumber ?? m.inv_pay_kind_opening()}
            stickyFirstColumn
          />
          {#snippet footnote()}{m.inv_pay_round_off_note()}{/snippet}
        </Section>
      {/if}

      {#if d && d.advances.length}
        <Section
          title={m.inv_pay_advances()}
          count={d.advances.length}
          description={isZero(pay?.open) ? m.inv_pay_apply_nothing() : undefined}
        >
          <DataTable model={advanceModel} label={m.inv_pay_advances()} stickyFirstColumn />
        </Section>
      {/if}

      {#if months.length > 1}
        <Section
          id="supplier-billed-paid"
          title={m.inv_u4_sup_flow_title()}
          description={m.inv_u4_sup_flow_desc()}
        >
          <ComboChart
            label={m.inv_u4_sup_flow_title()}
            data={flowData}
            bars={[{ key: 'billed', label: m.inv_u4_sup_flow_billed(), tone: 1 }]}
            lines={[{ key: 'settled', label: m.inv_u4_sup_flow_settled(), tone: 3 }]}
            scale={{ kind: 'money', currency }}
          />
        </Section>
      {/if}

      <Section
        title={m.inv_pay_statement()}
        description={statement.data
          ? m.inv_u4_sup_brought_forward({ amount: ledgerBalance(statement.data.broughtForward) })
          : undefined}
      >
        {#snippet actions()}
          {#if stHasRows}
            <Button
              variant="outline"
              loading={pdfBusy}
              onclick={() => downloadPdf(pay?.supplier.name ?? '')}
              >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
            >
            <Button
              variant="outline"
              disabled={pdfBusy}
              onclick={() => share(pay?.supplier.name ?? '')}
              ><Icon name="share" size={16} />{m.inv_pay_share()}</Button
            >
            {#if access.recordPayment}
              <Button
                variant="outline"
                onclick={() => {
                  actionError = null;
                  emailing = true;
                }}><Icon name="mail" size={16} />{m.inv_pay_email()}</Button
              >
            {/if}
          {/if}
        {/snippet}
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-end gap-3">
            <Field.Root class="w-44">
              <Field.Label>{m.inv_pay_from()}</Field.Label>
              <Input
                type="date"
                value={from}
                max={to || undefined}
                onchange={(e) => setRange('from', e.currentTarget.value)}
              />
            </Field.Root>
            <Field.Root class="w-44">
              <Field.Label>{m.inv_pay_to()}</Field.Label>
              <Input
                type="date"
                value={to}
                min={from || undefined}
                onchange={(e) => setRange('to', e.currentTarget.value)}
              />
            </Field.Root>
          </div>
          {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}
          <DataTable
            model={stModel}
            label={m.inv_pay_statement()}
            status={stStatus}
            errorMessage={m.inv_u4_sup_statement_error()}
            onRetry={() => statement.refetch()}
            retrying={statement.isFetching}
            stickyFirstColumn
          >
            {#snippet noResults()}
              <p class="py-6 text-sm text-muted-foreground">{m.inv_u4_sup_statement_empty()}</p>
            {/snippet}
            {#snippet empty()}
              <p class="py-6 text-sm text-muted-foreground">{m.inv_u4_sup_statement_empty()}</p>
            {/snippet}
          </DataTable>
        </div>
        {#snippet footnote()}
          {#if statement.data}
            {m.inv_u4_sup_closing({ amount: ledgerBalance(statement.data.closing) })}
            {m.inv_pay_cr_dr_note()}
          {/if}
        {/snippet}
      </Section>
    {/if}
  </div>

  {#if access.recordPayment}
    <ConfirmDialog
      bind:open={applyOpen}
      title={m.inv_pay_apply_title({ number: applying?.number ?? '' })}
      description={m.inv_pay_apply_desc({ amount: money(applying?.amount ?? '0') })}
      confirmLabel={m.inv_pay_apply()}
      {busy}
      onConfirm={apply}
      onCancel={() => (applying = null)}
    >
      {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
    </ConfirmDialog>

    <Dialog.Root bind:open={emailing}>
      <Dialog.Content class="max-w-lg">
        <Dialog.Header>
          <Dialog.Title>{m.inv_pay_email_title()}</Dialog.Title>
          <Dialog.Description>{m.inv_pay_email_desc()}</Dialog.Description>
        </Dialog.Header>
        <form class="flex flex-col gap-4" onsubmit={sendEmail} novalidate>
          <Field.Root>
            <Field.Label>{m.inv_po_email_to()}</Field.Label>
            <Input type="email" bind:value={emailTo} autocomplete="email" maxlength={200} />
            <Field.Description>{m.inv_pay_email_to_help()}</Field.Description>
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.inv_po_email_note()}</Field.Label>
            <Textarea bind:value={emailNote} rows={3} maxlength={500} />
          </Field.Root>
          {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
          <Dialog.Footer>
            <Button variant="outline" onclick={() => (emailing = false)}>{m.common_cancel()}</Button
            >
            <Button type="submit" loading={busy}
              >{#if !busy}<Icon name="mail" size={16} />{/if}{m.inv_po_email_send()}</Button
            >
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  {/if}
{/if}
