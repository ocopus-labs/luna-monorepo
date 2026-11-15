<script lang="ts">
  import {
    ApiError,
    createPurchaseBill,
    dateKey,
    fetchBillableReceipts,
    formatDateKey,
    formatDateTime,
    formatMoney,
    invalidatePurchasing,
    isPrice,
    previewPurchaseBill,
    priceForWire,
    purchasingKeys,
    qtyForWire,
    toMilli,
    toPresentedError,
    toSectionState,
    type BillableReceipt,
    type CreatePurchaseBillInput,
    type PurchaseBillLineInput,
    type PurchaseBillPreview,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    Field,
    Icon,
    Input,
    MoneyInput,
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
  import {
    MATCH_TONE,
    billGstOptions,
    itcReasonLabel,
    itcReasonOptions,
    matchLabel,
  } from '$lib/inventory/bills';
  import { priceInput, trimQty } from '$lib/inventory/purchasing';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Enter a supplier's bill (RX-05): pick the supplier, tick what the
   * invoice bills from its goods receipts (one or several GRNs, all or part
   * of a line, the receipt's freight and other charges), and type the
   * invoice's prices and rates. The server's preview shows the 3-way match,
   * the GST heads and the input tax as you go; it decides everything again
   * on save. A bill out of tolerance is saved held for an owner.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const grnId = $derived(page.url.searchParams.get('grn') ?? '');

  let supplierId = $state(page.url.searchParams.get('supplier') ?? '');
  let invoiceNo = $state('');
  let invoiceDate = $state('');
  let roundOff = $state('');
  let note = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state(crypto.randomUUID());
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');

  interface GoodsRow {
    on: boolean;
    qty: string;
    price: string;
    gst: string;
    itc: boolean;
    reason: string;
  }
  interface ChargesRow {
    on: boolean;
    amount: string;
    gst: string;
  }
  let goods = $state<Record<string, GoodsRow>>({});
  let charges = $state<Record<string, ChargesRow>>({});

  const billable = createQuery(() => ({
    queryKey: purchasingKeys.billable(p?.businessId ?? '', supplierId, grnId),
    queryFn: () => fetchBillableReceipts(client, p!.businessId, supplierId, grnId || undefined),
    enabled: !!p && !!access?.enterBill && !!supplierId,
  }));
  const section = $derived(toSectionState(billable, { isEmpty: (d) => d.receipts.length === 0 }));

  // New receipts seed their rows once; the person's edits are kept.
  $effect(() => {
    const receipts = billable.data?.receipts ?? [];
    for (const r of receipts) {
      for (const l of r.lines) {
        if (goods[l.receiptLineId]) continue;
        goods[l.receiptLineId] = {
          on: !!grnId,
          qty: trimQty(l.unbilledQty),
          price: priceInput(l.grnUnitCost),
          gst: '',
          itc: true,
          reason: '',
        };
      }
      if (!r.chargesBilled && Number(r.charges) > 0 && !charges[r.receiptId]) {
        charges[r.receiptId] = { on: !!grnId, amount: priceInput(r.charges), gst: '' };
      }
    }
  });
  // QA INV-3: the invoice number (and date) typed at the GRN prefill the
  // bill when everything ticked comes from one receipt, until the person
  // types their own.
  let invoiceTyped = $state(false);
  $effect(() => {
    if (invoiceTyped) return;
    const ticked = (billable.data?.receipts ?? []).filter(
      (r) => r.lines.some((l) => goods[l.receiptLineId]?.on) || charges[r.receiptId]?.on,
    );
    const only = ticked.length === 1 ? ticked[0]! : null;
    invoiceNo = only?.supplierInvoiceNo ?? '';
    invoiceDate =
      only?.supplierInvoiceNo && only.supplierInvoiceDate && only.supplierInvoiceDate <= today
        ? only.supplierInvoiceDate
        : '';
  });

  function onSupplier(v: string) {
    supplierId = v;
    goods = {};
    charges = {};
    preview = null;
    // A GRN from the link belongs to the first supplier: drop it.
    if (grnId)
      void goto(page.url.pathname, { replaceState: true, keepFocus: true, noScroll: true });
  }

  const lines = $derived.by<PurchaseBillLineInput[]>(() => {
    const out: PurchaseBillLineInput[] = [];
    for (const r of billable.data?.receipts ?? []) {
      for (const l of r.lines) {
        const g = goods[l.receiptLineId];
        if (!g?.on) continue;
        out.push({
          kind: 'goods',
          receiptLineId: l.receiptLineId,
          quantity: toMilli(g.qty.trim()) ? qtyForWire(g.qty) : 0,
          unitPrice: isPrice(g.price) ? priceForWire(g.price) : 0,
          ...(g.gst !== '' ? { gstRate: Number(g.gst) } : {}),
          ...(g.itc
            ? {}
            : { itcEligible: false, ...(g.reason ? { itcBlockReason: g.reason } : {}) }),
        });
      }
      const c = charges[r.receiptId];
      if (c?.on) {
        out.push({
          kind: 'charges',
          receiptId: r.receiptId,
          unitPrice: isPrice(c.amount) ? priceForWire(c.amount) : 0,
          ...(c.gst !== '' ? { gstRate: Number(c.gst) } : {}),
        });
      }
    }
    return out;
  });

  type RowProblem = { field: 'qty' | 'price' | 'reason'; message: string };
  const rowProblem = (g: GoodsRow): RowProblem | null => {
    if (!g.on) return null;
    const q = toMilli(g.qty.trim());
    if (q === null || q <= 0n) return { field: 'qty', message: m.inv_bill_err_qty() };
    if (!isPrice(g.price)) return { field: 'price', message: m.inv_po_err_price() };
    if (!g.itc && !g.reason)
      return { field: 'reason', message: m.err_purchase_bill_itc_reason_required() };
    return null;
  };
  const roundOffError = $derived(
    roundOff.trim() && (Number.isNaN(Number(roundOff)) || Math.abs(Number(roundOff)) > 1)
      ? m.inv_bill_err_round_off()
      : null,
  );
  const invoiceDateError = $derived(
    invoiceDate && invoiceDate > today ? m.err_purchase_bill_invoice_invalid() : null,
  );
  // What the lines need before the bill can be priced (the preview).
  const lineProblems = $derived(
    [
      supplierId ? null : m.inv_grn_err_supplier(),
      invoiceDateError,
      lines.length ? null : m.inv_bill_err_no_lines(),
      ...Object.values(goods).map((g) => rowProblem(g)?.message ?? null),
      ...Object.values(charges).map((c) =>
        c.on && !isPrice(c.amount) ? m.inv_po_err_price() : null,
      ),
      roundOffError,
    ].filter(Boolean) as string[],
  );
  const problems = $derived(
    [
      ...lineProblems,
      invoiceNo.trim() ? null : m.inv_bill_err_invoice_no(),
      invoiceDate ? null : m.inv_bill_err_invoice_date(),
    ].filter(Boolean) as string[],
  );

  const body = $derived<CreatePurchaseBillInput>({
    supplierId,
    supplierInvoiceNo: invoiceNo.trim(),
    supplierInvoiceDate: invoiceDate,
    lines,
    ...(roundOff.trim() && !roundOffError ? { roundOff: Number(roundOff) } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
  });

  // The server's verdict as you type (debounced); never the source of truth.
  let preview = $state<PurchaseBillPreview | null>(null);
  let previewError = $state<string | null>(null);
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // Priced as soon as the lines are valid (QA INV-3: a running total), not
  // only once the invoice number and date are typed. Until then the preview
  // assumes today's date (the due date and ITC deadline follow it) and a
  // placeholder number, whose duplicate warning isn't shown.
  $effect(() => {
    const snapshot = JSON.stringify({
      ...body,
      supplierInvoiceNo: body.supplierInvoiceNo || '—',
      supplierInvoiceDate: body.supplierInvoiceDate || today,
    });
    const ready = lineProblems.length === 0;
    clearTimeout(previewTimer);
    if (!p || !ready) {
      preview = null;
      previewError = null;
      return;
    }
    previewTimer = setTimeout(async () => {
      try {
        preview = await previewPurchaseBill(client, p.businessId, JSON.parse(snapshot));
        previewError = null;
      } catch (e) {
        preview = null;
        previewError = toPresentedError(e).message;
      }
    }, 400);
    return () => clearTimeout(previewTimer);
  });
  // A business that claims no input tax at all (composition, or a food
  // business on the 5 % restaurant rate): the server blocks every line, so
  // the per-line choice is hidden and the verdict says why.
  const noItcScheme = $derived(
    !!preview?.lines.some((l) => l.itcBlockReason === 'no_itc_scheme'),
  );
  const previewLine = (key: { receiptLineId?: string | null; receiptId: string; kind: string }) =>
    preview?.lines.find((l) =>
      key.kind === 'goods'
        ? l.receiptLineId === key.receiptLineId
        : l.kind === 'charges' && l.receiptId === key.receiptId,
    );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy || !p || problems.length) return;
    busy = true;
    try {
      const res = await createPurchaseBill(client, p.businessId, {
        ...body,
        idempotencyKey: attemptKey,
      });
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(
        res.bill.status === 'held'
          ? m.inv_bill_toast_held({ number: res.bill.billNumber })
          : m.inv_bill_toast_posted({ number: res.bill.billNumber }),
      );
      await goto(`${p.tenant}/inventory/bills/${res.bill.id}`);
    } catch (e) {
      error = toPresentedError(e).message;
      if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
        attemptKey = crypto.randomUUID();
      }
    } finally {
      busy = false;
    }
  }

  const receiptHeading = (r: BillableReceipt) =>
    [
      r.grnNumber,
      formatDateTime(r.receivedAt, { timeZone: p?.timezone }),
      r.orderNumber ?? m.inv_grn_direct(),
      r.supplierInvoiceNo
        ? r.supplierInvoiceDate
          ? m.inv_grn_invoice_dated({
              number: r.supplierInvoiceNo,
              date: formatDateKey(r.supplierInvoiceDate),
            })
          : r.supplierInvoiceNo
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
</script>

<svelte:head
  ><title>{m.inv_bill_new_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#snippet verdict(l: ReturnType<typeof previewLine>)}
  {#if l}
    <Badge tone={MATCH_TONE[l.matchStatus]}>{matchLabel(l.matchStatus)}</Badge>
    {#if !l.itcEligible && l.itcBlockReason}
      <span class="text-xs text-muted-foreground"
        >{m.inv_bill_itc_blocked_because({ reason: itcReasonLabel(l.itcBlockReason) })}</span
      >
    {/if}
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.enterBill}
  <InventoryGate
    page={p}
    reason={access.reason === 'plan' || access.reason === 'feature_disabled'
      ? access.reason
      : 'role'}
    feature="purchasing"
    owner={access.canEnableFeature}
    forbiddenTitle={m.inv_u4_editor_forbidden_title()}
    forbiddenBody={m.inv_bill_forbidden({ business: p.businessName })}
  />
{:else}
  <form class="flex flex-col gap-10 pb-8" onsubmit={submit} novalidate>
    <PageHeader
      title={m.inv_bill_new_title()}
      description={m.inv_bill_new_lead()}
      back={{ href: `${p.tenant}/inventory/bills`, label: m.inv_tab_bills() }}
    />

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="bill-invoice">
      <h2 id="bill-invoice" class="sr-only">{m.inv_bill_invoice_heading()}</h2>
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
      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Root invalid={touched && !invoiceNo.trim()} required>
          <Field.Label>{m.inv_grn_invoice_no()}</Field.Label>
          <Input
            bind:value={() => invoiceNo, (v) => ((invoiceNo = v), (invoiceTyped = true))}
            maxlength={40}
            autocomplete="off"
            class="h-12"
          />
          <Field.Error
            message={touched && !invoiceNo.trim() ? m.inv_bill_err_invoice_no() : undefined}
          />
        </Field.Root>
        <Field.Root invalid={touched && (!invoiceDate || !!invoiceDateError)} required>
          <Field.Label>{m.inv_grn_invoice_date()}</Field.Label>
          <Input
            type="date"
            bind:value={() => invoiceDate, (v) => ((invoiceDate = v), (invoiceTyped = true))}
            max={today}
            class="h-12"
          />
          <Field.Error
            message={touched
              ? (invoiceDateError ?? (invoiceDate ? undefined : m.inv_bill_err_invoice_date()))
              : undefined}
          />
        </Field.Root>
      </div>
      {#if preview?.duplicateOf && invoiceNo.trim()}
        <Alert tone="warning">
          {m.inv_bill_duplicate_warning({ number: preview.duplicateOf.billNumber })}
          <Button
            variant="link"
            class="h-auto min-h-11 p-0"
            href={`${p.tenant}/inventory/bills/${preview.duplicateOf.id}`}
            >{m.inv_bill_open_existing()}</Button
          >
        </Alert>
      {/if}
    </section>

    {#if supplierId}
      <section class="flex flex-col gap-4" aria-labelledby="bill-receipts">
        <h2 id="bill-receipts" class="text-base font-semibold text-foreground">
          {m.inv_bill_what_it_bills()}
        </h2>
        <SectionView
          state={section}
          noun={m.inv_bill_noun_receipts()}
          featureLabel={m.inv_title()}
          onRetry={() => billable.refetch()}
          retrying={billable.isFetching}
        >
          {#snippet loading()}
            <div class="flex flex-col gap-2">
              <Skeleton class="h-4 w-64" />
              <div class="divide-y border-y">
                {#each [0, 1, 2] as i (i)}
                  <div class="flex items-start gap-3 py-4">
                    <Skeleton class="size-5" />
                    <div class="flex flex-col gap-1.5">
                      <Skeleton class="h-4 w-48" /><Skeleton class="h-3 w-72" />
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {/snippet}
          {#snippet empty()}
            <p class="border-y py-8 text-sm text-muted-foreground">
              {m.inv_bill_nothing_to_bill()}
            </p>
          {/snippet}
          {#snippet data(d)}
            <div class="flex flex-col gap-8">
              {#each d.receipts as r (r.receiptId)}
                <div class="flex flex-col gap-2" role="group" aria-labelledby={`rc-${r.receiptId}`}>
                  <h3
                    id={`rc-${r.receiptId}`}
                    class="text-sm font-medium text-muted-foreground tabular-nums"
                  >
                    {receiptHeading(r)}
                  </h3>
                  <ul class="divide-y border-y">
                    {#each r.lines as l (l.receiptLineId)}
                      {@const g = goods[l.receiptLineId]}
                      {#if g}
                        {@const problem = touched ? rowProblem(g) : null}
                        <li class="flex flex-col gap-3 py-4">
                          <Field.Root orientation="horizontal">
                            <Checkbox bind:checked={g.on} />
                            <Field.Label class="flex flex-col items-start gap-0.5 font-normal">
                              <span class="font-medium text-foreground"
                                >{l.description ?? l.name}</span
                              >
                              <span class="text-xs text-muted-foreground tabular-nums"
                                >{m.inv_bill_unbilled({
                                  qty: trimQty(l.unbilledQty),
                                  unit: l.unit,
                                  price: formatMoney(l.grnUnitCost, p.currency),
                                  ref: formatMoney(l.refUnitPrice, p.currency),
                                })}</span
                              >
                            </Field.Label>
                          </Field.Root>
                          {#if g.on}
                            <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
                              <Field.Root invalid={problem?.field === 'qty'}>
                                <Field.Label>{m.inv_bill_qty_unit({ unit: l.unit })}</Field.Label>
                                <Input
                                  bind:value={g.qty}
                                  inputmode="decimal"
                                  autocomplete="off"
                                  class="h-12 tabular-nums"
                                />
                                <Field.Error
                                  message={problem?.field === 'qty' ? problem.message : undefined}
                                />
                              </Field.Root>
                              <Field.Root invalid={problem?.field === 'price'}>
                                <Field.Label>{m.inv_price_per({ unit: l.unit })}</Field.Label>
                                <MoneyInput
                                  bind:value={g.price}
                                  currency={p.currency}
                                  decimals={4}
                                  class="h-12"
                                />
                                <Field.Error
                                  message={problem?.field === 'price' ? problem.message : undefined}
                                />
                              </Field.Root>
                              <Field.Root>
                                <Field.Label>{m.inv_bill_col_gst()}</Field.Label>
                                <Select bind:value={g.gst} options={billGstOptions()} />
                              </Field.Root>
                              {#if !noItcScheme}
                                <Field.Root
                                  orientation="horizontal"
                                  class="min-h-11 md:min-h-12 md:self-end"
                                >
                                  <Checkbox bind:checked={g.itc} />
                                  <Field.Label class="font-normal"
                                    >{m.inv_bill_itc_eligible()}</Field.Label
                                  >
                                </Field.Root>
                              {/if}
                            </div>
                            {#if !g.itc && !noItcScheme}
                              <Field.Root
                                class="max-w-md"
                                invalid={problem?.field === 'reason'}
                                required
                              >
                                <Field.Label>{m.inv_bill_itc_reason()}</Field.Label>
                                <Select bind:value={g.reason} options={itcReasonOptions()} />
                                <Field.Description>{m.inv_bill_itc_reason_help()}</Field.Description
                                >
                                <Field.Error
                                  message={problem?.field === 'reason'
                                    ? problem.message
                                    : undefined}
                                />
                              </Field.Root>
                            {/if}
                            <div class="flex flex-wrap items-center gap-2">
                              {@render verdict(
                                previewLine({
                                  kind: 'goods',
                                  receiptLineId: l.receiptLineId,
                                  receiptId: r.receiptId,
                                }),
                              )}
                            </div>
                          {/if}
                        </li>
                      {/if}
                    {/each}
                    {#if charges[r.receiptId]}
                      {@const c = charges[r.receiptId]!}
                      <li class="flex flex-col gap-3 py-4">
                        <Field.Root orientation="horizontal">
                          <Checkbox bind:checked={c.on} />
                          <Field.Label class="flex flex-col items-start gap-0.5 font-normal">
                            <span class="font-medium text-foreground">{m.inv_bill_charges()}</span>
                            <span class="text-xs text-muted-foreground tabular-nums"
                              >{m.inv_bill_charges_at_grn({
                                amount: formatMoney(r.charges, p.currency),
                              })}</span
                            >
                          </Field.Label>
                        </Field.Root>
                        {#if c.on}
                          <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
                            <Field.Root invalid={touched && !isPrice(c.amount)}>
                              <Field.Label>{m.inv_bill_charges_billed()}</Field.Label>
                              <MoneyInput
                                bind:value={c.amount}
                                currency={p.currency}
                                class="h-12"
                              />
                            </Field.Root>
                            <Field.Root>
                              <Field.Label>{m.inv_bill_col_gst()}</Field.Label>
                              <Select bind:value={c.gst} options={billGstOptions()} />
                            </Field.Root>
                          </div>
                          <div class="flex flex-wrap items-center gap-2">
                            {@render verdict(
                              previewLine({ kind: 'charges', receiptId: r.receiptId }),
                            )}
                          </div>
                        {/if}
                      </li>
                    {/if}
                  </ul>
                </div>
              {/each}
            </div>
          {/snippet}
        </SectionView>
      </section>
    {/if}

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="bill-totals">
      <h2 id="bill-totals" class="text-base font-semibold text-foreground">
        {m.inv_bill_totals()}
      </h2>
      <Field.Root class="max-w-48" invalid={!!roundOffError}>
        <Field.Label>{m.inv_bill_round_off()}</Field.Label>
        <Input
          bind:value={roundOff}
          inputmode="decimal"
          placeholder="0.00"
          class="h-12 tabular-nums"
        />
        <Field.Description>{m.inv_bill_round_off_help()}</Field.Description>
        <Field.Error message={roundOffError ?? undefined} />
      </Field.Root>
      {#if preview}
        <dl class="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          <div class="flex justify-between gap-4 border-b py-2">
            <dt class="text-muted-foreground">{m.inv_bill_taxable()}</dt>
            <dd class="tabular-nums">{formatMoney(preview.taxableAmount, p.currency)}</dd>
          </div>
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
            <dt class="text-muted-foreground">{m.inv_bill_itc_claimable()}</dt>
            <dd class="tabular-nums">
              <!-- The ITC deadline and the due date follow the invoice date:
                   not shown until it is entered. -->
              {invoiceDate
                ? formatMoney(
                    (
                      Number(preview.itcCgst) +
                      Number(preview.itcSgst) +
                      Number(preview.itcIgst)
                    ).toFixed(2),
                    p.currency,
                  )
                : '—'}
            </dd>
          </div>
          <div class="flex justify-between gap-4 border-b py-2">
            <dt class="text-muted-foreground">{m.inv_bill_col_due()}</dt>
            <dd class="tabular-nums">{invoiceDate ? formatDateKey(preview.dueDate) : '—'}</dd>
          </div>
          <div class="flex justify-between gap-4 py-2 sm:col-span-2">
            <dt class="font-medium text-foreground">{m.inv_bill_col_total()}</dt>
            <dd class="text-lg font-semibold tabular-nums">
              {formatMoney(preview.totalAmount, p.currency)}
            </dd>
          </div>
        </dl>
        <p class="text-sm text-muted-foreground" role="status">
          {preview.matchStatus === 'matched' ? m.inv_bill_will_post() : m.inv_bill_will_hold()}
        </p>
      {:else if previewError}
        <p class="text-sm text-muted-foreground" role="status">{previewError}</p>
      {/if}
    </section>

    <Field.Root class="max-w-2xl">
      <Field.Label>{m.inv_bill_note()}</Field.Label>
      <Textarea bind:value={note} rows={2} maxlength={500} />
    </Field.Root>

    <div
      class="sticky bottom-[var(--shell-bottom-inset,0px)] z-20 -mx-1 flex flex-col gap-3 border-t bg-background/95 px-1 py-3.5 backdrop-blur supports-[backdrop-filter]:bg-background/80"
    >
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      {#if touched && problems.length}
        <p class="text-sm font-medium text-destructive" role="alert">{problems[0]}</p>
      {/if}
      <div class="flex gap-2">
        <Button type="submit" size="touch" loading={busy} class="max-sm:flex-1">
          {#if !busy}<Icon name="receipts" size={16} />{/if}{m.inv_bill_save()}
        </Button>
        <Button variant="outline" size="touch" href={`${p.tenant}/inventory/bills`}
          >{m.common_cancel()}</Button
        >
      </div>
    </div>
  </form>
{/if}
