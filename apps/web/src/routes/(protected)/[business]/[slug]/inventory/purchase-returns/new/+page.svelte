<script lang="ts">
  import {
    ApiError,
    createPurchaseReturn,
    fetchInventoryList,
    fetchPurchaseBills,
    fetchReturnableBills,
    formatDateKey,
    formatMoney,
    inventoryKeys,
    invalidatePurchasing,
    previewPurchaseReturn,
    purchasingKeys,
    qtyForWire,
    toMilli,
    toPresentedError,
    toSectionState,
    type CreatePurchaseReturnInput,
    type PurchaseReturnLineInput,
    type PurchaseReturnPreview,
    type ReturnableBillLine,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Combobox,
    Field,
    Icon,
    IconButton,
    Input,
    SegmentedControl,
    Select,
    Skeleton,
    Textarea,
    toast,
    PageHeader,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { trimQty } from '$lib/inventory/purchasing';
  import { PURCHASE_RETURN_REASONS } from '@ocopus/domain/browser';
  import { returnReasonOptions, sumMoney } from '$lib/inventory/returns';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Send goods back to a supplier (RX-06). Against a posted bill (opened
   * from the bill, from a goods receipt, or picked here): how many of each
   * line go back from stock, and of the damaged pieces the bill charged for.
   * Or from stock without a bill: the supplier, the items, and why. The
   * server's preview shows the debit note's value, tax and the input tax
   * reversed as you go, and decides everything again on save.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const grnId = $derived(page.url.searchParams.get('grn') ?? '');
  const fixedBill = $derived(page.url.searchParams.get('bill') ?? '');

  let mode = $state<'bill' | 'stock'>(
    page.url.searchParams.get('mode') === 'stock' ? 'stock' : 'bill',
  );
  let billId = $state(page.url.searchParams.get('bill') ?? '');
  let supplierId = $state('');
  let reasonCode = $state('');
  let note = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state(crypto.randomUUID());

  // ── Against a bill ──
  const postedBills = createQuery(() => ({
    queryKey: purchasingKeys.bills(p?.businessId ?? '', { status: 'posted', limit: 100 }),
    queryFn: () => fetchPurchaseBills(client, p!.businessId, { status: 'posted', limit: 100 }),
    enabled: !!p && !!access?.enterReturn && mode === 'bill' && !grnId && !fixedBill,
  }));
  // UI-4c: with no posted bill to return against, "Against a bill" is a dead
  // end, so a fresh form starts on "From stock" (unless the URL chose a mode).
  let modeChosen = $state(page.url.searchParams.has('mode'));
  $effect(() => {
    if (
      !modeChosen &&
      mode === 'bill' &&
      postedBills.isSuccess &&
      postedBills.data.bills.length === 0
    ) {
      mode = 'stock';
      modeChosen = true;
    }
  });
  const billOptions = $derived(
    (postedBills.data?.bills ?? []).map((b) => ({
      value: b.id,
      label: `${b.billNumber} · ${b.supplier.name} · ${b.supplierInvoiceNo}`,
    })),
  );
  const returnable = createQuery(() => ({
    queryKey: purchasingKeys.returnable(p?.businessId ?? '', grnId ? '' : billId, grnId),
    queryFn: () =>
      fetchReturnableBills(client, p!.businessId, grnId ? { receiptId: grnId } : { billId }),
    enabled: !!p && !!access?.enterReturn && mode === 'bill' && (!!grnId || !!billId),
  }));
  // From a GRN: the first posted bill that billed it, until another is picked.
  $effect(() => {
    const bills = returnable.data?.bills ?? [];
    const first = bills[0];
    if (grnId && first && !bills.some((b) => b.billId === billId)) billId = first.billId;
  });
  const bill = $derived(returnable.data?.bills.find((b) => b.billId === billId) ?? null);
  const grnBillOptions = $derived(
    (returnable.data?.bills ?? []).map((b) => ({
      value: b.billId,
      label: `${b.billNumber} · ${b.supplierInvoiceNo}`,
    })),
  );
  const section = $derived(
    toSectionState(returnable, {
      isEmpty: (d) => d.bills.every((b) => b.lines.every((l) => !returnableAny(l))),
    }),
  );
  const returnableAny = (l: ReturnableBillLine) =>
    Number(l.returnableStock) > 0 || Number(l.returnableDamaged) > 0;

  interface BillRow {
    stock: string;
    damaged: string;
  }
  let rows = $state<Record<string, BillRow>>({});
  const EMPTY_ROW: BillRow = { stock: '', damaged: '' };
  const rowOf = (id: string) => rows[id] ?? EMPTY_ROW;
  function setRow(id: string, key: keyof BillRow, v: string) {
    rows[id] = { ...rowOf(id), [key]: v };
  }
  function onBill(v: string) {
    billId = v;
    rows = {};
    preview = null;
  }

  // ── From stock, no bill ──
  let itemSearch = $state('');
  let itemTimer: ReturnType<typeof setTimeout> | undefined;
  function onItemSearch(v: string) {
    clearTimeout(itemTimer);
    itemTimer = setTimeout(() => (itemSearch = v.trim()), 300);
  }
  const items = createQuery(() => ({
    queryKey: inventoryKeys.list(p?.businessId ?? '', { q: itemSearch, limit: 8 }),
    queryFn: () => fetchInventoryList(client, p!.businessId, { q: itemSearch, limit: 8 }),
    enabled: !!p && !!access?.enterReturn && mode === 'stock' && itemSearch.length > 0,
  }));
  interface StockRow {
    id: string;
    name: string;
    unit: string;
    qty: string;
  }
  let stockRows = $state<StockRow[]>([]);
  let itemPick = $state('');
  const itemOptions = $derived(
    (items.data?.items ?? [])
      .filter((it) => it.trackStock && !stockRows.some((r) => r.id === it.id))
      .map((it) => ({ value: it.id, label: it.name })),
  );
  function addById(id: string) {
    const it = items.data?.items.find((x) => x.id === id);
    if (it && !stockRows.some((r) => r.id === it.id)) {
      stockRows.push({ id: it.id, name: it.name, unit: it.displayUnit, qty: '1' });
    }
    itemPick = '';
  }

  // ── The request ──
  const qtyOk = (v: string) => {
    const q = toMilli(v.trim());
    return q !== null && q > 0n;
  };
  const over = (v: string, max: string) => {
    const q = toMilli(v.trim());
    const cap = toMilli(max);
    return q !== null && cap !== null && q > cap;
  };
  const lines = $derived.by<PurchaseReturnLineInput[]>(() => {
    if (mode === 'stock') {
      return stockRows.map((r) => ({
        inventoryItemId: r.id,
        quantity: qtyOk(r.qty) ? qtyForWire(r.qty) : 0,
      }));
    }
    const out: PurchaseReturnLineInput[] = [];
    for (const l of bill?.lines ?? []) {
      const r = rowOf(l.billLineId);
      if (r.stock.trim())
        out.push({
          billLineId: l.billLineId,
          source: 'stock',
          quantity: qtyOk(r.stock) ? qtyForWire(r.stock) : 0,
        });
      if (r.damaged.trim())
        out.push({
          billLineId: l.billLineId,
          source: 'damaged',
          quantity: qtyOk(r.damaged) ? qtyForWire(r.damaged) : 0,
        });
    }
    return out;
  });
  const effectiveSupplier = $derived(mode === 'bill' ? (bill?.supplier.id ?? '') : supplierId);
  const noteRequired = $derived(mode === 'stock' || reasonCode === 'other');
  const rowError = (v: string, max: string): string | null =>
    !v.trim()
      ? null
      : !qtyOk(v)
        ? m.inv_bill_err_qty()
        : over(v, max)
          ? m.inv_ret_err_over({ qty: trimQty(max) })
          : null;
  // What the lines need before the debit note can be priced (the preview).
  const lineProblems = $derived(
    [
      mode === 'bill' && !bill ? m.inv_ret_err_bill() : null,
      mode === 'stock' && !supplierId ? m.inv_grn_err_supplier() : null,
      lines.length ? null : m.inv_ret_err_no_lines(),
      ...(mode === 'bill'
        ? (bill?.lines ?? []).flatMap((l) => [
            rowError(rowOf(l.billLineId).stock, l.returnableStock),
            rowError(rowOf(l.billLineId).damaged, l.returnableDamaged),
          ])
        : stockRows.map((r) => (qtyOk(r.qty) ? null : m.inv_bill_err_qty()))),
    ].filter(Boolean) as string[],
  );
  const problems = $derived(
    [
      ...lineProblems,
      reasonCode ? null : m.inv_ret_err_reason(),
      noteRequired && !note.trim() ? m.err_purchase_return_reason_required() : null,
    ].filter(Boolean) as string[],
  );
  const body = $derived<CreatePurchaseReturnInput>({
    supplierId: effectiveSupplier,
    ...(mode === 'bill' && bill ? { billId: bill.billId } : {}),
    reasonCode: (reasonCode || 'other') as CreatePurchaseReturnInput['reasonCode'],
    ...(note.trim() ? { note: note.trim() } : {}),
    lines,
  });

  // The server's numbers as you type (debounced); never the source of truth.
  let preview = $state<PurchaseReturnPreview | null>(null);
  let previewError = $state<string | null>(null);
  let previewing = $state(false);
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewSeq = 0;
  // Priced as soon as the lines are valid (QA INV-5): the reason and its note
  // don't change the value, so the preview doesn't wait for them.
  $effect(() => {
    const snapshot = JSON.stringify({
      ...body,
      reasonCode: reasonCode || PURCHASE_RETURN_REASONS[0],
    });
    const ready = lineProblems.length === 0;
    const seq = ++previewSeq;
    clearTimeout(previewTimer);
    if (!p || !ready) {
      preview = null;
      previewError = null;
      previewing = false;
      return;
    }
    const businessId = p.businessId;
    previewing = true;
    // Only the latest request may write: a slower earlier one is dropped.
    previewTimer = setTimeout(async () => {
      try {
        const res = await previewPurchaseReturn(client, businessId, JSON.parse(snapshot));
        if (seq === previewSeq) {
          preview = res;
          previewError = null;
        }
      } catch (e) {
        if (seq === previewSeq) {
          preview = null;
          previewError = toPresentedError(e).message;
        }
      } finally {
        if (seq === previewSeq) previewing = false;
      }
    }, 400);
    return () => clearTimeout(previewTimer);
  });
  $effect(() => () => clearTimeout(itemTimer));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy || !p || problems.length) return;
    busy = true;
    try {
      const res = await createPurchaseReturn(client, p.businessId, {
        ...body,
        idempotencyKey: attemptKey,
      });
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(m.inv_ret_toast_saved({ number: res.purchaseReturn.debitNoteNumber }));
      await goto(`${p.tenant}/inventory/purchase-returns/${res.purchaseReturn.id}`);
    } catch (e) {
      error = toPresentedError(e).message;
      if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
        attemptKey = crypto.randomUUID();
      }
    } finally {
      busy = false;
    }
  }
  const backHref = $derived(p ? `${p.tenant}/inventory/purchase-returns` : '');
</script>

<svelte:head
  ><title>{m.inv_ret_new_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.enterReturn}
  <InventoryGate
    page={p}
    reason={access.reason === 'plan' || access.reason === 'feature_disabled'
      ? access.reason
      : 'role'}
    feature="purchasing"
    owner={access.canEnableFeature}
    forbiddenTitle={m.inv_u4_editor_forbidden_title()}
    forbiddenBody={m.inv_ret_forbidden({ business: p.businessName })}
  />
{:else}
  <form class="flex flex-col gap-10 pb-8" onsubmit={submit} novalidate>
    <PageHeader
      title={m.inv_ret_new_title()}
      description={m.inv_ret_new_lead()}
      back={{ href: backHref, label: m.inv_tab_returns() }}
    />

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="ret-source">
      <h2 id="ret-source" class="sr-only">{m.inv_ret_source_heading()}</h2>
      {#if !grnId && !fixedBill}
        <Field.Root>
          <Field.Label>{m.inv_ret_mode()}</Field.Label>
          <SegmentedControl
            value={mode}
            options={[
              { value: 'bill', label: m.inv_ret_mode_bill() },
              { value: 'stock', label: m.inv_ret_mode_stock() },
            ]}
            onValueChange={(v) => {
              mode = v as 'bill' | 'stock';
              preview = null;
            }}
            aria-label={m.inv_ret_mode()}
            size="touch"
          />
        </Field.Root>
      {/if}
      {#if mode === 'bill'}
        {#if grnId}
          {#if grnBillOptions.length > 1}
            <Field.Root>
              <Field.Label>{m.inv_ret_bill()}</Field.Label>
              <Select bind:value={() => billId, onBill} options={grnBillOptions} />
            </Field.Root>
          {/if}
        {:else if !fixedBill}
          <Field.Root invalid={touched && !bill} required>
            <Field.Label>{m.inv_ret_bill()}</Field.Label>
            <Select
              bind:value={() => billId, onBill}
              options={billOptions}
              placeholder={m.inv_ret_pick_bill()}
            />
            <Field.Description>{m.inv_ret_bill_help()}</Field.Description>
            <Field.Error message={touched && !bill ? m.inv_ret_err_bill() : undefined} />
          </Field.Root>
        {/if}
        {#if bill}
          <p class="text-sm text-muted-foreground tabular-nums">
            {m.inv_ret_bill_line({
              bill: bill.billNumber,
              supplier: bill.supplier.name,
              invoice: bill.supplierInvoiceNo,
              date: formatDateKey(bill.supplierInvoiceDate),
            })}
          </p>
        {/if}
      {:else}
        <Field.Root invalid={touched && !supplierId} required>
          <Field.Label>{m.inv_supplier()}</Field.Label>
          <SupplierPicker
            bind:value={supplierId}
            businessId={p.businessId}
            {client}
            canCreate={false}
          />
          <Field.Error message={touched && !supplierId ? m.inv_grn_err_supplier() : undefined} />
        </Field.Root>
      {/if}
    </section>

    {#if mode === 'bill' && (billId || grnId)}
      <section class="flex flex-col gap-4" aria-labelledby="ret-lines">
        <h2 id="ret-lines" class="text-base font-semibold text-foreground">
          {m.inv_ret_what_goes_back()}
        </h2>
        <SectionView
          state={section}
          noun={m.inv_ret_noun_lines()}
          featureLabel={m.inv_title()}
          onRetry={() => returnable.refetch()}
          retrying={returnable.isFetching}
        >
          {#snippet loading()}
            <div class="divide-y border-y">
              {#each [0, 1, 2] as i (i)}
                <div class="flex flex-col gap-2 py-4">
                  <Skeleton class="h-4 w-48" />
                  <div class="flex gap-3">
                    <Skeleton class="h-12 w-40" /><Skeleton class="h-12 w-40" />
                  </div>
                </div>
              {/each}
            </div>
          {/snippet}
          {#snippet empty()}
            {#if grnId && !returnable.data?.bills.length}
              <div class="flex flex-col items-start gap-3 border-y py-8">
                <p class="text-sm text-muted-foreground">{m.inv_ret_grn_not_billed()}</p>
                <Button
                  variant="outline"
                  size="touch"
                  onclick={() => {
                    mode = 'stock';
                    preview = null;
                  }}>{m.inv_ret_mode_stock()}</Button
                >
              </div>
            {:else}
              <p class="border-y py-8 text-sm text-muted-foreground">{m.inv_ret_nothing_left()}</p>
            {/if}
          {/snippet}
          {#snippet data()}
            <ul class="divide-y border-y">
              {#each bill?.lines ?? [] as l (l.billLineId)}
                {@const r = rowOf(l.billLineId)}
                {#if returnableAny(l)}
                  {@const stockErr = touched ? rowError(r.stock, l.returnableStock) : null}
                  {@const damagedErr = touched ? rowError(r.damaged, l.returnableDamaged) : null}
                  <li class="flex flex-col gap-3 py-4">
                    <div class="flex flex-col gap-0.5">
                      <span class="font-medium text-foreground">{l.description}</span>
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{m.inv_ret_line_hint({
                          grn: l.grnNumber,
                          qty: trimQty(l.qty),
                          unit: l.unit ?? '',
                          price: formatMoney(l.unitPrice, p.currency),
                          returned: trimQty(l.returnedQty),
                        })}</span
                      >
                    </div>
                    <div class="grid grid-cols-2 gap-3 md:max-w-xl">
                      {#if Number(l.returnableStock) > 0}
                        <Field.Root invalid={!!stockErr}>
                          <Field.Label>{m.inv_ret_from_stock()}</Field.Label>
                          <Input
                            bind:value={() => r.stock, (v) => setRow(l.billLineId, 'stock', v)}
                            inputmode="decimal"
                            autocomplete="off"
                            placeholder="0"
                            class="h-12 tabular-nums"
                          />
                          <Field.Description
                            >{m.inv_ret_up_to({
                              qty: trimQty(l.returnableStock),
                            })}</Field.Description
                          >
                          <Field.Error message={stockErr ?? undefined} />
                        </Field.Root>
                      {/if}
                      {#if Number(l.returnableDamaged) > 0}
                        <Field.Root invalid={!!damagedErr}>
                          <Field.Label>{m.inv_ret_damaged()}</Field.Label>
                          <Input
                            bind:value={() => r.damaged, (v) => setRow(l.billLineId, 'damaged', v)}
                            inputmode="decimal"
                            autocomplete="off"
                            placeholder="0"
                            class="h-12 tabular-nums"
                          />
                          <Field.Description
                            >{m.inv_ret_damaged_help({
                              qty: trimQty(l.returnableDamaged),
                            })}</Field.Description
                          >
                          <Field.Error message={damagedErr ?? undefined} />
                        </Field.Root>
                      {/if}
                    </div>
                  </li>
                {/if}
              {/each}
            </ul>
          {/snippet}
        </SectionView>
      </section>
    {:else if mode === 'stock'}
      <section class="flex max-w-2xl flex-col gap-4" aria-labelledby="ret-items">
        <h2 id="ret-items" class="text-base font-semibold text-foreground">
          {m.inv_ret_what_goes_back()}
        </h2>
        <Field.Root>
          <Field.Label>{m.inv_ret_find_item()}</Field.Label>
          <Combobox
            options={itemOptions}
            bind:value={itemPick}
            placeholder={m.inv_po_search_items()}
            emptyText={items.isError
              ? m.inv_search_error()
              : items.isFetching
                ? m.inv_searching()
                : itemSearch
                  ? m.inv_nothing_called({ q: itemSearch })
                  : m.inv_ret_no_items()}
            onSearch={(q) => onItemSearch(q)}
            onValueChange={(v) => v && addById(v)}
            class="max-w-xl"
          />
          <Field.Description>{m.inv_ret_stock_hint()}</Field.Description>
        </Field.Root>
        {#if stockRows.length}
          <ul class="divide-y border-y">
            {#each stockRows as r, i (r.id)}
              {@const err = touched && !qtyOk(r.qty) ? m.inv_bill_err_qty() : null}
              <li class="flex items-start gap-3 py-3">
                <Field.Root class="flex-1" invalid={!!err}>
                  <Field.Label>{m.inv_ret_qty_of({ name: r.name, unit: r.unit })}</Field.Label>
                  <Input
                    bind:value={r.qty}
                    inputmode="decimal"
                    autocomplete="off"
                    class="h-12 tabular-nums"
                  />
                  <Field.Error message={err ?? undefined} />
                </Field.Root>
                <IconButton
                  icon="trash"
                  label={m.inv_ret_remove_item({ name: r.name })}
                  variant="ghost"
                  size="touch"
                  class="mt-7"
                  onclick={() => stockRows.splice(i, 1)}
                />
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="ret-why">
      <h2 id="ret-why" class="text-base font-semibold text-foreground">{m.inv_ret_why()}</h2>
      <Field.Root invalid={touched && !reasonCode} required>
        <Field.Label>{m.inv_ret_col_reason()}</Field.Label>
        <Select
          bind:value={reasonCode}
          options={returnReasonOptions()}
          placeholder={m.inv_ret_pick_reason()}
        />
        <Field.Error message={touched && !reasonCode ? m.inv_ret_err_reason() : undefined} />
      </Field.Root>
      <Field.Root invalid={touched && noteRequired && !note.trim()} required={noteRequired}>
        <Field.Label>{m.inv_ret_note()}</Field.Label>
        <Textarea bind:value={note} rows={2} maxlength={500} />
        <Field.Error
          message={touched && noteRequired && !note.trim()
            ? m.err_purchase_return_reason_required()
            : undefined}
        />
      </Field.Root>
    </section>

    <section class="flex max-w-2xl flex-col gap-3" aria-labelledby="ret-totals">
      <h2 id="ret-totals" class="text-base font-semibold text-foreground">{m.inv_ret_totals()}</h2>
      <p class="sr-only" role="status" aria-busy={previewing}>
        {preview
          ? m.inv_ret_total_live({ total: formatMoney(preview.totalAmount, p.currency) })
          : (previewError ?? '')}
      </p>
      {#if preview}
        <dl class="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          <div class="flex justify-between gap-4 border-b py-2">
            <dt class="text-muted-foreground">{m.inv_bill_taxable()}</dt>
            <dd class="tabular-nums">{formatMoney(preview.taxableAmount, p.currency)}</dd>
          </div>
          {#if preview.supplyType}
            <div class="flex justify-between gap-4 border-b py-2">
              <dt class="text-muted-foreground">
                {preview.supplyType === 'inter' ? m.inv_bill_igst() : m.inv_bill_cgst_sgst()}
              </dt>
              <dd class="tabular-nums">
                {preview.supplyType === 'inter'
                  ? formatMoney(preview.igstAmount, p.currency)
                  : `${formatMoney(preview.cgstAmount, p.currency)} + ${formatMoney(preview.sgstAmount, p.currency)}`}
              </dd>
            </div>
            <div class="flex justify-between gap-4 border-b py-2">
              <dt class="text-muted-foreground">{m.inv_ret_itc_reversed()}</dt>
              <dd class="tabular-nums">
                {formatMoney(
                  sumMoney(
                    preview.itcReversalCgst,
                    preview.itcReversalSgst,
                    preview.itcReversalIgst,
                  ),
                  p.currency,
                )}
              </dd>
            </div>
          {/if}
          <div class="flex justify-between gap-4 border-b py-2">
            <dt class="text-muted-foreground">{m.inv_ret_stock_value()}</dt>
            <dd class="tabular-nums">{formatMoney(preview.stockValue, p.currency)}</dd>
          </div>
          <div class="flex justify-between gap-4 py-2 sm:col-span-2">
            <dt class="font-medium text-foreground">{m.inv_ret_col_total()}</dt>
            <dd class="text-lg font-semibold tabular-nums">
              {formatMoney(preview.totalAmount, p.currency)}
            </dd>
          </div>
        </dl>
        {#if !preview.supplyType}
          <p class="text-sm text-muted-foreground">{m.inv_ret_no_gst()}</p>
        {/if}
      {:else if previewError}
        <p class="text-sm text-muted-foreground">{previewError}</p>
      {:else}
        <p class="text-sm text-muted-foreground">{m.inv_ret_totals_empty()}</p>
      {/if}
    </section>

    <div
      class="sticky bottom-[var(--shell-bottom-inset,0px)] z-20 -mx-1 flex flex-col gap-3 border-t bg-background/95 px-1 py-3.5 backdrop-blur supports-[backdrop-filter]:bg-background/80"
    >
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      {#if touched && problems.length}
        <p class="text-sm font-medium text-destructive" role="alert">{problems[0]}</p>
      {/if}
      <div class="flex gap-2">
        <Button type="submit" size="touch" loading={busy} class="max-sm:flex-1">
          {#if !busy}<Icon name="receipts" size={16} />{/if}{m.inv_ret_save()}
        </Button>
        <Button variant="outline" size="touch" href={backHref}>{m.common_cancel()}</Button>
      </div>
    </div>
  </form>
{/if}
