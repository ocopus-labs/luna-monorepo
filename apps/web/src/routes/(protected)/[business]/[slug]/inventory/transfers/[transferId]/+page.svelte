<script lang="ts">
  import {
    approveTransfer,
    cancelTransfer,
    dispatchTransfer,
    fetchTransfer,
    fetchTransferChallan,
    fetchTransferTaxDoc,
    issueTransferCreditNote,
    formatDateKey,
    formatDateTime,
    formatMoney,
    invalidateTransfers,
    qtyForWire,
    toMilli,
    toPresentedError,
    toSectionState,
    transferKeys,
    type DispatchTransferInput,
    type StockTransfer,
    type TransferUnreadyLine,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    ActivityList,
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    Dialog,
    Field,
    Icon,
    Input,
    Skeleton,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { STOCK_TRANSFER_NOTE_MAX } from '@ocopus/domain/browser';
  import { saveFile } from '$lib/files/save';
  import { inventoryPage } from '$lib/inventory/access';
  import TransferReceive from '$lib/inventory/TransferReceive.svelte';
  import ReceivedTagsButton from '$lib/labels/ReceivedTagsButton.svelte';
  import {
    counterparty,
    discrepancyLabel,
    dispatchPrefill,
    lineDiscrepancies,
    outletKindLabel,
    qtyWithUnit,
    receivedLabelLines,
    transferActions,
    transferStatusLabel,
    transferStatusTone,
    transferTimeline,
    unplaceableLinesOf,
    unplaceableText,
  } from '$lib/inventory/transfers';
  import {
    attemptScope,
    clearAttempt,
    readAttempt,
    runAttempt,
    type TransferAction,
  } from '$lib/inventory/transfer-attempt';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One transfer (RX-10): who sends to whom, its status and challan, the
   * lines (asked, sent, received, damaged, short/excess; values at cost for
   * cost roles), the next step this side may take (approve / dispatch /
   * cancel at the source, receive by scan at the destination), the
   * delivery challan PDF, and its timeline. Each write runs under one
   * idempotency key per attempt (kept across a reload until answered).
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.transferId ?? '');

  const query = createQuery(() => ({
    queryKey: transferKeys.detail(p?.businessId ?? '', id),
    queryFn: () => fetchTransfer(client, p!.businessId, id),
    enabled: !!p && !!access?.transfers && !!id,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(query));
  const t = $derived(query.data);
  const can = $derived(t ? transferActions(t, !!access?.manageTransfers) : null);
  const when = (iso: string | null) => (iso ? formatDateTime(iso, { timeZone: p?.timezone }) : '—');
  const money = (v: string | null) => (v && p ? formatMoney(v, p.currency) : '—');

  let busy = $state<TransferAction | 'challan' | 'invoice' | 'credit_pdf' | null>(null);
  let actionError = $state<string | null>(null);
  let cancelOpen = $state(false);
  let cancelReason = $state('');
  let dispatchOpen = $state(false);
  let dispatchQty = $state<Record<string, string>>({});
  // CQ-24: lines the destination can't place (a refused dispatch), and whether "send anyway" may go.
  let unplaceable = $state<TransferUnreadyLine[]>([]);
  let unplaceableCanCreate = $state(false);
  // RX-11: an HSN code typed for a line whose product has none (invoice transfers).
  let dispatchHsn = $state<Record<string, string>>({});
  const HSN = /^(\d{4}|\d{6}|\d{8})$/;
  const needsHsn = (l: { hsnCode: string | null }) => t?.documentKind === 'invoice' && !l.hsnCode;

  // A stale unresolved attempt for a step this transfer has already passed is dropped.
  $effect(() => {
    if (!t || !p) return;
    const done: TransferAction[] = [];
    if (t.status !== 'requested') done.push('approve');
    if (t.dispatchedAt || t.status === 'cancelled') done.push('dispatch');
    if (t.status === 'cancelled' || t.dispatchedAt) done.push('cancel');
    for (const a of done) {
      const scope = attemptScope(p.businessId, a, t.id);
      if (readAttempt(scope)) clearAttempt(scope);
    }
  });

  async function act<B>(
    action: TransferAction,
    build: (key: string) => B,
    send: (body: B) => Promise<{ transfer: StockTransfer; idempotentReplay?: boolean }>,
    done: string,
    /** Shows a refusal itself (true) instead of the error line. */
    onRefused?: (error: unknown) => boolean,
  ): Promise<boolean> {
    if (!p || !t || busy) return false;
    busy = action;
    actionError = null;
    const outcome = await runAttempt(attemptScope(p.businessId, action, t.id), build, send);
    busy = null;
    if (outcome.ok) {
      queryClient.setQueryData(transferKeys.detail(p.businessId, t.id), outcome.result.transfer);
      await invalidateTransfers(queryClient, p.businessId);
      toast.success(outcome.result.idempotentReplay ? m.inv_tr_toast_replay() : done);
      return true;
    }
    if (outcome.kind === 'went-through') {
      await invalidateTransfers(queryClient, p.businessId);
      toast.success(m.inv_tr_toast_went_through());
      return true;
    }
    if (outcome.kind !== 'unknown' && onRefused?.(outcome.error)) return false;
    actionError =
      outcome.kind === 'unknown' ? m.inv_tr_err_unknown() : toPresentedError(outcome.error).message;
    return false;
  }

  const approve = () =>
    act(
      'approve',
      (key) => key,
      (key) => approveTransfer(client, p!.businessId, t!.id, key),
      m.inv_tr_toast_approved(),
    );

  async function cancel() {
    const reason = cancelReason.trim();
    if (
      await act(
        'cancel',
        (key) => ({ idempotencyKey: key, ...(reason ? { reason } : {}) }),
        (body) => cancelTransfer(client, p!.businessId, t!.id, body),
        m.inv_tr_toast_cancelled(),
      )
    ) {
      cancelOpen = false;
      cancelReason = '';
    }
  }

  function openDispatch() {
    if (!t) return;
    actionError = null;
    // CQ-24: never start above what the source holds.
    dispatchQty = Object.fromEntries(t.lines.map((l) => [l.id, dispatchPrefill(l)]));
    unplaceable = [];
    unplaceableCanCreate = false;
    dispatchOpen = true;
  }
  const dispatchProblem = (lineId: string, max: string): string | null => {
    const v = (dispatchQty[lineId] ?? '').trim();
    const milli = toMilli(v);
    if (!v || milli === null || milli < 0n) return m.inv_err_enter_quantity();
    if (Number(v) > Number(max)) return m.inv_tr_err_over_requested();
    return null;
  };
  const hsnProblem = (l: { id: string; hsnCode: string | null }): string | null => {
    if (!needsHsn(l) || Number(dispatchQty[l.id] ?? 0) === 0) return null;
    return HSN.test((dispatchHsn[l.id] ?? '').trim()) ? null : m.inv_tr_err_hsn();
  };
  const dispatchInvalid = $derived(
    !!t &&
      (t.lines.some((l) => dispatchProblem(l.id, l.qtyRequested) || hsnProblem(l)) ||
        t.lines.every((l) => Number(dispatchQty[l.id] ?? 0) === 0)),
  );

  async function dispatch(createAtDestination = false) {
    if (!t || dispatchInvalid) return;
    const changed =
      t.lines.some((l) => Number(dispatchQty[l.id]) !== Number(l.qtyRequested)) ||
      t.lines.some((l) => needsHsn(l));
    const ok = await act(
      'dispatch',
      (key): DispatchTransferInput => ({
        idempotencyKey: key,
        ...(createAtDestination ? { createAtDestination: true } : {}),
        ...(changed
          ? {
              lines: t!.lines.map((l) => ({
                lineId: l.id,
                qty: qtyForWire(dispatchQty[l.id]!),
                ...(needsHsn(l) && dispatchHsn[l.id]?.trim()
                  ? { hsnCode: dispatchHsn[l.id]!.trim() }
                  : {}),
              })),
            }
          : {}),
      }),
      (body) => dispatchTransfer(client, p!.businessId, t!.id, body),
      m.inv_tr_toast_dispatched(),
      (e) => {
        const presented = toPresentedError(e);
        if (presented.code !== 'TRANSFER_DEST_UNPLACEABLE') return false;
        unplaceable = unplaceableLinesOf(presented.details);
        unplaceableCanCreate = !!(presented.details as { canCreate?: unknown } | undefined)
          ?.canCreate;
        return true;
      },
    );
    if (ok) dispatchOpen = false;
  }

  async function challan() {
    if (!p || !t) return;
    busy = 'challan';
    actionError = null;
    try {
      const blob = await fetchTransferChallan(client, p.businessId, t.id);
      await saveFile(blob, `${(t.challanNumber ?? 'challan').replace(/[^\w.-]+/g, '-')}.pdf`);
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      busy = null;
    }
  }

  /** RX-11: the tax invoice or its credit note, saved as a PDF. */
  async function taxDoc(kind: 'invoice' | 'credit_note') {
    if (!p || !t?.invoice) return;
    busy = kind === 'invoice' ? 'invoice' : 'credit_pdf';
    actionError = null;
    try {
      const blob = await fetchTransferTaxDoc(client, p.businessId, t.id, kind);
      const number = kind === 'invoice' ? t.invoice.number : t.invoice.creditNote.number;
      await saveFile(blob, `${(number ?? kind).replace(/[^\w.-]+/g, '-')}.pdf`);
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      busy = null;
    }
  }

  const issueCreditNote = () =>
    act(
      'credit_note',
      (key) => key,
      (key) => issueTransferCreditNote(client, p!.businessId, t!.id, key),
      m.inv_tr_toast_credit_note(),
    );

  const timeline = $derived(
    t
      ? transferTimeline(t).map((s) => ({
          id: s.id,
          at: s.at,
          time: when(s.at),
          text: s.text,
          detail: s.detail ?? null,
          emphasis: s.emphasis,
        }))
      : [],
  );
  const showValues = $derived(!!access?.seeCost && !!t?.dispatchedAt);
</script>

<svelte:head
  ><title
    >{t?.invoice?.number ?? t?.challanNumber ?? m.inv_tr_detail_title()} · {m.inv_tab_transfers()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.transfers}
  <StateNotice
    icon={access.transfersReason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.transfersReason === 'feature_disabled'
      ? m.inv_tr_off_title()
      : m.inv_tr_forbidden_title()}
    body={access.transfersReason === 'feature_disabled'
      ? m.inv_tr_off_body()
      : m.inv_tr_forbidden_body({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/transfers`}
      class="-ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_tab_transfers()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_tr_noun()}
      featureLabel={m.inv_title()}
      featureHref={null}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-4">
          <Skeleton class="h-9 w-72" /><Skeleton class="h-4 w-56" />
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-16" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}
        <p class="text-sm text-muted-foreground">{m.err_transfer_not_found()}</p>
      {/snippet}
      {#snippet data(tr)}
        {@const other = counterparty(tr)}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            <div class="flex min-w-0 flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
                >
                  {tr.side === 'source'
                    ? m.inv_tr_to({ outlet: other.name })
                    : m.inv_tr_from({ outlet: other.name })}
                </h1>
                <Badge tone={transferStatusTone(tr.status)} data-transfer-status={tr.status}
                  >{transferStatusLabel(tr.status)}</Badge
                >
              </div>
              <p class="text-sm text-muted-foreground">
                {m.inv_tr_route({ from: tr.from.name, to: tr.to.name })}{other.kind === 'warehouse'
                  ? ` · ${outletKindLabel(other.kind)}`
                  : ''}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              {#if can?.approve}
                <Button size="touch" loading={busy === 'approve'} onclick={() => void approve()}
                  ><Icon name="check" size={16} />{m.inv_tr_approve()}</Button
                >
              {/if}
              {#if can?.dispatch}
                <Button size="touch" onclick={openDispatch} data-transfer-dispatch
                  ><Icon name="delivery" size={16} />{m.inv_tr_dispatch()}</Button
                >
              {/if}
              {#if tr.challanNumber && access.transferChallan}
                <Button
                  variant="outline"
                  size="touch"
                  loading={busy === 'challan'}
                  onclick={() => void challan()}
                  data-transfer-challan
                  ><Icon name="printer" size={16} />{m.inv_tr_challan_pdf()}</Button
                >
              {/if}
              {#if tr.invoice && access.transferInvoice}
                <Button
                  variant="outline"
                  size="touch"
                  loading={busy === 'invoice'}
                  onclick={() => void taxDoc('invoice')}
                  data-transfer-invoice
                  ><Icon name="printer" size={16} />{m.inv_tr_invoice_pdf()}</Button
                >
                {#if tr.invoice.creditNote.number}
                  <Button
                    variant="outline"
                    size="touch"
                    loading={busy === 'credit_pdf'}
                    onclick={() => void taxDoc('credit_note')}
                    data-transfer-credit-note-pdf
                    ><Icon name="printer" size={16} />{m.inv_tr_credit_note_pdf()}</Button
                  >
                {/if}
              {/if}
              {#if tr.side === 'source' && tr.invoice?.creditNote.due && !tr.invoice.creditNote.number && access.issueTransferCreditNote}
                <Button
                  size="touch"
                  loading={busy === 'credit_note'}
                  onclick={() => void issueCreditNote()}
                  data-transfer-issue-credit-note>{m.inv_tr_issue_credit_note()}</Button
                >
              {/if}
              {#if tr.side === 'destination' && receivedLabelLines(tr).length}
                <!-- RX-14: tags for what arrived undamaged (damaged is kept apart). -->
                <ReceivedTagsButton
                  businessId={p.businessId}
                  timezone={p.timezone}
                  subject={tr.challanNumber ?? m.inv_tr_detail_title()}
                  lines={receivedLabelLines(tr)}
                />
              {/if}
              {#if can?.cancel}
                <Button
                  variant="destructive-ghost"
                  size="touch"
                  onclick={() => {
                    actionError = null;
                    cancelOpen = true;
                  }}>{m.inv_tr_cancel()}</Button
                >
              {/if}
            </div>
          </header>

          {#if actionError}<Alert tone="destructive" class="max-w-2xl">{actionError}</Alert>{/if}

          <dl class="grid max-w-3xl grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-4">
            {#if tr.invoice}
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_col_invoice()}</dt>
                <dd class="font-medium text-foreground tabular-nums" data-transfer-invoice-number>
                  {tr.invoice.number}
                </dd>
              </div>
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_invoice_date()}</dt>
                <dd class="text-foreground tabular-nums">{formatDateKey(tr.invoice.date)}</dd>
              </div>
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_gstins()}</dt>
                <dd class="text-foreground tabular-nums">
                  {tr.invoice.sellerGstin} → {tr.invoice.buyerGstin}
                </dd>
              </div>
            {:else}
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_col_challan()}</dt>
                <dd class="font-medium text-foreground tabular-nums" data-transfer-challan-number>
                  {tr.challanNumber ?? '—'}
                </dd>
              </div>
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_challan_date()}</dt>
                <dd class="text-foreground tabular-nums">
                  {tr.challanDate ? formatDateKey(tr.challanDate) : '—'}
                </dd>
              </div>
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_gstin()}</dt>
                <dd class="text-foreground tabular-nums">{tr.gstin ?? '—'}</dd>
              </div>
            {/if}
            {#if showValues}
              <div class="flex flex-col gap-0.5">
                <dt class="text-muted-foreground">{m.inv_tr_value_sent()}</dt>
                <dd class="font-medium text-foreground tabular-nums">{money(tr.valueSent)}</dd>
              </div>
            {/if}
          </dl>

          {#if tr.invoice}
            {@const inv = tr.invoice}
            <section
              class="flex max-w-3xl flex-col gap-4"
              aria-labelledby="tr-invoice-h"
              data-transfer-invoice-section
            >
              <div class="flex flex-col gap-1">
                <h2 id="tr-invoice-h" class="text-base font-semibold text-foreground">
                  {m.inv_tr_invoice_title()}
                </h2>
                <p class="text-sm text-muted-foreground">
                  {inv.supplyType === 'inter'
                    ? m.inv_tr_invoice_lead_inter()
                    : m.inv_tr_invoice_lead_intra()}
                  {inv.valuation === 'cost_plus_10'
                    ? m.inv_tr_valuation_cost_plus_10()
                    : m.inv_tr_valuation_wac()}
                </p>
              </div>
              {#if access.seeCost && inv.total !== null}
                <dl class="grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-4">
                  <div class="flex flex-col gap-0.5">
                    <dt class="text-muted-foreground">{m.inv_tr_taxable()}</dt>
                    <dd class="text-foreground tabular-nums">{money(inv.taxableValue)}</dd>
                  </div>
                  {#if inv.supplyType === 'inter'}
                    <div class="flex flex-col gap-0.5">
                      <dt class="text-muted-foreground">{m.inv_tr_igst()}</dt>
                      <dd class="text-foreground tabular-nums" data-transfer-igst>
                        {money(inv.igst)}
                      </dd>
                    </div>
                  {:else}
                    <div class="flex flex-col gap-0.5">
                      <dt class="text-muted-foreground">{m.inv_tr_cgst()}</dt>
                      <dd class="text-foreground tabular-nums">{money(inv.cgst)}</dd>
                    </div>
                    <div class="flex flex-col gap-0.5">
                      <dt class="text-muted-foreground">{m.inv_tr_sgst()}</dt>
                      <dd class="text-foreground tabular-nums">{money(inv.sgst)}</dd>
                    </div>
                  {/if}
                  <div class="flex flex-col gap-0.5">
                    <dt class="text-muted-foreground">{m.inv_tr_invoice_total()}</dt>
                    <dd class="font-medium text-foreground tabular-nums">{money(inv.total)}</dd>
                  </div>
                  {#if inv.creditNote.due}
                    <div class="flex flex-col gap-0.5">
                      <dt class="text-muted-foreground">{m.inv_tr_credit_note_value()}</dt>
                      <dd class="text-foreground tabular-nums">{money(inv.creditNote.total)}</dd>
                    </div>
                  {/if}
                </dl>
              {/if}
              {#if inv.creditNote.due}
                <p class="text-sm text-foreground" data-transfer-credit-note>
                  {inv.creditNote.number
                    ? m.inv_tr_credit_issued({ number: inv.creditNote.number })
                    : m.inv_tr_credit_due()}
                </p>
              {/if}
              {#if inv.itc}
                <div class="flex flex-col gap-0.5 border-t pt-4" data-transfer-itc>
                  <span class="text-sm font-medium text-foreground">{m.inv_tr_itc_title()}</span>
                  <span class="text-sm text-muted-foreground">
                    {inv.itc.bookedAt ? m.inv_tr_itc_booked() : m.inv_tr_itc_waiting()}
                  </span>
                  {#if inv.itc.bookedAt && access.seeCost && inv.itc.total !== null}
                    <span
                      class="text-sm font-medium text-foreground tabular-nums"
                      data-transfer-itc-total>{money(inv.itc.total)}</span
                    >
                  {/if}
                </div>
              {/if}
            </section>
          {/if}

          <section class="flex flex-col gap-3" aria-labelledby="tr-lines-h">
            <h2 id="tr-lines-h" class="text-base font-semibold text-foreground">
              {m.inv_tr_lines()}
            </h2>
            <Table.Root caption={m.inv_tr_lines()} class="max-md:hidden" data-transfer-detail-lines>
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.inv_tr_col_item()}</Table.Head>
                  <Table.Head numeric>{m.inv_tr_col_asked()}</Table.Head>
                  <Table.Head numeric>{m.inv_tr_col_sent()}</Table.Head>
                  <Table.Head numeric>{m.inv_tr_col_received()}</Table.Head>
                  <Table.Head>{m.inv_tr_col_discrepancy()}</Table.Head>
                  {#if showValues}<Table.Head numeric>{m.inv_tr_col_value()}</Table.Head>{/if}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each tr.lines as l (l.id)}
                  <Table.Row data-line-sku={l.sku}>
                    <Table.Cell>
                      <span class="flex flex-col gap-0.5">
                        <span class="font-medium">{l.name}</span>
                        <span class="font-mono text-xs text-muted-foreground"
                          >{l.sku}{l.hsnCode
                            ? ` · ${m.inv_tr_line_hsn({ hsn: l.hsnCode })}`
                            : ''}</span
                        >
                        {#if l.onHand !== null}
                          <span class="text-xs text-muted-foreground tabular-nums" data-line-on-hand
                            >{m.inv_tr_on_hand({ qty: qtyWithUnit(l.onHand, l.baseUnit) })}</span
                          >
                        {/if}
                      </span>
                    </Table.Cell>
                    <Table.Cell numeric>{qtyWithUnit(l.qtyRequested, l.baseUnit)}</Table.Cell>
                    <Table.Cell numeric
                      >{l.qtySent === null ? '—' : qtyWithUnit(l.qtySent, l.baseUnit)}</Table.Cell
                    >
                    <Table.Cell numeric data-line-received
                      >{qtyWithUnit(l.qtyReceived, l.baseUnit)}</Table.Cell
                    >
                    <Table.Cell data-line-discrepancy>
                      {#each lineDiscrepancies(l) as d (d.kind)}
                        <span class="mr-2 inline-flex items-center gap-1 text-sm">
                          <Badge tone={d.kind === 'excess' ? 'info' : 'warning'}
                            >{discrepancyLabel(d.kind)}</Badge
                          >
                          <span class="tabular-nums">{qtyWithUnit(d.qty, l.baseUnit)}</span>
                          {#if showValues && d.value}<span
                              class="text-muted-foreground tabular-nums">· {money(d.value)}</span
                            >{/if}
                        </span>
                      {:else}
                        <span class="text-muted-foreground">—</span>
                      {/each}
                    </Table.Cell>
                    {#if showValues}
                      <Table.Cell numeric>{money(l.valueSent)}</Table.Cell>
                    {/if}
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            <ul class="divide-y border-y md:hidden" aria-label={m.inv_tr_lines()}>
              {#each tr.lines as l (l.id)}
                <li class="flex flex-col gap-1 py-3">
                  <span class="font-medium text-foreground">{l.name}</span>
                  {#if l.onHand !== null}
                    <span class="text-xs text-muted-foreground tabular-nums"
                      >{m.inv_tr_on_hand({ qty: qtyWithUnit(l.onHand, l.baseUnit) })}</span
                    >
                  {/if}
                  <span class="text-xs text-muted-foreground tabular-nums">
                    {m.inv_tr_line_summary({
                      asked: qtyWithUnit(l.qtyRequested, l.baseUnit),
                      sent: l.qtySent === null ? '—' : qtyWithUnit(l.qtySent, l.baseUnit),
                      received: qtyWithUnit(l.qtyReceived, l.baseUnit),
                    })}
                  </span>
                  {#if lineDiscrepancies(l).length}
                    <span class="flex flex-wrap gap-2 text-xs">
                      {#each lineDiscrepancies(l) as d (d.kind)}
                        <Badge tone={d.kind === 'excess' ? 'info' : 'warning'}
                          >{m.inv_tr_discrepancy_qty({
                            label: discrepancyLabel(d.kind),
                            qty: qtyWithUnit(d.qty, l.baseUnit),
                          })}</Badge
                        >
                      {/each}
                    </span>
                  {/if}
                </li>
              {/each}
            </ul>
          </section>

          {#if can?.receive}
            <section class="flex flex-col gap-3" aria-labelledby="tr-receive-h">
              <div class="flex flex-col gap-1">
                <h2 id="tr-receive-h" class="text-base font-semibold text-foreground">
                  {m.inv_tr_receive_title()}
                </h2>
                <p class="text-sm text-muted-foreground">{m.inv_tr_receive_lead()}</p>
              </div>
              <TransferReceive
                {client}
                businessId={p.businessId}
                transfer={tr}
                onReceived={(next) =>
                  queryClient.setQueryData(transferKeys.detail(p.businessId, tr.id), next)}
              />
            </section>
          {/if}

          <section class="flex max-w-2xl flex-col gap-3" aria-labelledby="tr-history-h">
            <h2 id="tr-history-h" class="text-base font-semibold text-foreground">
              {m.inv_tr_history()}
            </h2>
            <ActivityList entries={timeline} initial={8} label={m.inv_tr_history()} />
          </section>
        </div>
      {/snippet}
    </SectionView>
  </div>

  <ConfirmDialog
    bind:open={cancelOpen}
    title={m.inv_tr_cancel_title()}
    description={m.inv_tr_cancel_desc()}
    confirmLabel={m.inv_tr_cancel()}
    cancelLabel={m.inv_tr_keep()}
    tone="destructive"
    busy={busy === 'cancel'}
    onConfirm={() => void cancel()}
  >
    <Field.Root>
      <Field.Label>{m.inv_tr_cancel_reason()}</Field.Label>
      <Textarea bind:value={cancelReason} rows={2} maxlength={STOCK_TRANSFER_NOTE_MAX} />
    </Field.Root>
    {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
  </ConfirmDialog>

  {#if t}
    <Dialog.Root bind:open={dispatchOpen}>
      <Dialog.Content class="max-w-2xl">
        <Dialog.Header>
          <Dialog.Title>{m.inv_tr_dispatch_title()}</Dialog.Title>
          <Dialog.Description
            >{m.inv_tr_dispatch_desc()}{t.documentKind === 'invoice'
              ? ` ${m.inv_tr_dispatch_invoice_note()}`
              : ''}</Dialog.Description
          >
        </Dialog.Header>
        <ul class="flex flex-col divide-y border-y">
          {#each t.lines as l (l.id)}
            {@const problem = dispatchProblem(l.id, l.qtyRequested)}
            <li class="py-3">
              <Field.Root
                orientation="horizontal"
                invalid={!!problem}
                class="items-end justify-between gap-3"
              >
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Field.Label class="font-medium text-foreground">{l.name}</Field.Label>
                  <Field.Description
                    >{m.inv_tr_asked_qty({
                      qty: qtyWithUnit(l.qtyRequested, l.baseUnit),
                    })}{l.onHand !== null
                      ? ` · ${m.inv_tr_on_hand({ qty: qtyWithUnit(l.onHand, l.baseUnit) })}`
                      : ''}</Field.Description
                  >
                  <Field.Error message={problem ?? undefined} />
                </div>
                <Input
                  bind:value={
                    () => dispatchQty[l.id] ?? '',
                    (v) => (dispatchQty = { ...dispatchQty, [l.id]: v })
                  }
                  inputmode="decimal"
                  autocomplete="off"
                  class="h-12 w-28 tabular-nums"
                />
              </Field.Root>
              {#if needsHsn(l)}
                {@const hp = hsnProblem(l)}
                <Field.Root invalid={!!hp} class="mt-3 max-w-xs">
                  <Field.Label>{m.inv_tr_dispatch_hsn()}</Field.Label>
                  <Input
                    bind:value={
                      () => dispatchHsn[l.id] ?? '',
                      (v) => (dispatchHsn = { ...dispatchHsn, [l.id]: v })
                    }
                    inputmode="numeric"
                    autocomplete="off"
                    class="tabular-nums"
                  />
                  <Field.Error message={hp ?? undefined} />
                </Field.Root>
              {/if}
            </li>
          {/each}
        </ul>
        {#if unplaceable.length}
          <Alert tone="warning">
            <div class="flex flex-col gap-2" data-transfer-unplaceable>
              <p class="font-medium">{m.inv_tr_unplaceable_title({ outlet: t.to.name })}</p>
              <ul class="flex flex-col gap-1">
                {#each unplaceable as u (u.lineId)}
                  <li>
                    <span class="font-medium">{u.name}</span>
                    <span class="font-mono text-xs"> {u.sku}</span>
                    <span class="block text-sm">{unplaceableText(u.reason)}</span>
                  </li>
                {/each}
              </ul>
            </div>
          </Alert>
        {/if}
        {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (dispatchOpen = false)}
            >{m.common_cancel()}</Button
          >
          {#if unplaceable.length && unplaceableCanCreate}
            <Button
              variant="secondary"
              loading={busy === 'dispatch'}
              disabled={dispatchInvalid}
              onclick={() => void dispatch(true)}
              data-transfer-send-anyway>{m.inv_tr_send_anyway()}</Button
            >
          {/if}
          <Button
            loading={busy === 'dispatch'}
            disabled={dispatchInvalid}
            onclick={() => void dispatch()}
            data-transfer-dispatch-confirm>{m.inv_tr_dispatch_confirm()}</Button
          >
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/if}
{/if}
