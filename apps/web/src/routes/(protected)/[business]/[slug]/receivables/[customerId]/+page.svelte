<script lang="ts">
  import {
    ApiError,
    applyCustomerReceipt,
    emailReceivableStatement,
    fetchCustomerReceivable,
    fetchReceivableStatement,
    fetchReceivableStatementPdf,
    formatDateKey,
    invalidateReceivables,
    receivableKeys,
    toPresentedError,
    updateCustomerCredit,
    type CustomerReceivableDetail,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Cell,
    ConfirmDialog,
    DataTable,
    Dialog,
    ErrorState,
    FactList,
    Field,
    Icon,
    Input,
    MoneyInput,
    PageEmpty,
    PageHeader,
    Section,
    Textarea,
    actionsColumn,
    cellMoneyText,
    createDataTable,
    moneyColumn,
    moneyText,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { absMoney, ageingBucketLabel, isNegative, isZero } from '$lib/inventory/payables';
  import { statementKindLabel } from '$lib/receivables/format';
  import ReceivePaymentDialog from '$lib/receivables/ReceivePaymentDialog.svelte';
  import DuesReminderDialog from '$lib/receivables/DuesReminderDialog.svelte';
  import DuesReminderLog from '$lib/receivables/DuesReminderLog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { saveFile } from '$lib/files/save';
  import type { PageProps } from './$types';

  /**
   * One customer's account (RX-31; UI-4c Detail): read first. The facts
   * (balance, past due, credit left, terms), then the bills still owed,
   * advances to apply and the statement for a period, each on the shared
   * `DataTable`. "Receive payment" is the one primary, offered only while
   * something is owed; credit terms open in a dialog (MANAGER+). PDF, share
   * and email are offered only for a statement with entries. Every figure
   * is the server's; the GSTIN on the statement is decrypted by the server
   * only for that response. MANAGER+ and the accountant; STAFF never.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const customerId = $derived(data.customerId);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const detail = createQuery(() => ({
    queryKey: receivableKeys.customer(p?.businessId ?? '', customerId),
    queryFn: () => fetchCustomerReceivable(client, p!.businessId, customerId),
    enabled: !!p && !!access?.read,
  }));
  const r = $derived(detail.data?.receivable ?? null);
  const cur = $derived(r?.currency ?? p?.currency ?? 'INR');
  const money = (v: string | null | undefined) =>
    v == null ? '—' : (cellMoneyText(v, cur)?.short ?? '—');
  const balanceText = (v: string) =>
    isNegative(v) ? m.finance_recv_credit_of({ amount: money(absMoney(v)) }) : money(v);
  const summary = (v: string) => moneyText(v, cur);
  const owes = $derived(!!r && !isNegative(r.balance) && !isZero(r.balance));
  // RX-69: a dues reminder (preview, then send their statement link).
  let remindOpen = $state(false);

  const facts = $derived<Fact[]>(
    r
      ? [
          {
            id: 'balance',
            label: m.finance_recv_col_balance(),
            value: isNegative(r.balance)
              ? m.finance_recv_credit_of({ amount: summary(absMoney(r.balance))?.short ?? '' })
              : (summary(r.balance)?.short ?? ''),
            exact: summary(absMoney(r.balance))?.exact,
          },
          {
            id: 'overdue',
            label: m.finance_recv_overdue(),
            value: isZero(r.overdue)
              ? m.finance_ui_recv_nothing_late()
              : (summary(r.overdue)?.short ?? ''),
            exact: isZero(r.overdue) ? undefined : summary(r.overdue)?.exact,
            sub:
              r.oldestDue && !isZero(r.overdue)
                ? m.finance_ui_recv_oldest_due({ date: formatDateKey(r.oldestDue) })
                : null,
            tone: isZero(r.overdue) ? 'default' : 'warning',
          },
          {
            id: 'available',
            label: m.finance_recv_available(),
            value:
              r.available === null
                ? m.finance_recv_no_credit()
                : (summary(r.available)?.short ?? ''),
            exact: r.available === null ? undefined : summary(r.available)?.exact,
            sub:
              r.creditLimit === null
                ? null
                : m.finance_ui_recv_of_limit({ amount: money(r.creditLimit) }),
          },
          {
            id: 'terms',
            label: m.finance_recv_terms_heading(),
            value:
              r.creditLimit === null
                ? m.finance_ui_recv_terms_off()
                : m.finance_ui_recv_terms_days({ count: r.creditDays }),
            sub: r.creditLimit === null ? m.finance_ui_recv_terms_off_sub() : null,
          },
        ]
      : [],
  );

  // ── Credit terms (a dialog; MANAGER+) ──────────────────────────────────
  let termsOpen = $state(false);
  let limit = $state('');
  let days = $state('0');
  let termsBusy = $state(false);
  let termsError = $state<string | null>(null);
  function openTerms() {
    limit = r?.creditLimit ?? '';
    days = String(r?.creditDays ?? 0);
    termsError = null;
    termsOpen = true;
  }
  async function saveTerms(event: SubmitEvent) {
    event.preventDefault();
    if (!p || termsBusy) return;
    termsBusy = true;
    termsError = null;
    try {
      await updateCustomerCredit(client, p.businessId, customerId, {
        creditLimit: limit.trim() ? Number(limit) : null,
        creditDays: Math.min(365, Math.max(0, Math.trunc(Number(days) || 0))),
      });
      toast.success(m.finance_recv_saved());
      termsOpen = false;
      void invalidateReceivables(queryClient, p.businessId);
    } catch (e) {
      termsError = toPresentedError(e).message;
    } finally {
      termsBusy = false;
    }
  }

  // ── Statement ──────────────────────────────────────────────────────────
  let from = $state('');
  let to = $state('');
  const range = $derived({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const statement = createQuery(() => ({
    queryKey: receivableKeys.statement(p?.businessId ?? '', customerId, range),
    queryFn: () => fetchReceivableStatement(client, p!.businessId, customerId, range),
    enabled: !!p && !!access?.statement,
  }));
  const statementRows = $derived(statement.data?.rows.length ?? 0);

  // ── Statement PDF, share, email (QA ACC-5; as the supplier statement) ──
  let pdfBusy = $state(false);
  let pdfError = $state<string | null>(null);
  const fileName = (name: string) =>
    `Statement-${name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'customer'}.pdf`;
  async function pdfFile(name: string): Promise<File> {
    const blob = await fetchReceivableStatementPdf(client, p!.businessId, customerId, range);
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
          title: m.finance_recv_statement_heading(),
          text: m.finance_recv_share_text({ business: p.businessName }),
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
  let emailBusy = $state(false);
  let emailError = $state<string | null>(null);
  async function sendEmail(event?: SubmitEvent) {
    event?.preventDefault();
    if (!p || emailBusy) return;
    emailBusy = true;
    emailError = null;
    try {
      const res = await emailReceivableStatement(client, p.businessId, customerId, {
        ...(emailTo.trim() ? { email: emailTo.trim() } : {}),
        ...(emailNote.trim() ? { message: emailNote.trim() } : {}),
        ...range,
      });
      toast.success(m.finance_recv_toast_emailed({ to: res.sentTo }));
      emailing = false;
      emailNote = '';
    } catch (e) {
      emailError = toPresentedError(e).message;
    } finally {
      emailBusy = false;
    }
  }

  // ── Apply an advance (RX-31b; as a supplier advance, RX-07) ──
  let applying = $state<{ id: string; number: string; amount: string } | null>(null);
  let applyOpen = $state(false);
  let applyBusy = $state(false);
  let applyError = $state<string | null>(null);
  let applyKey = $state(crypto.randomUUID());
  async function apply() {
    if (!p || !applying || applyBusy) return;
    applyBusy = true;
    applyError = null;
    try {
      const res = await applyCustomerReceipt(client, p.businessId, applying.id, {
        idempotencyKey: applyKey,
      });
      await invalidateReceivables(queryClient, p.businessId);
      toast.success(
        m.finance_recv_toast_applied({
          number: res.receipt.receiptNumber,
          left: money(res.receipt.unallocatedAmount),
        }),
      );
      applyOpen = false;
      applying = null;
      applyKey = crypto.randomUUID();
    } catch (e) {
      applyError = toPresentedError(e).message;
      // A refusal is final for this attempt; a lost answer retries the same key.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        applyKey = crypto.randomUUID();
      }
    } finally {
      applyBusy = false;
    }
  }

  let receiveOpen = $state(false);
  const backHref = $derived(p ? `${p.tenant}/receivables` : '');

  // ── Tables ──────────────────────────────────────────────────────────────
  type OpenBill = CustomerReceivableDetail['openInvoices'][number];
  type Advance = CustomerReceivableDetail['advances'][number];
  type StatementRow = {
    id: string;
    date: string | null;
    title: string;
    reference: string | null;
    debit: string | null;
    credit: string | null;
    balance: string;
    strong?: boolean;
  };

  const billColumns: ColumnDef<OpenBill>[] = [
    textColumn<OpenBill>({
      id: 'bill',
      header: m.finance_recv_col_bill(),
      value: (i) => (i.kind === 'opening' ? m.finance_recv_kind_opening() : i.label),
      sub: (i) => m.finance_ui_recv_due_on({ date: formatDateKey(i.dueDate) }),
      primary: true,
      def: { enableSorting: false, size: 260 },
    }),
    textColumn<OpenBill>({
      id: 'age',
      header: m.finance_ui_recv_col_age(),
      value: (i) =>
        i.bucket === 'not_due' ? m.finance_ui_recv_not_due() : ageingBucketLabel(i.bucket),
      def: { enableSorting: false },
    }),
    moneyColumn<OpenBill>({
      id: 'outstanding',
      header: m.finance_recv_col_outstanding(),
      amount: (i) => i.outstanding,
      currency: () => cur,
      tone: (i) => (i.bucket === 'not_due' ? 'default' : 'warning'),
      def: { enableSorting: false },
    }),
  ];
  const billModel = createDataTable<OpenBill>({
    get data() {
      return detail.data?.openInvoices ?? [];
    },
    columns: billColumns,
    getRowId: (i) => i.orderId,
  });
  const billHref = (i: OpenBill) =>
    i.kind === 'opening' ? `${p!.tenant}/books/opening` : `${p!.tenant}/orders/${i.orderId}`;

  const advanceColumns: ColumnDef<Advance>[] = [
    textColumn<Advance>({
      id: 'receipt',
      header: m.finance_recv_col_receipt(),
      value: (a) => a.receiptNumber,
      sub: (a) => formatDateKey(a.receivedOn),
      primary: true,
      def: { enableSorting: false, size: 260 },
    }),
    moneyColumn<Advance>({
      id: 'amount',
      header: m.finance_recv_amount(),
      amount: (a) => a.amount,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    moneyColumn<Advance>({
      id: 'left',
      header: m.finance_recv_col_left(),
      amount: (a) => a.unallocated,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    actionsColumn<Advance>({
      label: (a) => a.receiptNumber,
      actions: (a) => [
        ...(access?.receive && (detail.data?.openInvoices.length ?? 0) > 0
          ? [
              {
                label: m.finance_recv_apply(),
                onSelect: () => {
                  applyError = null;
                  applying = { id: a.receiptId, number: a.receiptNumber, amount: a.unallocated };
                  applyOpen = true;
                },
              },
            ]
          : []),
        {
          label: m.finance_ui_recv_open_receipt(),
          href: `${p!.tenant}/receivables/receipts/${a.receiptId}`,
        },
      ],
    }),
  ];
  const advanceModel = createDataTable<Advance>({
    get data() {
      return detail.data?.advances ?? [];
    },
    columns: advanceColumns,
    getRowId: (a) => a.receiptId,
  });
  const advanceTotal = $derived(
    (detail.data?.advances ?? []).reduce((a, x) => a + Math.round(Number(x.unallocated) * 100), 0),
  );

  const statementData = $derived<StatementRow[]>(
    statement.data
      ? [
          {
            id: 'bf',
            date: null,
            title: m.finance_recv_brought_forward(),
            reference: null,
            debit: null,
            credit: null,
            balance: statement.data.broughtForward,
          },
          ...statement.data.rows.map((row) => ({
            id: row.kind + row.id,
            date: row.date,
            title: statementKindLabel(row.kind),
            reference: row.reference,
            debit: row.debit,
            credit: row.credit,
            balance: row.balance,
          })),
          {
            id: 'closing',
            date: null,
            title: m.finance_recv_closing(),
            reference: null,
            debit: null,
            credit: null,
            balance: statement.data.closing,
            strong: true,
          },
        ]
      : [],
  );
  const statementColumns: ColumnDef<StatementRow>[] = [
    textColumn<StatementRow>({
      id: 'entry',
      header: m.finance_recv_col_ref(),
      value: (row) => row.title,
      sub: (row) =>
        [row.date ? formatDateKey(row.date) : null, row.reference].filter(Boolean).join(' · ') ||
        null,
      primary: true,
      def: { enableSorting: false, size: 300 },
    }),
    moneyColumn<StatementRow>({
      id: 'debit',
      header: m.finance_recv_col_debit(),
      amount: (row) => row.debit,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    moneyColumn<StatementRow>({
      id: 'credit',
      header: m.finance_recv_col_credit(),
      amount: (row) => row.credit,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    {
      id: 'balance',
      header: m.finance_recv_col_balance(),
      enableSorting: false,
      meta: { numeric: true, label: m.finance_recv_col_balance() },
      cell: ({ row }) => renderSnippet(balanceCell, row.original),
    },
  ];
  const statementModel = createDataTable<StatementRow>({
    get data() {
      return statementData;
    },
    columns: statementColumns,
    getRowId: (row) => row.id,
  });
</script>

{#snippet balanceCell(row: StatementRow)}
  {#if isNegative(row.balance)}
    <Cell numeric strong={row.strong} value={balanceText(row.balance)} />
  {:else}
    <Cell amount={row.balance} currency={cur} showZero strong={row.strong} />
  {/if}
{/snippet}

<svelte:head
  ><title>{r?.name ?? m.finance_recv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.finance_recv_title()}
      back={{ href: `${p.tenant}/receivables`, label: m.finance_recv_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.finance_ui_recv_restricted_title()}
      description={m.finance_recv_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={r?.name ?? m.finance_ui_recv_account()}
      back={{ href: backHref, label: m.finance_recv_title() }}
    >
      {#snippet meta()}
        {#if r && detail.data}{m.finance_ui_recv_as_of({
            date: formatDateKey(detail.data.asOf),
          })}{/if}
      {/snippet}
      {#snippet actions()}
        <Button
          variant="outline"
          href={`${p.tenant}/receivables/receipts?customer=${encodeURIComponent(customerId)}`}
          data-customer-receipts>{m.finance_recv_receipts_link()}</Button
        >
        {#if access.setCredit && r}
          <Button variant="outline" onclick={openTerms} data-credit-terms-open
            >{m.finance_ui_recv_edit_terms()}</Button
          >
        {/if}
        {#if access.remind && r && owes}
          <Button variant="outline" onclick={() => (remindOpen = true)} data-remind-open
            ><Icon name="bell" size={16} />{m.finance_dues_remind()}</Button
          >
        {/if}
        {#if access.receive && r && owes}
          <Button onclick={() => (receiveOpen = true)} data-receive-open
            ><Icon name="plus" size={16} />{m.finance_recv_receive()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if detail.isError && !detail.data}
      <ErrorState
        level={2}
        title={m.finance_ui_recv_account_error_title()}
        message={m.finance_ui_recv_account_error()}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
        class="items-start text-left"
      />
    {:else}
      <FactList label={m.finance_ui_recv_facts()} {facts} loading={detail.isPending} skeleton={4} />

      <Section
        title={m.finance_recv_open_heading()}
        count={detail.data?.openInvoices.length ?? null}
      >
        <DataTable
          model={billModel}
          label={m.finance_recv_open_heading()}
          status={detail.isPending ? 'loading' : 'data'}
          rowHref={billHref}
          rowLabel={(i) => i.label}
          stickyFirstColumn
          skeletonRows={3}
          exportFilename={null}
        >
          {#snippet empty()}
            <p class="border-y py-6 text-sm text-muted-foreground">{m.finance_recv_no_open()}</p>
          {/snippet}
        </DataTable>
      </Section>

      {#if (detail.data?.advances.length ?? 0) > 0}
        <Section
          title={m.finance_recv_advances_heading()}
          description={m.finance_recv_advances({
            amount: money((advanceTotal / 100).toFixed(2)),
          })}
        >
          <DataTable
            model={advanceModel}
            label={m.finance_recv_advances_heading()}
            status="data"
            stickyFirstColumn
            exportFilename={null}
          />
          {#snippet footnote()}
            {#if (detail.data?.openInvoices.length ?? 0) === 0}{m.finance_recv_apply_nothing()}{/if}
          {/snippet}
        </Section>
      {/if}
    {/if}

    {#if access.statement}
      <Section
        title={m.finance_recv_statement_heading()}
        description={statement.data?.customer.gstin
          ? m.finance_recv_gstin({ gstin: statement.data.customer.gstin })
          : undefined}
        error={statement.isError && !statement.data
          ? {
              message: m.finance_ui_recv_statement_error(),
              onRetry: () => statement.refetch(),
              retrying: statement.isFetching,
            }
          : null}
      >
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              bind:value={from}
              aria-label={m.finance_recv_from()}
              class="h-11 w-40"
            />
            <Input type="date" bind:value={to} aria-label={m.finance_recv_to()} class="h-11 w-40" />
            {#if statementRows > 0 && r}
              <Button
                variant="outline"
                size="touch"
                loading={pdfBusy}
                onclick={() => downloadPdf(r?.name ?? '')}
                >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
              >
              <Button
                variant="outline"
                size="touch"
                disabled={pdfBusy}
                onclick={() => share(r?.name ?? '')}
                ><Icon name="share" size={16} />{m.inv_pay_share()}</Button
              >
              <Button
                variant="outline"
                size="touch"
                onclick={() => {
                  emailError = null;
                  emailing = true;
                }}><Icon name="mail" size={16} />{m.inv_pay_email()}</Button
              >
            {/if}
          </div>
        {/snippet}
        {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}
        {#if statement.data && statementRows === 0 && isZero(statement.data.broughtForward)}
          <p class="border-y py-6 text-sm text-muted-foreground" data-statement-empty>
            {m.finance_ui_recv_statement_empty()}
          </p>
        {:else}
          <DataTable
            model={statementModel}
            label={m.finance_recv_statement_heading()}
            status={statement.isPending ? 'loading' : 'data'}
            stickyFirstColumn
            skeletonRows={4}
            exportFilename={null}
          />
        {/if}
      </Section>
    {/if}

    {#if access.reminderLog}
      <DuesReminderLog
        {client}
        businessId={p.businessId}
        {customerId}
        due={r?.remindDue ?? false}
      />
    {/if}
  </div>

  {#if access.remind && r}
    <DuesReminderDialog
      bind:open={remindOpen}
      {client}
      businessId={p.businessId}
      customerIds={[customerId]}
    />
  {/if}

  {#if access.setCredit && r}
    <Dialog.Root bind:open={termsOpen}>
      <Dialog.Content class="max-w-lg">
        <Dialog.Header>
          <Dialog.Title>{m.finance_recv_terms_heading()}</Dialog.Title>
          <Dialog.Description>{m.finance_ui_recv_terms_desc({ name: r.name })}</Dialog.Description>
        </Dialog.Header>
        <form class="flex flex-col gap-4" onsubmit={saveTerms} data-credit-terms>
          <Field.Root>
            <Field.Label>{m.finance_recv_col_limit()}</Field.Label>
            <MoneyInput bind:value={limit} currency={r.currency} class="h-12" />
            <Field.Description>{m.finance_recv_limit_hint()}</Field.Description>
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.finance_recv_days_label()}</Field.Label>
            <Input
              type="number"
              inputmode="numeric"
              min={0}
              max={365}
              bind:value={days}
              class="h-12"
            />
            <Field.Description>{m.finance_recv_days_hint()}</Field.Description>
          </Field.Root>
          {#if termsError}<Alert tone="destructive" role="alert">{termsError}</Alert>{/if}
          <Dialog.Footer>
            <Button variant="outline" onclick={() => (termsOpen = false)}
              >{m.common_cancel()}</Button
            >
            <Button type="submit" loading={termsBusy}>{m.finance_recv_save()}</Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  {/if}

  {#if access.statement}
    <Dialog.Root bind:open={emailing}>
      <Dialog.Content class="max-w-lg">
        <Dialog.Header>
          <Dialog.Title>{m.finance_recv_email_title()}</Dialog.Title>
          <Dialog.Description>{m.finance_recv_email_desc()}</Dialog.Description>
        </Dialog.Header>
        <form class="flex flex-col gap-4" onsubmit={sendEmail} novalidate>
          <Field.Root>
            <Field.Label>{m.finance_recv_email_to()}</Field.Label>
            <Input type="email" bind:value={emailTo} autocomplete="off" maxlength={200} />
            <Field.Description>{m.finance_recv_email_to_help()}</Field.Description>
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.finance_recv_email_note()}</Field.Label>
            <Textarea bind:value={emailNote} rows={3} maxlength={500} />
          </Field.Root>
          {#if emailError}<Alert tone="destructive">{emailError}</Alert>{/if}
          <Dialog.Footer>
            <Button variant="outline" onclick={() => (emailing = false)}>{m.common_cancel()}</Button
            >
            <Button type="submit" loading={emailBusy}
              >{#if !emailBusy}<Icon
                  name="mail"
                  size={16}
                />{/if}{m.finance_recv_email_send()}</Button
            >
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  {/if}

  {#if access.receive}
    <ConfirmDialog
      bind:open={applyOpen}
      title={m.finance_recv_apply_title({ number: applying?.number ?? '' })}
      description={m.finance_recv_apply_desc({ amount: money(applying?.amount ?? '0') })}
      confirmLabel={m.finance_recv_apply()}
      busy={applyBusy}
      onConfirm={apply}
      onCancel={() => (applying = null)}
    >
      {#if applyError}<Alert tone="destructive">{applyError}</Alert>{/if}
    </ConfirmDialog>
  {/if}

  {#if access.receive && r}
    <ReceivePaymentDialog
      bind:open={receiveOpen}
      {client}
      businessId={p.businessId}
      customerId={r.customerId}
      customerName={r.name}
      currency={r.currency}
      drawer={access.drawerCash}
      today={detail.data?.asOf}
      onRecorded={(res) => {
        toast.success(m.finance_recv_recorded({ number: res.receipt.receiptNumber }));
        void invalidateReceivables(queryClient, p!.businessId);
      }}
    />
  {/if}
{/if}
