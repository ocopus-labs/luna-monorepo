<script lang="ts">
  import {
    ApiError,
    applyCustomerReceipt,
    emailReceivableStatement,
    fetchCustomerReceivable,
    fetchReceivableStatement,
    fetchReceivableStatementPdf,
    formatDateKey,
    formatMoney,
    invalidateReceivables,
    receivableKeys,
    toPresentedError,
    toSectionState,
    updateCustomerCredit,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Dialog,
    Field,
    Icon,
    Input,
    MoneyInput,
    Skeleton,
    StatStrip,
    Table,
    Textarea,
    cn,
    toast,
    type Stat,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import {
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
    sumPaise,
  } from '$lib/inventory/payables';
  import { statementKindLabel } from '$lib/receivables/format';
  import ReceivePaymentDialog from '$lib/receivables/ReceivePaymentDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { saveFile } from '$lib/files/save';
  import type { PageProps } from './$types';

  /**
   * One customer's account (RX-31): balance, credit left, credit terms
   * (MANAGER+ edit), the bills still owed with their ageing, advances, the
   * statement for a period and "Receive payment". Every figure is the
   * server's; the GSTIN on the statement is decrypted by the server only for
   * that response. MANAGER+ and the accountant; STAFF never.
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
  const section = $derived(toSectionState(detail));
  const r = $derived(detail.data?.receivable ?? null);
  const money = (v: string | null | undefined) =>
    v == null || !p ? '—' : formatMoney(v, r?.currency ?? p.currency);
  const balanceText = (v: string) =>
    isNegative(v) ? m.finance_recv_credit_of({ amount: money(absMoney(v)) }) : money(v);
  const stats = $derived<Stat[]>(
    r
      ? [
          { id: 'balance', label: m.finance_recv_col_balance(), value: balanceText(r.balance) },
          { id: 'overdue', label: m.finance_recv_overdue(), value: money(r.overdue) },
          {
            id: 'available',
            label: m.finance_recv_available(),
            value: r.available === null ? m.finance_recv_no_credit() : money(r.available),
          },
        ]
      : [],
  );

  // ── Credit terms ───────────────────────────────────────────────────────
  let limit = $state('');
  let days = $state('0');
  let termsBusy = $state(false);
  let termsError = $state<string | null>(null);
  let seededFor = $state('');
  $effect(() => {
    if (r && seededFor !== r.customerId) {
      seededFor = r.customerId;
      limit = r.creditLimit ?? '';
      days = String(r.creditDays);
    }
  });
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
  const statementSection = $derived(toSectionState(statement));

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
</script>

<svelte:head
  ><title>{r?.name ?? m.finance_recv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_recv_title()}
    body={m.finance_recv_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <Button variant="link" href={backHref} class="h-auto self-start p-0 text-sm"
          ><Icon name="arrow-left" size={16} />{m.finance_recv_title()}</Button
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {#if r}{r.name}{:else}<Skeleton class="h-8 w-48" />{/if}
        </h1>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button
          variant="outline"
          href={`${p.tenant}/receivables/receipts?customer=${encodeURIComponent(customerId)}`}
          data-customer-receipts
          ><Icon name="receipts" size={16} />{m.finance_recv_receipts_link()}</Button
        >
        {#if access.receive && r}
          <Button onclick={() => (receiveOpen = true)} data-receive-open
            ><Icon name="plus" size={16} />{m.finance_recv_receive()}</Button
          >
        {/if}
      </div>
    </header>

    <SectionView
      state={section}
      noun={m.finance_recv_noun()}
      featureLabel={m.finance_recv_title()}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-4">
          <Skeleton class="h-16 w-full" />
          <Skeleton class="h-40 w-full" />
        </div>
      {/snippet}
      {#snippet empty()}
        <p class="text-sm text-muted-foreground">{m.finance_recv_no_open()}</p>
      {/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-8">
          <StatStrip {stats} />

          {#if access.setCredit}
            <section class="flex max-w-2xl flex-col gap-4 border-t pt-6" aria-labelledby="terms">
              <h2 id="terms" class="text-base font-semibold text-foreground">
                {m.finance_recv_terms_heading()}
              </h2>
              <form class="grid gap-4 sm:grid-cols-2" onsubmit={saveTerms} data-credit-terms>
                <Field.Root>
                  <Field.Label>{m.finance_recv_col_limit()}</Field.Label>
                  <MoneyInput bind:value={limit} currency={d.receivable.currency} class="h-12" />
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
                {#if termsError}<Alert tone="destructive" role="alert" class="sm:col-span-2"
                    >{termsError}</Alert
                  >{/if}
                <div class="sm:col-span-2">
                  <Button type="submit" disabled={termsBusy} aria-busy={termsBusy}
                    >{m.finance_recv_save()}</Button
                  >
                </div>
              </form>
            </section>
          {/if}

          <section class="flex flex-col gap-3 border-t pt-6" aria-labelledby="open-bills">
            <h2 id="open-bills" class="text-base font-semibold text-foreground">
              {m.finance_recv_open_heading()}
            </h2>
            {#if d.openInvoices.length === 0}
              <p class="text-sm text-muted-foreground">{m.finance_recv_no_open()}</p>
            {:else}
              <Table.Root caption={m.finance_recv_open_heading()}>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>{m.finance_recv_col_bill()}</Table.Head>
                    <Table.Head>{m.finance_recv_col_due()}</Table.Head>
                    <Table.Head class="max-md:hidden">{m.finance_recv_overdue()}</Table.Head>
                    <Table.Head numeric>{m.finance_recv_col_outstanding()}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each d.openInvoices as inv (inv.orderId)}
                    <Table.Row>
                      <Table.Cell>
                        {#if inv.kind === 'opening'}
                          <!-- RX-45: the opening balance from the old system (no order). -->
                          <span class="font-medium text-foreground"
                            >{m.finance_recv_kind_opening()}</span
                          >
                        {:else}
                          <Button
                            variant="link"
                            href={`${p.tenant}/orders/${inv.orderId}`}
                            class="h-auto min-h-11 p-0 font-medium text-foreground"
                            >{inv.label}</Button
                          >
                        {/if}
                      </Table.Cell>
                      <Table.Cell class="tabular-nums">{formatDateKey(inv.dueDate)}</Table.Cell>
                      <Table.Cell
                        class={cn('max-md:hidden', inv.bucket !== 'not_due' && 'text-destructive')}
                        >{ageingBucketLabel(inv.bucket)}</Table.Cell
                      >
                      <Table.Cell numeric class="font-medium">{money(inv.outstanding)}</Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            {/if}
          </section>

          {#if d.advances.length > 0}
            <section class="flex flex-col gap-3 border-t pt-6" aria-labelledby="cr-advances">
              <h2 id="cr-advances" class="text-base font-semibold text-foreground">
                {m.finance_recv_advances_heading()}
              </h2>
              <p class="text-sm text-muted-foreground">
                {m.finance_recv_advances({
                  amount: money(sumPaise(d.advances.map((a) => a.unallocated))),
                })}
              </p>
              <Table.Root caption={m.finance_recv_advances_heading()}>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>{m.finance_recv_col_receipt()}</Table.Head>
                    <Table.Head class="max-sm:hidden">{m.finance_recv_col_date()}</Table.Head>
                    <Table.Head numeric class="max-sm:hidden">{m.finance_recv_amount()}</Table.Head>
                    <Table.Head numeric>{m.finance_recv_col_left()}</Table.Head>
                    {#if access.receive}<Table.Head
                        ><span class="sr-only">{m.finance_recv_apply()}</span></Table.Head
                      >{/if}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each d.advances as a (a.receiptId)}
                    <Table.Row>
                      <Table.Cell>
                        <Button
                          variant="link"
                          href={`${p.tenant}/receivables/receipts/${a.receiptId}`}
                          class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                          >{a.receiptNumber}</Button
                        >
                      </Table.Cell>
                      <Table.Cell class="tabular-nums max-sm:hidden"
                        >{formatDateKey(a.receivedOn)}</Table.Cell
                      >
                      <Table.Cell numeric class="max-sm:hidden">{money(a.amount)}</Table.Cell>
                      <Table.Cell numeric class="font-medium">{money(a.unallocated)}</Table.Cell>
                      {#if access.receive}
                        <Table.Cell class="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={d.openInvoices.length === 0}
                            onclick={() => {
                              applyError = null;
                              applying = {
                                id: a.receiptId,
                                number: a.receiptNumber,
                                amount: a.unallocated,
                              };
                              applyOpen = true;
                            }}>{m.finance_recv_apply()}</Button
                          >
                        </Table.Cell>
                      {/if}
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
              {#if d.openInvoices.length === 0}
                <p class="text-xs text-muted-foreground">{m.finance_recv_apply_nothing()}</p>
              {/if}
            </section>
          {/if}
        </div>
      {/snippet}
    </SectionView>

    {#if access.statement}
      <section class="flex flex-col gap-4 border-t pt-6" aria-labelledby="statement">
        <div class="flex flex-wrap items-end justify-between gap-3">
          <h2 id="statement" class="text-base font-semibold text-foreground">
            {m.finance_recv_statement_heading()}
          </h2>
          <div class="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="touch"
              loading={pdfBusy}
              disabled={!r}
              onclick={() => downloadPdf(r?.name ?? '')}
              >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
            >
            <Button
              variant="outline"
              size="touch"
              disabled={pdfBusy || !r}
              onclick={() => share(r?.name ?? '')}
              ><Icon name="share" size={16} />{m.inv_pay_share()}</Button
            >
            <Button
              variant="outline"
              size="touch"
              disabled={!r}
              onclick={() => {
                emailError = null;
                emailing = true;
              }}><Icon name="mail" size={16} />{m.inv_pay_email()}</Button
            >
          </div>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          <Field.Root class="w-44">
            <Field.Label>{m.finance_recv_from()}</Field.Label>
            <Input type="date" bind:value={from} class="h-11" />
          </Field.Root>
          <Field.Root class="w-44">
            <Field.Label>{m.finance_recv_to()}</Field.Label>
            <Input type="date" bind:value={to} class="h-11" />
          </Field.Root>
        </div>
        {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}
        <SectionView
          state={statementSection}
          noun={m.finance_recv_statement_heading()}
          featureLabel={m.finance_recv_title()}
          onRetry={() => statement.refetch()}
          retrying={statement.isFetching}
        >
          {#snippet loading()}
            <div class="divide-y border-y">
              {#each [0, 1, 2] as i (i)}
                <div class="flex gap-4 py-3">
                  <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40" /><Skeleton
                    class="ml-auto h-4 w-20"
                  />
                </div>
              {/each}
            </div>
          {/snippet}
          {#snippet empty()}
            <p class="text-sm text-muted-foreground">{m.finance_recv_no_rows()}</p>
          {/snippet}
          {#snippet data(st)}
            {#if st.customer.gstin}
              <p class="text-sm text-muted-foreground tabular-nums" data-statement-gstin>
                {m.finance_recv_gstin({ gstin: st.customer.gstin })}
              </p>
            {/if}
            <Table.Root caption={m.finance_recv_statement_heading()}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.finance_recv_col_date()}</Table.Head>
                  <Table.Head>{m.finance_recv_col_ref()}</Table.Head>
                  <Table.Head numeric>{m.finance_recv_col_debit()}</Table.Head>
                  <Table.Head numeric>{m.finance_recv_col_credit()}</Table.Head>
                  <Table.Head numeric>{m.finance_recv_col_balance()}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                <Table.Row>
                  <Table.Cell colspan={4} class="text-muted-foreground"
                    >{m.finance_recv_brought_forward()}</Table.Cell
                  >
                  <Table.Cell numeric>{money(st.broughtForward)}</Table.Cell>
                </Table.Row>
                {#each st.rows as row (row.kind + row.id)}
                  <Table.Row>
                    <Table.Cell class="tabular-nums">{formatDateKey(row.date)}</Table.Cell>
                    <Table.Cell>
                      <span class="block text-foreground">{statementKindLabel(row.kind)}</span>
                      <span class="block text-xs text-muted-foreground">{row.reference}</span>
                    </Table.Cell>
                    <Table.Cell numeric>{isZero(row.debit) ? '' : money(row.debit)}</Table.Cell>
                    <Table.Cell numeric>{isZero(row.credit) ? '' : money(row.credit)}</Table.Cell>
                    <Table.Cell numeric class="font-medium">{balanceText(row.balance)}</Table.Cell>
                  </Table.Row>
                {:else}
                  <Table.Row>
                    <Table.Cell colspan={5} class="text-muted-foreground"
                      >{m.finance_recv_no_rows()}</Table.Cell
                    >
                  </Table.Row>
                {/each}
                <Table.Row>
                  <Table.Cell colspan={4} class="font-medium">{m.finance_recv_closing()}</Table.Cell
                  >
                  <Table.Cell numeric class="font-semibold">{balanceText(st.closing)}</Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          {/snippet}
        </SectionView>
      </section>
    {/if}
  </div>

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
