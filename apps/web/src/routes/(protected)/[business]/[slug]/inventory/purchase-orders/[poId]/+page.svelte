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
    dateKey,
    type PurchaseOrder,
    type PurchaseOrderLine,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    DataTable,
    Dialog,
    FactList,
    Field,
    Icon,
    Input,
    PageHeader,
    RowActions,
    Section,
    StatusBadge,
    TableSkeleton,
    Textarea,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
    type RowAction,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import TellSupplier from '$lib/inventory/TellSupplier.svelte';
  import { TELL_PARAM, withoutTellParam } from '$lib/inventory/tell-supplier';
  import { goto } from '$app/navigation';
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
  import PoAllocations from '$lib/inventory/PoAllocations.svelte';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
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
  /**
   * CQ-17b: the "Tell the supplier" step, after "Save & send" (`?tell=1`)
   * or "Mark as sent" here, until dismissed.
   */
  let tellDismissed = $state(false);
  let tellAfterSend = $state(false);
  const tellOpen = $derived(
    !tellDismissed && (tellAfterSend || page.url.searchParams.get(TELL_PARAM) === '1'),
  );
  /**
   * Once the step is used or dismissed, drop `?tell=1` from the address
   * (replaced, not pushed) so a reload doesn't open it again; a step still
   * on screen stays (local state).
   */
  function settleTell(dismiss: boolean) {
    if (dismiss) tellDismissed = true;
    else tellAfterSend = true;
    const href = withoutTellParam(page.url);
    if (href) void goto(href, { replaceState: true, noScroll: true, keepFocus: true });
  }
  function openEmail(d: PurchaseOrder) {
    actionError = null;
    emailTo = d.supplier?.email ?? '';
    emailNote = '';
    emailing = true;
  }

  async function pdfFile(d: PurchaseOrder): Promise<File> {
    const blob = await fetchPurchaseOrderPdf(client, p!.businessId, d.id);
    return new File([blob], `${d.orderNumber}.pdf`, { type: 'application/pdf' });
  }
  async function downloadPdf(d: PurchaseOrder) {
    if (pdfBusy) return;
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
    if (pdfBusy) return;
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
      pdfBusy = false;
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

  // ── UI-4c: facts, the lines table and the overflow menu ──
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const short = (v: string | null | undefined) =>
    v ? (moneyText(v, p!.currency)?.short ?? '') : '';
  const exactOf = (v: string | null | undefined) =>
    v ? moneyText(v, p!.currency)?.exact : undefined;
  function facts(d: PurchaseOrder): Fact[] {
    const late = receivable(d) && !!d.expectedDate && d.expectedDate < today;
    const out: Fact[] = [
      { id: 'ordered', label: m.inv_ordered(), value: day(d.orderDate) },
      {
        id: 'expected',
        label: m.inv_expected(),
        value: day(d.expectedDate),
        sub: late ? m.inv_u4_po_late_sub() : null,
        tone: late ? 'warning' : 'default',
      },
    ];
    if (access?.seeCost) {
      out.push({
        id: 'total',
        label: m.inv_order_total(),
        value: short(d.totalAmount) || '—',
        exact: exactOf(d.totalAmount),
        sub:
          d.supplyType && !unregistered(d)
            ? m.inv_u4_po_tax_sub({
                taxable: short(d.taxableAmount),
                kind: d.supplyType === 'inter' ? m.inv_po_inter_state() : m.inv_po_intra_state(),
              })
            : unregistered(d)
              ? m.inv_po_no_gst_unregistered()
              : null,
      });
      if (d.receipts.length)
        out.push({
          id: 'received',
          label: m.inv_received_value(),
          value: short(d.receivedValue),
          exact: exactOf(d.receivedValue),
        });
    } else {
      out.push({ id: 'lines', label: m.inv_lines(), value: String(d.lineCount) });
    }
    return out;
  }
  const poMeta = (d: PurchaseOrder) =>
    [
      d.supplier
        ? d.supplier.status === 'inactive'
          ? m.inv_name_archived({ name: d.supplier.name })
          : d.supplier.name
        : m.inv_no_supplier_yet(),
      d.status !== 'draft' && d.status !== 'cancelled'
        ? m.inv_progress_received({ progress: receivedProgress(d) })
        : null,
      d.source === 'auto_reorder' ? m.inv_auto_reorder() : null,
    ]
      .filter(Boolean)
      .join(' · ');
  /** PDF, WhatsApp, email and (last, destructive) cancel live in the overflow menu. */
  function overflow(d: PurchaseOrder): RowAction[] {
    const items: RowAction[] = [];
    if (shareable(d) && access?.poPdf) {
      items.push({
        label: m.inv_po_download_pdf(),
        icon: 'download',
        onSelect: () => downloadPdf(d),
      });
      items.push({
        label: m.inv_po_share_whatsapp(),
        icon: 'share',
        onSelect: () => shareWhatsApp(d),
      });
    }
    if (shareable(d) && access?.poEmail)
      items.push({
        label: m.inv_po_email_supplier(),
        icon: 'mail',
        onSelect: () => openEmail(d),
      });
    if (cancellable(d) && access?.managePurchasing)
      items.push({
        label: m.inv_cancel_order(),
        icon: 'close',
        variant: 'destructive',
        separatorBefore: items.length > 0,
        onSelect: () => (cancelling = true),
      });
    return items;
  }
  const lineColumns = $derived<ColumnDef<PurchaseOrderLine>[]>([
    textColumn<PurchaseOrderLine>({
      id: 'item',
      header: m.inv_item(),
      primary: true,
      value: (l) => l.description ?? l.name,
      sub: (l) =>
        l.hsnCode || Number(l.gstRate) > 0
          ? po.data && unregistered(po.data)
            ? m.inv_po_line_tax_unregistered({ hsn: l.hsnCode ?? '—' })
            : m.inv_po_line_tax({ hsn: l.hsnCode ?? '—', rate: trimQty(l.gstRate) })
          : null,
      tag: (l) => {
        const st = lineState(l);
        return l.closedShort || (l.closed && st.tone === 'info')
          ? st.label
          : !l.itemActive
            ? m.inv_archived()
            : null;
      },
      def: { size: 280, enableSorting: false },
    }),
    textColumn<PurchaseOrderLine>({
      id: 'ordered',
      header: m.inv_ordered(),
      value: (l) => `${trimQty(l.quantity)} ${poUnit(l)}`,
      sub: (l) => (isPackUnit(l) ? formatQuantity(l.qtyBase, l.baseUnit, l.displayUnit) : null),
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    textColumn<PurchaseOrderLine>({
      id: 'received',
      header: m.inv_po_status_received(),
      value: (l) => formatQuantity(l.receivedBase, l.baseUnit, l.displayUnit),
      sub: (l) =>
        l.closeReason
          ? `${receiveReasonLabel(l.closeReason)}${l.closeNote ? ` · ${l.closeNote}` : ''}`
          : l.variancePct
            ? pctLabel(l.variancePct)
            : null,
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    textColumn<PurchaseOrderLine>({
      id: 'remaining',
      header: m.inv_remaining(),
      value: (l) => (l.closed ? null : formatQuantity(l.remainingBase, l.baseUnit, l.displayUnit)),
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    ...(access?.seeCost
      ? [
          moneyColumn<PurchaseOrderLine>({
            id: 'total',
            header: m.inv_line_total(),
            amount: (l) => l.lineTotal,
            currency: () => p!.currency,
            sub: (l) => m.inv_u4_po_each({ price: money(l.unitPrice), unit: poUnit(l) }),
            def: { enableSorting: false },
          }),
        ]
      : []),
  ]);
  const linesModel = createDataTable<PurchaseOrderLine>({
    get data() {
      return po.data?.lines ?? [];
    },
    get columns() {
      return lineColumns;
    },
    getRowId: (l) => l.id,
  });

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
    if (ok) {
      sending = false;
      tellDismissed = false;
      tellAfterSend = true;
    }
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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_purchase_order()}
      back={{ href: `${p.tenant}/inventory/purchase-orders`, label: m.inv_purchase_orders_back() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_po_forbidden_title()}
      forbiddenBody={m.inv_po_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <SectionView
      state={section}
      noun={m.inv_noun_the_purchase_order()}
      featureLabel={m.inv_title()}
      onRetry={() => po.refetch()}
      retrying={po.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={m.inv_purchase_order()}
            back={{
              href: `${p.tenant}/inventory/purchase-orders`,
              label: m.inv_purchase_orders_back(),
            }}
          />
          <FactList label={m.inv_u4_po_facts()} facts={[]} loading />
          <TableSkeleton
            columns={[
              { label: m.inv_item() },
              { numeric: true },
              { numeric: true },
              { numeric: true },
            ]}
            rows={4}
          />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={d.orderNumber}
            back={{
              href: `${p.tenant}/inventory/purchase-orders`,
              label: m.inv_purchase_orders_back(),
            }}
          >
            {#snippet status()}
              {@const tone = PO_STATUS_TONE[d.status] ?? 'neutral'}
              <StatusBadge
                tone={tone === 'outline' ? 'neutral' : tone}
                label={poStatusLabel(d.status)}
              />
            {/snippet}
            {#snippet meta()}{poMeta(d)}{/snippet}
            {#snippet actions()}
              {#if overflow(d).length}
                <RowActions actions={overflow(d)} label={d.orderNumber} />
              {/if}
              {#if d.status === 'draft' && access.managePurchasing}
                <Button
                  variant="outline"
                  href={`${p.tenant}/inventory/purchase-orders/${d.id}/edit`}
                  ><Icon name="edit" size={16} />{m.common_edit()}</Button
                >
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
                <Button onclick={() => (receiving = true)}
                  ><Icon name="delivery" size={16} />{m.inv_receive_delivery()}</Button
                >
              {/if}
            {/snippet}
          </PageHeader>

          {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
          {#if tellOpen && shareable(d) && (access.poPdf || access.poEmail)}
            <TellSupplier
              number={d.orderNumber}
              supplier={d.supplier?.name ?? null}
              canShare={!!access.poPdf}
              canEmail={!!access.poEmail}
              busy={pdfBusy}
              onWhatsApp={() => {
                settleTell(false);
                void shareWhatsApp(d);
              }}
              onPdf={() => {
                settleTell(false);
                void downloadPdf(d);
              }}
              onEmail={() => {
                settleTell(false);
                openEmail(d);
              }}
              onDone={() => settleTell(true)}
            />
          {/if}
          {#if d.status === 'pending_approval'}
            <Alert tone="warning">
              {access.approvePurchaseOrders ? m.inv_po_pending_owner() : m.inv_po_pending_wait()}
            </Alert>
          {:else if d.status === 'draft' && d.approval.rejectionNote}
            <Alert tone="warning">
              {m.inv_po_sent_back_note({ note: d.approval.rejectionNote })}
            </Alert>
          {/if}

          <FactList label={m.inv_u4_po_facts()} facts={facts(d)} />
          {#if access.seeCost && d.supplyType && !gstTotal(d) && !unregistered(d)}
            <p class="-mt-4 text-xs text-muted-foreground">{m.inv_po_no_gst_lines()}</p>
          {/if}
          {#if d.notes}
            <p class="-mt-2 max-w-2xl text-sm whitespace-pre-line text-muted-foreground">
              {d.notes}
            </p>
          {/if}

          <Section title={m.inv_lines()} count={d.lines.length}>
            <DataTable
              model={linesModel}
              label={m.inv_lines_on({ number: d.orderNumber })}
              stickyFirstColumn
            />
          </Section>

          {#if centralBuying && d.status !== 'cancelled'}
            <PoAllocations
              {client}
              businessId={p.businessId}
              purchaseOrderId={d.id}
              transfersHref={`${p.tenant}/inventory/transfers`}
              canManage={!!access.manageTransfers}
            />
          {/if}

          <Section title={m.inv_receipts()} count={d.receipts.length || undefined}>
            {#if !d.receipts.length}
              <p class="text-sm text-muted-foreground">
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
                              >{/if}{#if Number(rl.damagedQty) > 0}<span class="text-warning-ink">
                                · {m.inv_grn_damaged_count({ qty: trimQty(rl.damagedQty) })}</span
                              >{/if}</span
                          >
                          <span class="flex items-center gap-2">
                            <span class="text-xs text-muted-foreground tabular-nums"
                              >{pctLabel(rl.variancePct)}{rl.reasonCode
                                ? ` · ${receiveReasonLabel(rl.reasonCode)}`
                                : ''}</span
                            >
                            {#if rl.verdict !== 'within'}
                              <Badge tone={VERDICT_TONE[rl.verdict]}
                                >{verdictLabel(rl.verdict)}</Badge
                              >
                            {/if}
                          </span>
                        </li>
                      {/each}
                    </ul>
                  </li>
                {/each}
              </ol>
            {/if}
          </Section>
        </div>

        {#if receivable(d) && access.receive}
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
