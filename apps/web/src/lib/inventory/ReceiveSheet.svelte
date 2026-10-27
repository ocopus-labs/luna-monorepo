<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    ApiError,
    dateKey,
    fetchInventorySettings,
    formatQuantity,
    invalidatePurchasing,
    inventoryKeys,
    isPrice,
    previewReceive,
    priceForWire,
    qtyForWire,
    receivePurchaseOrder,
    scaleBase,
    toMilli,
    toPresentedError,
    type GoodsReceiptLookup,
    type PolicyClient,
    type PurchaseOrder,
    type PurchaseOrderLine,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    RECEIVE_OVER_REASONS,
    RECEIVE_SHORT_REASONS,
    receiptCostCeiling,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    Icon,
    Input,
    MoneyInput,
    SegmentedControl,
    Select,
    Sheet,
    Textarea,
    cn,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import type { InventoryAccess, InventoryPage } from './access';
  import GrnDetailsFields from './GrnDetailsFields.svelte';
  import ReceiptScanField from './ReceiptScanField.svelte';
  import {
    isPackUnit,
    poUnit,
    priceInput,
    receiveReasonLabel,
    samePrice,
    trimQty,
  } from './purchasing';

  /**
   * Receive a delivery (inventory-brief §5.7, D14), built for a tablet in the
   * store room: one row per open line with the weighed quantity in the line's
   * unit (48 px), the actual price (cost roles), and a live verdict against
   * the receiving tolerance on the line's running total: within closes it,
   * short stays open or is closed short with a reason, over needs a reason,
   * beyond the over limit is refused. The verdict is a preview; the server
   * judges again. One submit in flight, one idempotency key per attempt.
   *
   * GRN v2 (RX-04): scan a variant's barcode to count it into its line; the
   * supplier's invoice number and date; freight and other charges (cost
   * roles) spread into the cost before the average learns it; damaged
   * quantities (recorded, not stocked). On an owner-approved PO a price above
   * the approved one plus the receipt tolerance needs an owner to accept it
   * with a note; anyone else is told only an owner can.
   */
  interface Props {
    open: boolean;
    po: PurchaseOrder;
    page: InventoryPage;
    access: InventoryAccess;
    client: PolicyClient;
  }
  let { open = $bindable(false), po, page: p, access, client }: Props = $props();
  const queryClient = useQueryClient();

  const settings = createQuery(() => ({
    queryKey: inventoryKeys.settings(p.businessId),
    queryFn: () => fetchInventorySettings(client, p.businessId),
    enabled: open,
  }));
  const rules = $derived({
    enforced: settings.data?.receivingToleranceEnforced ?? true,
    tolerancePct: settings.data?.receivingTolerancePct ?? 2,
    overMaxPct: settings.data?.receivingOverMaxPct ?? 10,
  });
  /** RX-04: the approval capped the order; the receipt price is capped too. */
  const costCapped = $derived(!!po.approval?.approvedAt);
  const costTolerancePct = $derived(settings.data?.receiptCostTolerancePct ?? 2);

  interface Draft {
    qty: string;
    damaged: string;
    cost: string;
    close: boolean;
    reason: string;
    note: string;
  }
  const openLines = $derived(po.lines.filter((l) => !l.closed));
  let drafts = $state<Record<string, Draft>>({});
  let note = $state('');
  let invoiceNo = $state('');
  let invoiceDate = $state('');
  let freight = $state('');
  let other = $state('');
  let basis = $state<'value' | 'qty'>('value');
  let costOverride = $state(false);
  const overrideId = $props.id();
  let overrideNote = $state('');
  const today = $derived(dateKey(Date.now(), { timeZone: p.timezone }));
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let attemptKey = $state('');

  /**
   * QA INV-7 (brief): everything still due arrived. Fills each open line's
   * quantity with what is outstanding (ordered − received so far) where none
   * is typed yet; scanned or typed lines are kept. The verdicts and the
   * server judge it as if typed.
   */
  function allArrived() {
    for (const l of openLines) {
      const d = drafts[l.id];
      if (!d || d.qty.trim()) continue;
      const left = Math.max(0, Number(l.quantity) - Number(l.receivedQuantity));
      if (left > 0) d.qty = trimQty(String(Math.round(left * 1000) / 1000));
    }
  }

  $effect(() => {
    if (!open) return;
    const next: Record<string, Draft> = {};
    for (const l of po.lines.filter((x) => !x.closed))
      next[l.id] = {
        qty: '',
        damaged: '',
        cost: priceInput(l.unitPrice),
        close: false,
        reason: '',
        note: '',
      };
    drafts = next;
    note = '';
    invoiceNo = '';
    invoiceDate = '';
    freight = '';
    other = '';
    basis = 'value';
    costOverride = false;
    overrideNote = '';
    error = null;
    touched = false;
    attemptKey = crypto.randomUUID();
  });

  const unitOf = (l: PurchaseOrderLine) => poUnit(l);
  const entered = (d: Draft | undefined) => !!d && d.qty.trim() !== '';
  const damagedOf = (d: Draft | undefined) =>
    d && d.damaged.trim() !== '' ? d.damaged.trim() : '';

  /** A scan counts one more into the line it fills. */
  function onScan(hit: GoodsReceiptLookup): string | null {
    const line = hit.purchaseOrderItemId
      ? openLines.find((l) => l.id === hit.purchaseOrderItemId)
      : null;
    const d = line ? drafts[line.id] : undefined;
    if (!line || !d) return m.inv_grn_scan_not_on_po({ name: hit.description ?? hit.name });
    const now = toMilli(d.qty.trim() || '0') ?? 0n;
    d.qty = trimQty(String(Number(now + 1000n) / 1000));
    return null;
  }

  /** Above the approved price plus the tolerance (an owner-approved PO only). */
  function aboveCeiling(l: PurchaseOrderLine): boolean {
    const d = drafts[l.id];
    if (!costCapped || !access.seeCost || !d || !l.unitPrice || !isPrice(d.cost)) return false;
    return Number(d.cost) > receiptCostCeiling(Number(l.unitPrice), costTolerancePct);
  }
  function previewOf(l: PurchaseOrderLine) {
    const d = drafts[l.id];
    if (!d || (!entered(d) && !d.close && !damagedOf(d))) return null;
    return previewReceive({
      orderedBase: l.qtyBase,
      receivedBase: l.receivedBase,
      qty: entered(d) ? d.qty.trim() : '0',
      factorBase: l.factorBase,
      baseUnit: l.baseUnit,
      closeShort: d.close,
      rules,
    });
  }
  function problemOf(l: PurchaseOrderLine): string | null {
    const d = drafts[l.id];
    if (!d) return null;
    if (entered(d) && toMilli(d.qty.trim()) === null)
      return m.inv_receive_err_scale({ vertical: businessVertical() });
    if (damagedOf(d) && toMilli(damagedOf(d)) === null)
      return m.inv_receive_err_scale({ vertical: businessVertical() });
    if (d.cost.trim() && !isPrice(d.cost)) return m.inv_po_err_price();
    if (aboveCeiling(l) && !access.overrideReceiptCost) return m.inv_grn_cost_above_staff();
    const v = previewOf(l);
    if (!v) return null;
    if (v.refused) return m.inv_receive_err_over_max({ pct: rules.overMaxPct });
    if (v.needsReason && !d.reason) return m.inv_err_pick_reason();
    if (v.needsReason && d.reason === 'other' && !d.note.trim())
      return m.inv_err_say_what_happened();
    return null;
  }
  /** The price problem goes under the price field, every other one under the quantity. */
  const isPriceProblem = (problem: string | null | undefined) =>
    !!problem && (problem === m.inv_po_err_price() || problem === m.inv_grn_cost_above_staff());
  const sending = $derived(
    openLines.filter(
      (l) => entered(drafts[l.id]) || drafts[l.id]?.close || !!damagedOf(drafts[l.id]),
    ),
  );
  const needsOverride = $derived(
    access.overrideReceiptCost && sending.some((l) => aboveCeiling(l)),
  );
  const chargeError = $derived(
    (freight.trim() && !isPrice(freight)) || (other.trim() && !isPrice(other))
      ? m.inv_po_err_price()
      : null,
  );
  const invoiceDateError = $derived(
    invoiceDate && invoiceDate > today ? m.err_grn_invoice_invalid() : null,
  );
  const problems = $derived(
    [
      ...sending.map((l) => problemOf(l)),
      chargeError,
      invoiceDateError,
      needsOverride && !costOverride ? m.inv_grn_accept_required() : null,
      needsOverride && costOverride && !overrideNote.trim()
        ? m.err_grn_override_note_required()
        : null,
    ].filter(Boolean),
  );
  const shortReasons = $derived(
    RECEIVE_SHORT_REASONS.map((r) => ({ value: r, label: receiveReasonLabel(r) })),
  );
  const overReasons = $derived(
    RECEIVE_OVER_REASONS.map((r) => ({ value: r, label: receiveReasonLabel(r) })),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy) return;
    if (!sending.length) {
      error = m.inv_receive_err_nothing();
      return;
    }
    if (problems.length) return;
    busy = true;
    try {
      const items = sending.map((l) => {
        const d = drafts[l.id]!;
        const v = previewOf(l);
        const cost = d.cost.trim();
        return {
          purchaseOrderItemId: l.id,
          receivedQuantity: entered(d) ? qtyForWire(d.qty) : 0,
          ...(damagedOf(d) ? { damagedQuantity: qtyForWire(damagedOf(d)) } : {}),
          ...(access.seeCost && cost && !samePrice(cost, l.unitPrice)
            ? { unitCost: priceForWire(cost) }
            : {}),
          ...(d.close && v?.verdict === 'short_closed' ? { closeShort: true } : {}),
          ...(v?.needsReason && d.reason ? { reasonCode: d.reason } : {}),
          ...(d.note.trim() ? { note: d.note.trim() } : {}),
        };
      });
      const fr = access.seeCost && freight.trim() ? priceForWire(freight) : 0;
      const ot = access.seeCost && other.trim() ? priceForWire(other) : 0;
      const result = await receivePurchaseOrder(client, p.businessId, po.id, {
        items,
        idempotencyKey: attemptKey,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(invoiceNo.trim() ? { supplierInvoiceNo: invoiceNo.trim() } : {}),
        ...(invoiceDate ? { supplierInvoiceDate: invoiceDate } : {}),
        ...(fr > 0 ? { freightAmount: fr } : {}),
        ...(ot > 0 ? { otherCharges: ot } : {}),
        ...(fr > 0 || ot > 0 ? { landedBasis: basis } : {}),
        ...(needsOverride && costOverride
          ? { costOverride: true, costOverrideNote: overrideNote.trim() }
          : {}),
      });
      attemptKey = crypto.randomUUID();
      await invalidatePurchasing(queryClient, p.businessId);
      open = false;
      const st = result.purchaseOrder.status;
      toast.success(
        result.idempotentReplay
          ? m.inv_receive_toast_replay()
          : st === 'received'
            ? m.inv_receive_toast_full({ number: po.orderNumber })
            : m.inv_receive_toast_part({ number: po.orderNumber }),
      );
    } catch (e) {
      error = toPresentedError(e).message;
      // The order moved under us (closed line, status, tolerance): show the
      // server's message and reload the PO behind the sheet.
      if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
        attemptKey = crypto.randomUUID();
        await invalidatePurchasing(queryClient, p.businessId);
      }
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(46rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={submit} novalidate>
      <Sheet.Header class="gap-1 border-b px-6 pt-6 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
          >{m.inv_receive_title({ number: po.orderNumber })}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground">
          {m.inv_receive_lead({
            vertical: businessVertical(),
            supplier: po.supplier?.name ?? m.inv_no_supplier(),
            pct: rules.enforced ? rules.tolerancePct : 0,
          })}
        </Sheet.Description>
      </Sheet.Header>

      <div class="min-h-0 flex-1 overflow-y-auto px-6">
        {#if settings.isError}
          <Alert tone="warning" class="mt-5">{m.inv_receive_rules_error()}</Alert>
        {/if}
        {#if access.receiptScan}
          <div class="border-b py-5">
            <ReceiptScanField
              {client}
              businessId={p.businessId}
              purchaseOrderId={po.id}
              onFound={onScan}
            />
          </div>
        {/if}
        <div class="border-b py-4">
          <Button variant="outline" size="sm" onclick={allArrived} data-receive-all>
            <Icon name="check" size={16} />
            {m.inv_receive_all_arrived()}
          </Button>
        </div>
        <ul class="divide-y" aria-label={m.inv_receive_lines()}>
          {#each openLines as l (l.id)}
            {@const d = drafts[l.id]}
            {@const v = previewOf(l)}
            {@const problem = touched ? problemOf(l) : v?.refused ? problemOf(l) : null}
            {#if d}
              <li class="flex flex-col gap-3 py-5">
                <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span class="text-base font-medium text-foreground">{l.name}</span>
                  <span class="text-sm text-muted-foreground tabular-nums">
                    {m.inv_receive_ordered_so_far({
                      ordered: trimQty(l.quantity),
                      received: trimQty(l.receivedQuantity),
                      unit: unitOf(l),
                    })}
                  </span>
                </div>
                <div
                  class={cn(
                    'grid items-start gap-3',
                    access.seeCost ? 'sm:grid-cols-[minmax(0,1fr)_12rem]' : '',
                  )}
                >
                  <Field.Root invalid={!!problem && !v?.needsReason && !isPriceProblem(problem)}>
                    <Field.Label>{m.inv_receive_arrived({ unit: unitOf(l) })}</Field.Label>
                    <Input
                      bind:value={d.qty}
                      inputmode="decimal"
                      autocomplete="off"
                      placeholder={trimQty(l.quantity)}
                      class="h-12 text-lg tabular-nums"
                    />
                    {@const asBase =
                      isPackUnit(l) && entered(d) ? scaleBase(d.qty.trim(), l.factorBase) : null}
                    {#if asBase}
                      <Field.Description
                        >= {formatQuantity(asBase, l.baseUnit, l.displayUnit)}</Field.Description
                      >
                    {/if}
                    <Field.Error
                      message={problem && !v?.needsReason && !v?.refused && !isPriceProblem(problem)
                        ? problem
                        : undefined}
                    />
                  </Field.Root>
                  {#if access.seeCost}
                    <Field.Root invalid={isPriceProblem(problem)}>
                      <Field.Label>{m.inv_price_per({ unit: unitOf(l) })}</Field.Label>
                      <MoneyInput
                        bind:value={d.cost}
                        currency={p.currency}
                        decimals={4}
                        class="h-12 text-lg"
                      />
                      {#if aboveCeiling(l) && !isPriceProblem(problem)}
                        <Field.Description class="text-warning-soft-foreground"
                          >{m.inv_grn_cost_above({
                            max: receiptCostCeiling(Number(l.unitPrice), costTolerancePct),
                          })}</Field.Description
                        >
                      {/if}
                      <Field.Error message={isPriceProblem(problem) ? problem! : undefined} />
                    </Field.Root>
                  {/if}
                </div>
                <Field.Root class="sm:max-w-56">
                  <Field.Label>{m.inv_grn_damaged_label({ unit: unitOf(l) })}</Field.Label>
                  <Input
                    bind:value={d.damaged}
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="0"
                    class="h-12 tabular-nums"
                  />
                  <Field.Description>{m.inv_grn_damaged_desc()}</Field.Description>
                </Field.Root>

                {#if v}
                  <div class="flex flex-col gap-3" role="status" aria-live="polite">
                    {#if v.refused}
                      <p class="flex items-center gap-2 text-sm text-destructive">
                        <Icon name="x-circle" size={16} />
                        <span
                          ><RichText
                            text={m.inv_receive_refused_rich({
                              over: slot('over'),
                              max: rules.overMaxPct,
                            })}
                            >{#snippet part()}<span class="font-medium"
                                >{m.inv_receive_pct_over({ pct: v.pct })}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else if v.verdict === 'within'}
                      <p class="flex items-center gap-2 text-sm text-success">
                        <Icon name="check-circle" size={16} />
                        <span
                          ><RichText
                            text={m.inv_receive_within_rich({
                              vertical: businessVertical(),
                              pct: slot('pct'),
                            })}
                            >{#snippet part()}<span class="font-medium tabular-nums"
                                >{v.pct === '0.0'
                                  ? m.inv_receive_exact()
                                  : `${v.pct.startsWith('−') ? '' : '+'}${v.pct} %`}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else if v.verdict === 'over'}
                      <p class="flex items-center gap-2 text-sm text-info">
                        <Icon name="info" size={16} />
                        <span
                          ><RichText text={m.inv_receive_over_rich({ over: slot('over') })}
                            >{#snippet part()}<span class="font-medium tabular-nums"
                                >{m.inv_receive_pct_over({ pct: v.pct })}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else}
                      <p class="flex items-center gap-2 text-sm text-warning-soft-foreground">
                        <Icon name="warning" size={16} />
                        <span class="font-medium tabular-nums"
                          >{m.inv_receive_pct_short({ pct: v.pct })}</span
                        >
                      </p>
                      {#if access.closeShort}
                        <SegmentedControl
                          aria-label={m.inv_receive_rest_of({ name: l.name })}
                          size="touch"
                          value={d.close ? 'close' : 'open'}
                          options={[
                            { value: 'open', label: m.inv_receive_keep_open() },
                            { value: 'close', label: m.inv_receive_close_short() },
                          ]}
                          onValueChange={(val) => (d.close = val === 'close')}
                          class="self-start"
                        />
                      {:else}
                        <p class="text-sm text-muted-foreground">
                          {m.inv_receive_rest_stays()}
                        </p>
                      {/if}
                    {/if}

                    {#if v.needsReason && !v.refused}
                      <div class="grid gap-3 sm:grid-cols-2">
                        <Field.Root invalid={touched && !d.reason} required>
                          <Field.Label>{m.common_reason()}</Field.Label>
                          <Select
                            bind:value={d.reason}
                            options={v.verdict === 'over' ? overReasons : shortReasons}
                            placeholder={m.inv_pick_reason()}
                            class="h-12"
                          />
                          <Field.Error
                            message={touched && !d.reason ? m.inv_err_pick_reason() : undefined}
                          />
                        </Field.Root>
                        <Field.Root
                          invalid={touched && d.reason === 'other' && !d.note.trim()}
                          required={d.reason === 'other'}
                        >
                          <Field.Label
                            >{d.reason === 'other'
                              ? m.common_note()
                              : m.inv_note_optional()}</Field.Label
                          >
                          <Input bind:value={d.note} maxlength={500} class="h-12" />
                          <Field.Error
                            message={touched && d.reason === 'other' && !d.note.trim()
                              ? m.inv_err_say_what_happened()
                              : undefined}
                          />
                        </Field.Root>
                      </div>
                    {/if}
                  </div>
                {:else if access.closeShort && l.variancePct}
                  <Button
                    variant="ghost"
                    size="touch"
                    class="self-start px-0 text-muted-foreground"
                    onclick={() => (d.close = true)}>{m.inv_receive_nothing_more()}</Button
                  >
                {/if}
              </li>
            {/if}
          {/each}
        </ul>

        <div class="flex flex-col gap-5 border-t py-5">
          <GrnDetailsFields
            bind:invoiceNo
            bind:invoiceDate
            bind:freight
            bind:other
            bind:basis
            {today}
            currency={p.currency}
            showCharges={access.seeCost}
            invoiceDateError={touched ? invoiceDateError : null}
            chargeError={touched ? chargeError : null}
          />
        </div>

        {#if needsOverride}
          <div class="flex flex-col gap-3 border-t py-5" role="group" aria-labelledby={overrideId}>
            <p id={overrideId} class="text-sm text-warning-soft-foreground">
              {m.inv_grn_override_lead({ pct: costTolerancePct })}
            </p>
            <Field.Root orientation="horizontal" invalid={touched && !costOverride}>
              <Checkbox bind:checked={costOverride} />
              <Field.Label class="font-normal">{m.inv_grn_accept_higher()}</Field.Label>
            </Field.Root>
            {#if costOverride}
              <Field.Root invalid={touched && !overrideNote.trim()} required>
                <Field.Label>{m.inv_grn_accept_note()}</Field.Label>
                <Input bind:value={overrideNote} maxlength={500} class="h-12" />
                <Field.Error
                  message={touched && !overrideNote.trim()
                    ? m.err_grn_override_note_required()
                    : undefined}
                />
              </Field.Root>
            {/if}
          </div>
        {/if}

        <Field.Root class="border-t py-5">
          <Field.Label>{m.inv_receive_delivery_note()}</Field.Label>
          <Textarea
            bind:value={note}
            rows={2}
            maxlength={500}
            placeholder={m.inv_receive_note_placeholder()}
          />
        </Field.Root>
      </div>

      <Sheet.Footer class="flex-col gap-3 border-t px-6 py-4 sm:flex-col sm:justify-start">
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm text-muted-foreground tabular-nums" role="status">
            {m.inv_receive_sending({ sending: sending.length, count: openLines.length })}
          </span>
          <div class="flex gap-2">
            <Button variant="outline" size="touch" onclick={() => (open = false)}
              >{m.common_cancel()}</Button
            >
            <Button
              type="submit"
              size="touch"
              loading={busy}
              disabled={touched && problems.length > 0}
            >
              {#if !busy}<Icon name="delivery" size={16} />{/if}{m.inv_receive()}
            </Button>
          </div>
        </div>
      </Sheet.Footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
