<script lang="ts">
  import {
    approvePurchaseOrder,
    cancelPurchaseOrder,
    emailPurchaseOrder,
    fetchPurchaseOrder,
    fetchPurchaseOrderPdf,
    rejectPurchaseOrder,
    formatDateKey,
    formatDateTime,
    formatMoney,
    formatQuantity,
    invalidatePurchasing,
    purchasingKeys,
    sendPurchaseOrder,
    toPresentedError,
    toSectionState,
    type PurchaseOrder,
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
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    PO_STATUS_TONE,
    VERDICT_TONE,
    isPackUnit,
    lineState,
    pctLabel,
    poStatusLabel,
    poUnit,
    receiveReasonLabel,
    receivedProgress,
    taxedAsUnregistered,
    trimQty,
    verdictLabel,
  } from '$lib/inventory/purchasing';
  import ReceiveSheet from '$lib/inventory/ReceiveSheet.svelte';
  import PoAllocationSection from '$lib/inventory/PoAllocationSection.svelte';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One purchase order (PRD 09 INV-FR-25..28, inventory-brief §5.7): a
   * document with its lines, what has arrived of each and the receipts that
   * brought it. Once sent, **Receive** is the one primary action. Totals and
   * received value are the server's, for cost roles only.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const poId = $derived(page.params.poId ?? '');
  /** RX-51: a warehouse splits its orders among branches (Stock transfers on). */
  const centralBuying = $derived(
    data.outcome === 'ok' &&
      data.context?.business.businessKind === 'warehouse' &&
      !!access?.transfers,
  );

  const po = createQuery(() => ({
    queryKey: purchasingKeys.order(p?.businessId ?? '', poId),
    queryFn: () => fetchPurchaseOrder(client, p!.businessId, poId),
    enabled: !!p && !!access?.purchaseOrders && !!poId,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(po, { isEmpty: () => false }));

  let receiving = $state(false);
  let cancelling = $state(false);
  let sending = $state(false);
  let confirmSend = $state(false);
  let sendSupplier = $state('');
  let busy = $state(false);
  let actionError = $state<string | null>(null);

  const receivable = (d: PurchaseOrder) => d.status === 'sent' || d.status === 'partially_received';
  const cancellable = (d: PurchaseOrder) =>
    d.status === 'draft' ||
    d.status === 'pending_approval' ||
    d.status === 'sent' ||
    d.status === 'partially_received';
  /** RX-03: it has gone to the supplier, so it can be shared with them. */
  const shareable = (d: PurchaseOrder) =>
    d.status === 'sent' || d.status === 'partially_received' || d.status === 'received';
  const unregistered = (d: PurchaseOrder) => taxedAsUnregistered(d);
  const gstTotal = (d: PurchaseOrder) =>
    [d.cgstAmount, d.sgstAmount, d.igstAmount].some((v) => v && Number(v) > 0);

  let rejecting = $state(false);
  let rejectReason = $state('');
  let emailing = $state(false);
  let emailTo = $state('');
  let emailNote = $state('');
  let pdfBusy = $state(false);

  async function pdfFile(d: PurchaseOrder): Promise<File> {
    const blob = await fetchPurchaseOrderPdf(client, p!.businessId, d.id);
    return new File([blob], `${d.orderNumber}.pdf`, { type: 'application/pdf' });
  }
  async function downloadPdf(d: PurchaseOrder) {
    pdfBusy = true;
    actionError = null;
    try {
      const file = await pdfFile(d);
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      pdfBusy = false;
    }
  }
  /**
   * WhatsApp: the device's share sheet with the PDF when it can share files
   * (phones and tablets), else WhatsApp with a message to the supplier's
   * number (attach the downloaded PDF there).
   */
  async function shareWhatsApp(d: PurchaseOrder) {
    pdfBusy = true;
    actionError = null;
    const text = m.inv_po_share_text({ number: d.orderNumber, business: p!.businessName });
    try {
      const file = await pdfFile(d);
      if (typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: d.orderNumber, text });
        return;
      }
      const phone = (d.supplier?.phone ?? '').replace(/\D/g, '');
      const to = phone.length === 10 ? `91${phone}` : phone;
      window.open(`https://wa.me/${to}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
      await downloadPdf(d);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        actionError = toPresentedError(e).message;
      }
    } finally {
      pdfBusy = false;
    }
  }
  const day = (key: string | null) => (key ? formatDateKey(key) : '—');
  /** "Invoice 4471 · 20 Oct 2026" (RX-04). */
  const grnInvoice = (r: PurchaseOrder['receipts'][number]) =>
    r.supplierInvoiceNo && r.supplierInvoiceDate
      ? m.inv_grn_invoice_dated({ number: r.supplierInvoiceNo, date: day(r.supplierInvoiceDate) })
      : r.supplierInvoiceNo
        ? m.inv_grn_invoice({ number: r.supplierInvoiceNo })
        : m.inv_grn_invoice_dated({ number: '—', date: day(r.supplierInvoiceDate) });
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const money = (v: string | null | undefined) => (v ? formatMoney(v, p!.currency) : '—');

  async function run(fn: () => Promise<unknown>, done: string) {
    busy = true;
    actionError = null;
    try {
      await fn();
      await invalidatePurchasing(queryClient, p!.businessId);
      toast.success(done);
      return true;
    } catch (e) {
      actionError = toPresentedError(e).message;
      await invalidatePurchasing(queryClient, p!.businessId);
      return false;
    } finally {
      busy = false;
    }
  }
  async function send(d: PurchaseOrder) {
    if (!d.supplier && !sendSupplier) {
      sending = true;
      return;
    }
    const ok = await run(
      () => sendPurchaseOrder(client, p!.businessId, d.id, sendSupplier || undefined),
      m.inv_po_toast_sent({ number: d.orderNumber }),
    );
    if (ok) sending = false;
  }
</script>

<svelte:head
  ><title
    >{po.data?.orderNumber ?? m.inv_purchase_order()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseOrders}
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_po_off_body()
        : m.inv_po_forbidden_body({ business: p.businessName })}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/purchase-orders`}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_purchase_orders_back()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_noun_the_purchase_order()}
      featureLabel={m.inv_title()}
      onRetry={() => po.refetch()}
      retrying={po.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <div class="flex flex-col gap-2">
            <Skeleton class="h-9 w-48" /><Skeleton class="h-4 w-72" />
          </div>
          <div class="grid gap-6 sm:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-full" />{/each}
          </div>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-24" /><Skeleton
                  class="h-5 w-20 rounded-full"
                />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            <div class="flex min-w-0 flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-3">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
                >
                  {d.orderNumber}
                </h1>
                <Badge tone={PO_STATUS_TONE[d.status]}>{poStatusLabel(d.status)}</Badge>
                {#if d.source === 'auto_reorder'}<Badge tone="outline">{m.inv_auto_reorder()}</Badge
                  >{/if}
              </div>
              <p class="text-[0.875rem] leading-6 text-muted-foreground">
                {#if d.supplier}
                  <Button
                    variant="link"
                    class="h-auto min-h-11 px-0 text-[0.875rem] text-foreground"
                    href={`${p.tenant}/inventory/suppliers?supplier=${d.supplier.id}`}
                    >{d.supplier.name}</Button
                  >{#if d.supplier.status === 'inactive'}
                    {m.inv_archived_paren()}{/if}
                {:else}
                  {m.inv_no_supplier_yet()}
                {/if}
                {#if d.status !== 'draft' && d.status !== 'cancelled'}
                  · {m.inv_progress_received({ progress: receivedProgress(d) })}
                {/if}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              {#if d.status === 'draft' && access.managePurchasing}
                <Button
                  variant="outline"
                  href={`${p.tenant}/inventory/purchase-orders/${d.id}/edit`}
                  ><Icon name="edit" size={16} />{m.common_edit()}</Button
                >
              {/if}
              {#if cancellable(d) && access.managePurchasing}
                <Button variant="ghost" onclick={() => (cancelling = true)}
                  >{m.inv_cancel_order()}</Button
                >
              {/if}
              {#if d.status === 'draft' && access.managePurchasing}
                <Button
                  disabled={busy}
                  onclick={() => (d.supplier ? (confirmSend = true) : (sending = true))}
                  ><Icon name="check" size={16} />{m.inv_mark_sent()}</Button
                >
              {/if}
              {#if d.status === 'pending_approval' && access.approvePurchaseOrders}
                <Button
                  variant="outline"
                  disabled={busy}
                  onclick={() => {
                    actionError = null;
                    rejecting = true;
                  }}>{m.inv_po_send_back()}</Button
                >
                <Button
                  loading={busy}
                  disabled={busy}
                  onclick={() =>
                    run(
                      () => approvePurchaseOrder(client, p.businessId, d.id),
                      m.inv_po_toast_approved({ number: d.orderNumber }),
                    )}><Icon name="check" size={16} />{m.inv_po_approve_send()}</Button
                >
              {/if}
              {#if receivable(d) && access.receive}
                <Button size="lg" onclick={() => (receiving = true)} class="max-sm:hidden"
                  ><Icon name="delivery" size={20} />{m.inv_receive_delivery()}</Button
                >
              {/if}
            </div>
          </header>

          {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
          {#if d.status === 'pending_approval'}
            <Alert tone="warning">
              {access.approvePurchaseOrders ? m.inv_po_pending_owner() : m.inv_po_pending_wait()}
            </Alert>
          {:else if d.status === 'draft' && d.approval.rejectionNote}
            <Alert tone="warning">
              {m.inv_po_sent_back_note({ note: d.approval.rejectionNote })}
            </Alert>
          {/if}
          {#if shareable(d) && (access.poPdf || access.poEmail)}
            <div class="-mt-4 flex flex-wrap items-center gap-2">
              {#if access.poPdf}
                <Button
                  variant="outline"
                  size="sm"
                  loading={pdfBusy}
                  disabled={pdfBusy}
                  onclick={() => downloadPdf(d)}
                  ><Icon name="download" size={16} />{m.inv_po_download_pdf()}</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  loading={pdfBusy}
                  disabled={pdfBusy}
                  onclick={() => shareWhatsApp(d)}
                  ><Icon name="share" size={16} />{m.inv_po_share_whatsapp()}</Button
                >
              {/if}
              {#if access.poEmail}
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => {
                    actionError = null;
                    emailTo = d.supplier?.email ?? '';
                    emailNote = '';
                    emailing = true;
                  }}><Icon name="mail" size={16} />{m.inv_po_email_supplier()}</Button
                >
              {/if}
            </div>
          {/if}

          <dl class="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-xs text-muted-foreground">{m.inv_ordered()}</dt>
              <dd class="text-sm font-medium text-foreground tabular-nums">{day(d.orderDate)}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-xs text-muted-foreground">{m.inv_expected()}</dt>
              <dd class="text-sm font-medium text-foreground tabular-nums">
                {day(d.expectedDate)}
              </dd>
            </div>
            {#if access.seeCost}
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">{m.inv_order_total()}</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">
                  {money(d.totalAmount)}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">{m.inv_received_value()}</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">
                  {d.receipts.length ? money(d.receivedValue) : '—'}
                </dd>
              </div>
            {:else}
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">{m.inv_lines()}</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">{d.lineCount}</dd>
              </div>
            {/if}
          </dl>
          {#if access.seeCost && d.supplyType}
            <dl class="-mt-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">{m.inv_po_taxable_value()}</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">
                  {money(d.taxableAmount)}
                </dd>
              </div>
              {#if d.supplyType === 'inter'}
                <div class="flex flex-col gap-1">
                  <dt class="text-xs text-muted-foreground">{m.inv_po_igst()}</dt>
                  <dd class="text-sm font-medium text-foreground tabular-nums">
                    {money(d.igstAmount)}
                  </dd>
                </div>
              {:else}
                <div class="flex flex-col gap-1">
                  <dt class="text-xs text-muted-foreground">{m.inv_po_cgst()}</dt>
                  <dd class="text-sm font-medium text-foreground tabular-nums">
                    {money(d.cgstAmount)}
                  </dd>
                </div>
                <div class="flex flex-col gap-1">
                  <dt class="text-xs text-muted-foreground">{m.inv_po_sgst()}</dt>
                  <dd class="text-sm font-medium text-foreground tabular-nums">
                    {money(d.sgstAmount)}
                  </dd>
                </div>
              {/if}
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">{m.inv_po_tax_kind()}</dt>
                <dd class="text-sm font-medium text-foreground">
                  {unregistered(d)
                    ? m.inv_po_no_gst_unregistered()
                    : d.supplyType === 'inter'
                      ? m.inv_po_inter_state()
                      : m.inv_po_intra_state()}
                </dd>
              </div>
            </dl>
            {#if !gstTotal(d) && !unregistered(d)}
              <p class="-mt-6 text-xs text-muted-foreground">{m.inv_po_no_gst_lines()}</p>
            {/if}
          {/if}
          {#if d.notes}
            <p class="-mt-4 max-w-2xl text-sm whitespace-pre-line text-muted-foreground">
              {d.notes}
            </p>
          {/if}

          <section aria-labelledby="lines-h" class="flex flex-col gap-3">
            <h2 id="lines-h" class="text-base font-semibold text-foreground">{m.inv_lines()}</h2>
            <div class="overflow-x-auto max-md:hidden">
              <table class="w-full border-collapse text-[0.875rem]">
                <caption class="sr-only">{m.inv_lines_on({ number: d.orderNumber })}</caption>
                <thead>
                  <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                    <th scope="col" class="py-2 pr-3 font-medium">{m.inv_item()}</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium">{m.inv_ordered()}</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium"
                      >{m.inv_po_status_received()}</th
                    >
                    <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                      >{m.inv_remaining()}</th
                    >
                    {#if access.seeCost}
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >{m.inv_price()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium"
                        >{m.inv_line_total()}</th
                      >
                    {/if}
                    <th scope="col" class="py-2 font-medium">{m.inv_state()}</th>
                  </tr>
                </thead>
                <tbody class="divide-y">
                  {#each d.lines as l (l.id)}
                    {@const st = lineState(l)}
                    <tr>
                      <td class="py-3 pr-3">
                        <span class="font-medium text-foreground">{l.description ?? l.name}</span>
                        {#if !l.itemActive}<span class="text-xs text-muted-foreground">
                            · {m.inv_archived_lower()}</span
                          >{/if}
                        {#if l.hsnCode || Number(l.gstRate) > 0}
                          <span class="block text-xs text-muted-foreground tabular-nums"
                            >{unregistered(d)
                              ? m.inv_po_line_tax_unregistered({ hsn: l.hsnCode ?? '—' })
                              : m.inv_po_line_tax({
                                  hsn: l.hsnCode ?? '—',
                                  rate: trimQty(l.gstRate),
                                })}</span
                          >
                        {/if}
                      </td>
                      <td class="py-3 pr-3 text-right whitespace-nowrap tabular-nums">
                        <span class="text-foreground">{trimQty(l.quantity)} {poUnit(l)}</span>
                        {#if isPackUnit(l)}
                          <span class="block text-xs text-muted-foreground"
                            >{formatQuantity(l.qtyBase, l.baseUnit, l.displayUnit)}</span
                          >
                        {/if}
                      </td>
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-foreground tabular-nums"
                      >
                        {formatQuantity(l.receivedBase, l.baseUnit, l.displayUnit)}
                        {#if l.variancePct}
                          <span class="block text-xs text-muted-foreground"
                            >{pctLabel(l.variancePct)}</span
                          >
                        {/if}
                      </td>
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                      >
                        {l.closed
                          ? '—'
                          : formatQuantity(l.remainingBase, l.baseUnit, l.displayUnit)}
                      </td>
                      {#if access.seeCost}
                        <td
                          class="py-3 pr-3 text-right whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                          >{money(l.unitPrice)} / {poUnit(l)}</td
                        >
                        <td
                          class="py-3 pr-3 text-right whitespace-nowrap text-foreground tabular-nums"
                          >{money(l.lineTotal)}</td
                        >
                      {/if}
                      <td class="py-3">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {#if l.closeReason}
                          <span class="mt-1 block text-xs text-muted-foreground"
                            >{receiveReasonLabel(l.closeReason)}{l.closeNote
                              ? ` · ${l.closeNote}`
                              : ''}</span
                          >
                        {/if}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <ul
              class="divide-y border-y md:hidden"
              aria-label={m.inv_lines_on({ number: d.orderNumber })}
            >
              {#each d.lines as l (l.id)}
                {@const st = lineState(l)}
                <li class="flex items-start justify-between gap-3 py-3">
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{l.description ?? l.name}</span
                    >
                    <span class="text-xs text-muted-foreground tabular-nums">
                      {m.inv_po_line_received_of({
                        received: formatQuantity(l.receivedBase, l.baseUnit, l.displayUnit),
                        ordered: trimQty(l.quantity),
                        unit: poUnit(l),
                      })}{access.seeCost && l.lineTotal ? ` · ${money(l.lineTotal)}` : ''}
                    </span>
                    {#if l.closeReason}
                      <span class="text-xs text-muted-foreground"
                        >{receiveReasonLabel(l.closeReason)}</span
                      >
                    {/if}
                  </span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </li>
              {/each}
            </ul>
          </section>

          {#if centralBuying && d.status !== 'cancelled'}
            <PoAllocationSection
              {client}
              businessId={p.businessId}
              purchaseOrderId={d.id}
              transfersHref={`${p.tenant}/inventory/transfers`}
              canManage={!!access.manageTransfers}
            />
          {/if}

          <section aria-labelledby="receipts-h" class="flex flex-col gap-3">
            <h2 id="receipts-h" class="text-base font-semibold text-foreground">
              {m.inv_receipts()}
            </h2>
            {#if !d.receipts.length}
              <p class="border-y py-6 text-sm text-muted-foreground">
                {d.status === 'draft'
                  ? m.inv_receipts_draft()
                  : d.status === 'cancelled'
                    ? m.inv_receipts_cancelled()
                    : m.inv_receipts_none()}
              </p>
            {:else}
              <ol class="divide-y border-y">
                {#each d.receipts as r (r.id)}
                  <li class="flex flex-col gap-3 py-4">
                    <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span class="text-sm font-medium text-foreground">
                        {#if access.goodsReceipts}
                          <Button
                            variant="link"
                            class="h-auto min-h-11 p-0 font-medium tabular-nums"
                            href={`${p.tenant}/inventory/goods-received/${r.id}`}
                            >{r.grnNumber}</Button
                          >
                        {:else}
                          <span class="tabular-nums">{r.grnNumber}</span>
                        {/if}
                        · {when(r.receivedAt)} · {r.receivedBy}</span
                      >
                      {#if access.seeCost && r.landedValue}
                        <span class="text-sm text-foreground tabular-nums"
                          >{money(r.landedValue)}</span
                        >
                      {/if}
                    </div>
                    {#if r.supplierInvoiceNo || r.supplierInvoiceDate}
                      <p class="text-sm text-muted-foreground tabular-nums">
                        {grnInvoice(r)}
                      </p>
                    {/if}
                    {#if access.seeCost && r.landedValue && r.value && r.landedValue !== r.value}
                      <p class="text-sm text-muted-foreground tabular-nums">
                        {m.inv_grn_landed_breakdown({
                          goods: money(r.value),
                          charges: m.inv_grn_charges_split({
                            freight: money(r.freightAmount),
                            other: money(r.otherCharges),
                          }),
                        })}
                      </p>
                    {/if}
                    {#if r.note}<p class="text-sm text-muted-foreground">{r.note}</p>{/if}
                    <ul class="flex flex-col gap-2">
                      {#each r.lines as rl (rl.id)}
                        {@const line = d.lines.find((x) => x.id === rl.purchaseOrderItemId)}
                        <li
                          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm"
                        >
                          <span class="min-w-0 text-foreground tabular-nums"
                            >{rl.name} · {trimQty(rl.qty)}
                            {line ? poUnit(line) : rl.unit}
                            {#if access.seeCost && rl.unitCost}<span class="text-muted-foreground">
                                {m.inv_at_price({ amount: money(rl.unitCost) })}</span
                              >{/if}{#if Number(rl.damagedQty) > 0}<span
                                class="text-warning-soft-foreground"
                              >
                                · {m.inv_grn_damaged_count({ qty: trimQty(rl.damagedQty) })}</span
                              >{/if}</span
                          >
                          <span class="flex items-center gap-2">
                            <span class="text-xs text-muted-foreground tabular-nums"
                              >{pctLabel(rl.variancePct)}{rl.reasonCode
                                ? ` · ${receiveReasonLabel(rl.reasonCode)}`
                                : ''}</span
                            >
                            <Badge tone={VERDICT_TONE[rl.verdict]}>{verdictLabel(rl.verdict)}</Badge
                            >
                          </span>
                        </li>
                      {/each}
                    </ul>
                  </li>
                {/each}
              </ol>
            {/if}
          </section>
        </div>

        {#if receivable(d) && access.receive}
          <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
            <Button class="w-full" size="touch" onclick={() => (receiving = true)}
              ><Icon name="delivery" size={16} />{m.inv_receive_delivery()}</Button
            >
          </div>
          <ReceiveSheet bind:open={receiving} po={d} page={p} {access} {client} />
        {/if}

        <ConfirmDialog
          bind:open={cancelling}
          title={m.inv_po_cancel_title({ number: d.orderNumber })}
          description={d.status === 'partially_received'
            ? m.inv_po_cancel_desc_partial()
            : m.inv_po_cancel_desc()}
          confirmLabel={m.inv_cancel_order()}
          cancelLabel={m.inv_keep_it()}
          tone="destructive"
          {busy}
          onConfirm={async () => {
            if (
              await run(
                () => cancelPurchaseOrder(client, p.businessId, d.id),
                m.inv_po_toast_cancelled({ number: d.orderNumber }),
              )
            )
              cancelling = false;
          }}
        />

        <ConfirmDialog
          bind:open={confirmSend}
          title={m.inv_po_mark_sent_title({ number: d.orderNumber })}
          description={m.inv_po_mark_sent_desc()}
          confirmLabel={m.inv_mark_sent()}
          {busy}
          onConfirm={async () => {
            await send(d);
            confirmSend = false;
          }}
        />

        <Dialog.Root bind:open={rejecting}>
          <Dialog.Content class="max-w-lg">
            <Dialog.Header>
              <Dialog.Title>{m.inv_po_send_back_title({ number: d.orderNumber })}</Dialog.Title>
              <Dialog.Description>{m.inv_po_send_back_desc()}</Dialog.Description>
            </Dialog.Header>
            <Field.Root required>
              <Field.Label>{m.inv_po_send_back_reason()}</Field.Label>
              <Textarea bind:value={rejectReason} rows={3} maxlength={500} />
            </Field.Root>
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            <Dialog.Footer>
              <Button variant="outline" onclick={() => (rejecting = false)}
                >{m.common_cancel()}</Button
              >
              <Button
                disabled={!rejectReason.trim() || busy}
                onclick={async () => {
                  if (
                    await run(
                      () => rejectPurchaseOrder(client, p.businessId, d.id, rejectReason.trim()),
                      m.inv_po_toast_sent_back({ number: d.orderNumber }),
                    )
                  ) {
                    rejecting = false;
                    rejectReason = '';
                  }
                }}>{m.inv_po_send_back()}</Button
              >
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>

        <Dialog.Root bind:open={emailing}>
          <Dialog.Content class="max-w-lg">
            <Dialog.Header>
              <Dialog.Title>{m.inv_po_email_title({ number: d.orderNumber })}</Dialog.Title>
              <Dialog.Description>{m.inv_po_email_desc()}</Dialog.Description>
            </Dialog.Header>
            <Field.Root required>
              <Field.Label>{m.inv_po_email_to()}</Field.Label>
              <Input type="email" bind:value={emailTo} autocomplete="email" maxlength={254} />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.inv_po_email_note()}</Field.Label>
              <Textarea bind:value={emailNote} rows={3} maxlength={500} />
            </Field.Root>
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            <Dialog.Footer>
              <Button variant="outline" onclick={() => (emailing = false)}
                >{m.common_cancel()}</Button
              >
              <Button
                disabled={!emailTo.trim() || busy}
                onclick={async () => {
                  if (
                    await run(
                      () =>
                        emailPurchaseOrder(client, p.businessId, d.id, {
                          to: emailTo.trim(),
                          ...(emailNote.trim() ? { message: emailNote.trim() } : {}),
                        }),
                      m.inv_po_toast_emailed({ number: d.orderNumber }),
                    )
                  )
                    emailing = false;
                }}><Icon name="mail" size={16} />{m.inv_po_email_send()}</Button
              >
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>

        <Dialog.Root bind:open={sending}>
          <Dialog.Content class="max-w-lg">
            <Dialog.Header>
              <Dialog.Title>{m.inv_po_who_to()}</Dialog.Title>
              <Dialog.Description
                >{m.inv_po_no_supplier_pick({ number: d.orderNumber })}</Dialog.Description
              >
            </Dialog.Header>
            <Field.Root>
              <Field.Label>{m.inv_supplier()}</Field.Label>
              <SupplierPicker
                bind:value={sendSupplier}
                businessId={p.businessId}
                {client}
                canCreate={access.manageSuppliers}
              />
            </Field.Root>
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            <Dialog.Footer>
              <Button variant="outline" onclick={() => (sending = false)}
                >{m.common_cancel()}</Button
              >
              <Button disabled={!sendSupplier || busy} onclick={() => send(d)}
                >{busy ? m.inv_sending() : m.inv_mark_sent()}</Button
              >
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>
      {/snippet}
    </SectionView>
  </div>
{/if}
