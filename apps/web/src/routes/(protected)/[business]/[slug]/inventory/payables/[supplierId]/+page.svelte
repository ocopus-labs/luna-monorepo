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
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    Dialog,
    Field,
    Icon,
    Input,
    Skeleton,
    StatStrip,
    Table,
    Textarea,
    cn,
    toast,
    type Stat,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    AGEING_BUCKETS,
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
    statementKindLabel,
  } from '$lib/inventory/payables';
  import { saveFile } from '$lib/files/save';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One supplier's payable (RX-07): the balance and how it splits (opening,
   * bills, debit notes, payments), the ageing, what each open bill still
   * owes, advances waiting to be applied, and the statement with its running
   * balance (PDF, share, email). Every figure is the server's.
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
  const balanceText = (v: string) =>
    isNegative(v) ? m.inv_pay_credit_of({ amount: money(absMoney(v)) }) : money(v);
  /** Statement balances: Cr = we owe, Dr = they owe us. */
  const ledgerBalance = (v: string) =>
    isZero(v)
      ? money('0')
      : isNegative(v)
        ? m.inv_pay_dr({ amount: money(absMoney(v)) })
        : m.inv_pay_cr({ amount: money(v) });

  const stats = $derived<Stat[]>(
    detail.data
      ? [
          {
            id: 'balance',
            label: m.inv_pay_col_balance(),
            value: balanceText(detail.data.payable.balance),
          },
          { id: 'overdue', label: m.inv_pay_overdue(), value: money(detail.data.payable.overdue) },
          { id: 'open', label: m.inv_pay_open(), value: money(detail.data.payable.open) },
          { id: 'credit', label: m.inv_pay_credits(), value: money(detail.data.payable.credit) },
        ]
      : [],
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

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.payables}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_pay_forbidden({ business: p.businessName })}
    href={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
    action={m.inv_open_features()}
  />
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <div class="flex flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        href={backHref}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.inv_tab_payables()}</Button
      >
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex flex-col gap-1">
          {#if detail.data}
            <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
              {detail.data.payable.supplier.name}
            </h1>
          {:else}
            <Skeleton class="h-9 w-56" aria-hidden="true" />
          {/if}
          {#if detail.data}
            <p class="text-sm text-muted-foreground tabular-nums">
              {[
                detail.data.payable.supplier.code,
                detail.data.payable.supplier.creditDays != null
                  ? m.inv_pay_credit_days({ days: detail.data.payable.supplier.creditDays })
                  : null,
                detail.data.bankAccountLast4
                  ? m.inv_pay_bank_last4({ last4: detail.data.bankAccountLast4 })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          {/if}
        </div>
        {#if access.recordPayment}
          <Button href={payHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
          >
        {/if}
      </div>
    </div>

    <SectionView
      state={section}
      noun={m.inv_pay_noun_one()}
      featureLabel={m.inv_title()}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-4">
          <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-14" />{/each}
          </div>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex gap-4 py-4">
                <Skeleton class="h-4 w-32" /><Skeleton class="ml-auto h-4 w-20" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10">
          <section class="flex flex-col gap-4" aria-labelledby="sp-summary">
            <h2 id="sp-summary" class="sr-only">{m.inv_pay_totals_heading()}</h2>
            <StatStrip {stats} />
            <dl class="grid gap-x-8 text-sm sm:grid-cols-2 lg:grid-cols-4">
              {#each [[m.inv_pay_opening(), d.payable.opening], [m.inv_pay_billed(), d.payable.billed], [m.inv_pay_returned(), d.payable.returned], [m.inv_pay_paid(), d.payable.paid]] as [label, value] (label)}
                <div class="flex justify-between gap-4 border-b py-2">
                  <dt class="text-muted-foreground">{label}</dt>
                  <dd class="tabular-nums">{money(value)}</dd>
                </div>
              {/each}
            </dl>
            <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-5">
              {#each AGEING_BUCKETS as b (b)}
                <div class="flex flex-col gap-0.5 border-b pb-2">
                  <dt class="text-xs text-muted-foreground">{ageingBucketLabel(b)}</dt>
                  <dd class="tabular-nums">{money(d.payable.ageing[b])}</dd>
                </div>
              {/each}
            </dl>
            <p class="text-xs text-muted-foreground">
              {m.inv_pay_as_of({ date: formatDateKey(d.asOf) })}
            </p>
          </section>

          <section class="flex flex-col gap-4" aria-labelledby="sp-open">
            <h2 id="sp-open" class="text-base font-semibold text-foreground">
              {m.inv_pay_open_items()}
            </h2>
            {#if d.openItems.length === 0}
              <p class="border-y py-8 text-sm text-muted-foreground">{m.inv_pay_nothing_open()}</p>
            {:else}
              <Table.Root caption={m.inv_pay_open_items()}>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>{m.inv_pay_col_document()}</Table.Head>
                    <Table.Head class="max-md:hidden">{m.inv_pay_col_due()}</Table.Head>
                    <Table.Head numeric class="max-lg:hidden">{m.inv_pay_col_total()}</Table.Head>
                    <Table.Head numeric class="max-lg:hidden">{m.inv_pay_returned()}</Table.Head>
                    <Table.Head numeric class="max-lg:hidden">{m.inv_pay_paid()}</Table.Head>
                    <Table.Head numeric>{m.inv_pay_col_outstanding()}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each d.openItems as it (it.billId ?? 'opening')}
                    <Table.Row>
                      <Table.Cell>
                        {#if it.billId}
                          <Button
                            variant="link"
                            href={billHref(it.billId)}
                            class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                            >{it.billNumber} · {it.supplierInvoiceNo}</Button
                          >
                        {:else}
                          <span class="font-medium text-foreground">{m.inv_pay_kind_opening()}</span
                          >
                        {/if}
                        <span class="block text-xs text-muted-foreground md:hidden"
                          >{m.inv_pay_due_on({ date: formatDateKey(it.dueDate) })}</span
                        >
                      </Table.Cell>
                      <Table.Cell class="tabular-nums max-md:hidden">
                        {formatDateKey(it.dueDate)}
                        <Badge
                          tone={it.bucket === 'not_due'
                            ? 'outline'
                            : it.bucket === 'd0_30'
                              ? 'warning'
                              : 'destructive'}
                          class="ml-2">{ageingBucketLabel(it.bucket)}</Badge
                        >
                      </Table.Cell>
                      <Table.Cell numeric class="max-lg:hidden">{money(it.total)}</Table.Cell>
                      <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                        >{money(it.returned)}</Table.Cell
                      >
                      <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                        >{money(it.paid)}</Table.Cell
                      >
                      <Table.Cell numeric class="font-medium">
                        {isNegative(it.outstanding)
                          ? m.inv_pay_credit_of({ amount: money(absMoney(it.outstanding)) })
                          : money(it.outstanding)}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
              <p class="text-xs text-muted-foreground">{m.inv_pay_round_off_note()}</p>
            {/if}
          </section>

          {#if d.advances.length}
            <section class="flex flex-col gap-4" aria-labelledby="sp-adv">
              <h2 id="sp-adv" class="text-base font-semibold text-foreground">
                {m.inv_pay_advances()}
              </h2>
              <Table.Root caption={m.inv_pay_advances()}>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>{m.inv_pay_col_payment()}</Table.Head>
                    <Table.Head class="max-sm:hidden">{m.inv_pay_col_date()}</Table.Head>
                    <Table.Head numeric class="max-sm:hidden">{m.inv_pay_col_amount()}</Table.Head>
                    <Table.Head numeric>{m.inv_pay_col_left()}</Table.Head>
                    {#if access.recordPayment}<Table.Head
                        ><span class="sr-only">{m.inv_pay_apply()}</span></Table.Head
                      >{/if}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each d.advances as a (a.paymentId)}
                    <Table.Row>
                      <Table.Cell class="font-medium tabular-nums">{a.paymentNumber}</Table.Cell>
                      <Table.Cell class="tabular-nums max-sm:hidden"
                        >{formatDateKey(a.paidOn)}</Table.Cell
                      >
                      <Table.Cell numeric class="max-sm:hidden">{money(a.amount)}</Table.Cell>
                      <Table.Cell numeric class="font-medium">{money(a.unallocated)}</Table.Cell>
                      {#if access.recordPayment}
                        <Table.Cell class="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isZero(d.payable.open)}
                            onclick={() => {
                              actionError = null;
                              applying = {
                                id: a.paymentId,
                                number: a.paymentNumber,
                                amount: a.unallocated,
                              };
                              applyOpen = true;
                            }}>{m.inv_pay_apply()}</Button
                          >
                        </Table.Cell>
                      {/if}
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
              {#if isZero(d.payable.open)}
                <p class="text-xs text-muted-foreground">{m.inv_pay_apply_nothing()}</p>
              {/if}
            </section>
          {/if}
        </div>
      {/snippet}
    </SectionView>

    <section class="flex flex-col gap-4" aria-labelledby="sp-statement">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <h2 id="sp-statement" class="text-base font-semibold text-foreground">
          {m.inv_pay_statement()}
        </h2>
        <div class="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="touch"
            loading={pdfBusy}
            disabled={!detail.data}
            onclick={() => downloadPdf(detail.data?.payable.supplier.name ?? '')}
            >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
          >
          <Button
            variant="outline"
            size="touch"
            disabled={pdfBusy || !detail.data}
            onclick={() => share(detail.data?.payable.supplier.name ?? '')}
            ><Icon name="share" size={16} />{m.inv_pay_share()}</Button
          >
          {#if access.recordPayment}
            <Button
              variant="outline"
              size="touch"
              onclick={() => {
                actionError = null;
                emailing = true;
              }}><Icon name="mail" size={16} />{m.inv_pay_email()}</Button
            >
          {/if}
        </div>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <Field.Root class="w-[calc(50%-0.375rem)] sm:w-44">
          <Field.Label>{m.inv_pay_from()}</Field.Label>
          <Input
            type="date"
            value={from}
            max={to || undefined}
            onchange={(e) => setRange('from', e.currentTarget.value)}
          />
        </Field.Root>
        <Field.Root class="w-[calc(50%-0.375rem)] sm:w-44">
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
      <SectionView
        state={stSection}
        noun={m.inv_pay_statement()}
        featureLabel={m.inv_title()}
        onRetry={() => statement.refetch()}
        retrying={statement.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex gap-4 py-3">
                <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40" /><Skeleton
                  class="ml-auto h-4 w-24"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(st)}
          <Table.Root
            caption={m.inv_pay_statement()}
            class={cn(statement.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_pay_col_date()}</Table.Head>
                <Table.Head>{m.inv_pay_col_particulars()}</Table.Head>
                <Table.Head numeric class="max-sm:hidden">{m.inv_pay_col_debit()}</Table.Head>
                <Table.Head numeric class="max-sm:hidden">{m.inv_pay_col_credit()}</Table.Head>
                <Table.Head numeric>{m.inv_pay_col_running()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              <Table.Row>
                <Table.Cell class="tabular-nums">{st.from ? formatDateKey(st.from) : ''}</Table.Cell
                >
                <Table.Cell class="text-muted-foreground">{m.inv_pay_brought_forward()}</Table.Cell>
                <Table.Cell class="max-sm:hidden"></Table.Cell>
                <Table.Cell class="max-sm:hidden"></Table.Cell>
                <Table.Cell numeric>{ledgerBalance(st.broughtForward)}</Table.Cell>
              </Table.Row>
              {#each st.rows as r, i (`${r.kind}-${r.id ?? 'opening'}-${i}`)}
                <Table.Row>
                  <Table.Cell class="tabular-nums">{formatDateKey(r.date)}</Table.Cell>
                  <Table.Cell>
                    <span class="font-medium text-foreground">{statementKindLabel(r.kind)}</span>
                    <span class="block text-xs text-muted-foreground tabular-nums"
                      >{r.reference}</span
                    >
                    <span class="block text-xs tabular-nums sm:hidden">
                      <span class="sr-only"
                        >{isZero(r.debit) ? m.inv_pay_col_credit() : m.inv_pay_col_debit()}</span
                      >
                      {isZero(r.debit) ? `+ ${money(r.credit)}` : `− ${money(r.debit)}`}
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric class="max-sm:hidden"
                    >{isZero(r.debit) ? '' : money(r.debit)}</Table.Cell
                  >
                  <Table.Cell numeric class="max-sm:hidden"
                    >{isZero(r.credit) ? '' : money(r.credit)}</Table.Cell
                  >
                  <Table.Cell numeric>{ledgerBalance(r.balance)}</Table.Cell>
                </Table.Row>
              {/each}
              <Table.Row>
                <Table.Cell></Table.Cell>
                <Table.Cell class="font-medium text-foreground">{m.inv_pay_closing()}</Table.Cell>
                <Table.Cell numeric class="font-medium max-sm:hidden"
                  >{money(st.totalDebit)}</Table.Cell
                >
                <Table.Cell numeric class="font-medium max-sm:hidden"
                  >{money(st.totalCredit)}</Table.Cell
                >
                <Table.Cell numeric class="font-semibold">{ledgerBalance(st.closing)}</Table.Cell>
              </Table.Row>
            </Table.Body>
          </Table.Root>
          <p class="text-xs text-muted-foreground">{m.inv_pay_cr_dr_note()}</p>
        {/snippet}
      </SectionView>
    </section>
  </div>

  {#if access.recordPayment}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={payHref}
        ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
      >
    </div>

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
