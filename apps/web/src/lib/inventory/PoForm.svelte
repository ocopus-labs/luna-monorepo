<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import { groupPoLines, taxShared, type PoStyleEntry } from './po-groups';
  import {
    ApiError,
    createPurchaseOrder,
    dateKey,
    entryUnitsFor,
    fetchPoCatalogGrid,
    fetchPoCatalogItems,
    fetchInventoryItem,
    fetchInventoryList,
    fetchSupplier,
    formatMoney,
    formatQuantity,
    invalidatePurchasing,
    inventoryKeys,
    isPrice,
    priceForWire,
    purchasingKeys,
    qtyForWire,
    sendPurchaseOrder,
    toMilli,
    toPresentedError,
    updatePurchaseOrder,
    type InventoryItem,
    type PoCatalogGrid,
    type PolicyClient,
    type PurchaseOrder,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { PURCHASE_GST_RATES, PURCHASE_ORDER_NOTES_MAX } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Combobox,
    ConfirmDialog,
    Dialog,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Select,
    Skeleton,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { browser } from '$app/environment';
  import { TELL_PARAM } from './tell-supplier';
  import { beforeNavigate, goto } from '$app/navigation';
  import type { InventoryAccess, InventoryPage } from './access';
  import { gstinMissing, priceInput, trimQty } from './purchasing';
  import { m } from '@ocopus/i18n/messages';
  import SupplierPicker from './SupplierPicker.svelte';

  /**
   * New purchase order, or a draft's edit (PRD 09 INV-FR-22, -23; inventory-
   * brief §5.7). Lines are in the item's purchase unit ("4 Bag"), priced per
   * that unit; a blank price is the item's average cost, set by the server.
   * The running value is an estimate from the typed prices (QA INV-3); the
   * server prices the order, and its GST, on save. "Save &
   * send" is one request (atomic, Q23) and asks first, because a sent order
   * can't go back to draft. Each attempt carries its own idempotency key.
   */
  interface Props {
    page: InventoryPage;
    access: InventoryAccess;
    client: PolicyClient;
    /** Edit this draft; omit for a new PO. */
    draft?: PurchaseOrder | null;
    /** Prefill (from "Add to PO" or a supplier sheet). */
    prefillItemIds?: readonly string[];
    prefillSupplierId?: string | null;
  }
  let {
    page: p,
    access,
    client,
    draft = null,
    prefillItemIds = [],
    prefillSupplierId = null,
  }: Props = $props();
  const queryClient = useQueryClient();

  interface Line {
    key: string;
    item: Pick<InventoryItem, 'id' | 'name' | 'baseUnit' | 'displayUnit' | 'units' | 'stockBase'>;
    qty: string;
    unit: string;
    price: string;
    /** RX-03: ordered by catalog variant (the server resolves the stock item). */
    variant?: { catalogItemId: string; variantId: string | null; label: string };
    /** RX-03: HSN and GST rate ('' = the server's default). */
    hsn: string;
    gst: string;
    showTax: boolean;
  }

  /** RX-03: GST rate choices; '' = worked out by the server. */
  const gstOptions = $derived([
    { value: '', label: m.inv_po_gst_auto() },
    ...PURCHASE_GST_RATES.map((r) => ({ value: String(r), label: `${r} %` })),
  ]);

  // The form starts from the draft (or the prefill) once; edits are local.
  const init = untrack(() => ({
    supplierId: draft?.supplier?.id ?? prefillSupplierId ?? '',
    orderDate: draft?.orderDate ?? dateKey(Date.now(), { timeZone: p.timezone }),
    expectedDate: draft?.expectedDate ?? '',
    notes: draft?.notes ?? '',
  }));
  let supplierId = $state(init.supplierId);
  let orderDate = $state(init.orderDate);
  let expectedDate = $state(init.expectedDate);
  let notes = $state(init.notes);
  let lines = $state<Line[]>([]);
  let loadingLines = $state(true);
  let loadError = $state<string | null>(null);
  /** A line's item failed to load (not a 404): saving would drop it. */
  let linesBlocked = $state(false);
  let touched = $state(false);
  let busy = $state(false);
  let saved = $state(false);
  let dirty = $state(false);
  let error = $state<string | null>(null);
  let supplierError = $state<string | null>(null);
  let dateError = $state<{ field: string; message: string } | null>(null);
  let lineErrors = $state<Record<number, { unit?: string; item?: string; tax?: string }>>({});
  let confirmSend = $state(false);
  let attemptKey = crypto.randomUUID();

  const defaultUnit = (i: Pick<InventoryItem, 'units' | 'displayUnit'>) =>
    i.units.find((u) => u.isPurchaseDefault)?.name ?? i.displayUnit;
  const unitsOf = (i: Line['item']) => {
    const list = entryUnitsFor(i.baseUnit, i.units);
    return list.some((u) => u.value.toLowerCase() === i.displayUnit.toLowerCase())
      ? list
      : [{ value: i.displayUnit, label: i.displayUnit }, ...list];
  };
  const matchUnit = (i: Line['item'], u: string) =>
    unitsOf(i).find((x) => x.value.toLowerCase() === u.toLowerCase())?.value ?? u;

  // Load the items behind prefilled or draft lines (their units).
  $effect(() => {
    if (!browser) return;
    // Catalog-variant lines of a draft keep their product and variant; only
    // stock-item lines need the item (its units).
    const variantLines: Line[] = (draft?.lines ?? [])
      .filter((l) => l.catalogItemId)
      .map((l) => ({
        key: crypto.randomUUID(),
        item: {
          id: l.inventoryItemId,
          name: l.name,
          baseUnit: l.baseUnit,
          displayUnit: l.displayUnit,
          units: [],
          stockBase: '0',
        },
        qty: trimQty(l.quantity),
        unit: l.unit,
        price: priceInput(l.unitPrice),
        variant: {
          catalogItemId: l.catalogItemId!,
          variantId: l.variantId ?? null,
          label: l.description ?? l.name,
        },
        hsn: l.hsnCode ?? '',
        gst: String(Number(l.gstRate)),
        showTax: true,
      }));
    const seeds = draft
      ? draft.lines
          .filter((l) => !l.catalogItemId)
          .map((l) => ({
            id: l.inventoryItemId,
            qty: trimQty(l.quantity),
            unit: l.unit,
            price: priceInput(l.unitPrice),
            hsn: l.hsnCode ?? '',
            gst: Number(l.gstRate) > 0 ? String(Number(l.gstRate)) : '',
          }))
      : prefillItemIds.map((id) => ({ id, qty: '', unit: '', price: '', hsn: '', gst: '' }));
    if (!seeds.length) {
      lines = variantLines;
      loadingLines = false;
      return;
    }
    let cancelled = false;
    // Five at a time: an "Add to PO" from a full stock page is 25 items, and
    // the API allows 15 requests a second.
    void (async () => {
      const results: PromiseSettledResult<InventoryItem>[] = [];
      for (let i = 0; i < seeds.length; i += 5) {
        const chunk = seeds.slice(i, i + 5);
        results.push(
          ...(await Promise.allSettled(
            chunk.map((s) => fetchInventoryItem(client, p.businessId, s.id)),
          )),
        );
        if (cancelled) return;
      }
      const next: Line[] = [];
      let failed = false;
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          if (!(r.reason instanceof ApiError && r.reason.status === 404)) failed = true;
          return;
        }
        if (!r.value.isActive) return;
        const s = seeds[i]!;
        next.push({
          key: crypto.randomUUID(),
          item: r.value,
          qty: s.qty,
          unit: s.unit ? matchUnit(r.value, s.unit) : defaultUnit(r.value),
          price: s.price,
          hsn: s.hsn,
          gst: s.gst,
          showTax: !!(s.hsn || s.gst),
        });
      });
      linesBlocked = failed;
      loadError = failed
        ? m.inv_po_lines_failed()
        : next.length < seeds.length
          ? m.inv_po_lines_archived()
          : null;
      lines = [...next, ...variantLines];
      loadingLines = false;
    })();
    return () => {
      cancelled = true;
    };
  });

  // Add-line search (server-searched, not capped).
  let query = $state('');
  let pick = $state('');
  const candidates = createQuery(() => ({
    queryKey: inventoryKeys.list(p.businessId, { q: query || undefined, limit: 25 }),
    queryFn: () =>
      fetchInventoryList(client, p.businessId, { q: query || undefined, limit: 25, offset: 0 }),
    enabled: browser,
    staleTime: 15_000,
  }));
  const candidateOptions = $derived(
    (candidates.data?.items ?? [])
      .filter((i) => !lines.some((l) => l.item.id === i.id))
      .map((i) => ({
        value: i.id,
        label: i.name,
        hint: m.inv_on_hand_qty({ qty: formatQuantity(i.stockBase, i.baseUnit, i.displayUnit) }),
      })),
  );
  function add(id: string) {
    const item = candidates.data?.items.find((i) => i.id === id);
    if (!item) return;
    lines = [
      ...lines,
      {
        key: crypto.randomUUID(),
        item,
        qty: '',
        unit: defaultUnit(item),
        price: '',
        hsn: '',
        gst: '',
        showTax: false,
      },
    ];
    dirty = true;
    queueMicrotask(() => (pick = ''));
  }

  // ── RX-03: size × colour grid entry ───────────────────────────────────
  let productQuery = $state('');
  let productPick = $state('');
  const products = createQuery(() => ({
    queryKey: purchasingKeys.poCatalog(p.businessId, productQuery),
    queryFn: () => fetchPoCatalogItems(client, p.businessId, productQuery || undefined),
    enabled: browser,
    staleTime: 15_000,
  }));
  const productOptions = $derived(
    (products.data ?? []).map((i) => ({
      value: i.id,
      label: i.name,
      hint: [i.styleCode, i.variantCount ? m.inv_po_variant_count({ count: i.variantCount }) : null]
        .filter(Boolean)
        .join(' · '),
    })),
  );
  /**
   * CQ-17b: "Add by size and colour" only for a catalogue with variants
   * (latched once any product shows some), or a draft already ordered so.
   */
  let catalogHasVariants = $state(false);
  $effect(() => {
    if ((products.data ?? []).some((i) => i.variantCount > 0)) catalogHasVariants = true;
  });
  const showVariantGrid = $derived(catalogHasVariants || lines.some((l) => !!l.variant));
  let gridOpen = $state(false);
  let gridLoading = $state(false);
  let gridError = $state<string | null>(null);
  let grid = $state<PoCatalogGrid | null>(null);
  /** Variant id (or '' for an item without variants) → quantity typed. */
  let gridQty = $state<Record<string, string>>({});
  let gridPrice = $state('');
  let gridGst = $state('');
  let gridHsn = $state('');

  async function openGrid(itemId: string) {
    gridOpen = true;
    gridLoading = true;
    gridError = null;
    grid = null;
    gridQty = {};
    try {
      const g = await fetchPoCatalogGrid(client, p.businessId, itemId);
      grid = g;
      gridHsn = g.item.hsnCode ?? '';
      gridGst = '';
      gridPrice = priceInput(g.variants.find((v) => v.stock?.avgCost)?.stock?.avgCost ?? null);
    } catch (e) {
      gridError = toPresentedError(e).message;
    } finally {
      gridLoading = false;
      queueMicrotask(() => (productPick = ''));
    }
  }

  /** Rows × columns of the grid: the second axis down, the first across. */
  const gridShape = $derived.by(() => {
    if (!grid) return null;
    const [across, down] = grid.axes;
    const valuesOf = (key: string | undefined) =>
      key
        ? [...new Set(grid!.variants.map((v) => v.values[key]).filter((x): x is string => !!x))]
        : [''];
    const cols = valuesOf(across?.key);
    const rows = valuesOf(down?.key);
    const cell = (row: string, col: string) =>
      grid!.variants.find(
        (v) => (!across || v.values[across.key] === col) && (!down || v.values[down.key] === row),
      ) ?? null;
    return { across, down, cols, rows, cell };
  });
  const gridKey = (id: string | null) => id ?? '';
  const gridCount = $derived(
    Object.values(gridQty).filter((q) => {
      const milli = toMilli(q.trim());
      return milli !== null && milli > 0n;
    }).length,
  );
  const gridHsnError = $derived(
    gridHsn.trim() && !/^(\d{4}|\d{6}|\d{8})$/.test(gridHsn.replace(/\s/g, ''))
      ? m.inv_po_err_hsn()
      : null,
  );
  const gridQtyError = $derived(
    Object.values(gridQty).some((q) => q.trim() && (toMilli(q.trim()) ?? -1n) <= 0n)
      ? m.inv_err_quantity_above_zero()
      : null,
  );

  function addGrid() {
    if (!grid || !gridCount || gridQtyError || gridHsnError) return;
    const g = grid;
    const added: Line[] = [];
    for (const v of g.variants) {
      const q = (gridQty[gridKey(v.id)] ?? '').trim();
      const milli = toMilli(q);
      if (!v.stock || milli === null || milli <= 0n) continue;
      const existing = lines.find(
        (l) => l.variant?.catalogItemId === g.item.id && l.variant.variantId === v.id,
      );
      if (existing) {
        existing.qty = q;
        continue;
      }
      added.push({
        key: crypto.randomUUID(),
        item: {
          id: v.stock.inventoryItemId,
          name: v.stock.name,
          baseUnit: 'pc',
          displayUnit: v.stock.unit,
          units: [],
          stockBase: '0',
        },
        qty: q,
        unit: v.stock.unit,
        price: gridPrice,
        variant: { catalogItemId: g.item.id, variantId: v.id, label: v.label },
        hsn: gridHsn,
        gst: gridGst,
        showTax: true,
      });
    }
    lines = [...lines, ...added];
    dirty = true;
    gridOpen = false;
  }
  // CQ-21 (V-33): sizes and colours of one style fold into one block,
  // closed by default; a block with a problem opens so it can be fixed.
  let openStyles = $state<Record<string, boolean>>({});
  function styleOpen(style: PoStyleEntry<Line>): boolean {
    const asked = openStyles[style.key];
    if (asked !== undefined) return asked;
    return style.items.some(
      (x) =>
        !!lineErrors[x.index] ||
        (touched && (!!qtyProblem(x.line) || !!priceProblem(x.line) || !!hsnProblem(x.line))),
    );
  }
  function setStyleTax(style: PoStyleEntry<Line>, field: 'hsn' | 'gst', value: string) {
    for (const x of style.items) x.line[field] = value;
    touch();
  }
  function remove(key: string) {
    lines = lines.filter((l) => l.key !== key);
    lineErrors = {};
    dirty = true;
  }

  const qtyProblem = (l: Line) => {
    const milli = toMilli(l.qty.trim());
    if (!l.qty.trim() || milli === null) return m.inv_err_enter_quantity();
    if (milli <= 0n) return m.inv_err_quantity_above_zero();
    return null;
  };
  const linesError = $derived(touched && !lines.length ? m.inv_po_err_no_lines() : null);

  // QA INV-3: a running value as lines are typed. An estimate only (never
  // sent): the server prices the order and adds GST on save. A supplier
  // without a GSTIN charges no GST (QA INV-2), as the server decides too.
  const supplierQ = createQuery(() => ({
    queryKey: purchasingKeys.supplier(p.businessId, supplierId),
    queryFn: () => fetchSupplier(client, p.businessId, supplierId),
    enabled: browser && access.seeCost && !!supplierId,
  }));
  const supplierNoGst = $derived(
    !!supplierId && !!supplierQ.data && gstinMissing(supplierQ.data.taxId),
  );
  const running = $derived.by(() => {
    let paise = 0;
    let unpriced = 0;
    for (const l of lines) {
      if (qtyProblem(l)) continue;
      if (!l.price.trim() || !isPrice(l.price)) {
        unpriced += 1;
        continue;
      }
      paise += Math.round(Number(qtyForWire(l.qty)) * Number(priceForWire(l.price)) * 100);
    }
    return { amount: (paise / 100).toFixed(2), unpriced };
  });
  const expectedError = $derived(
    dateError?.field === 'expectedDate'
      ? dateError.message
      : touched && expectedDate && orderDate && expectedDate < orderDate
        ? m.inv_po_err_expected_before()
        : null,
  );
  const orderDateError = $derived(
    dateError?.field === 'orderDate'
      ? dateError.message
      : touched && !orderDate
        ? m.inv_po_err_order_date()
        : null,
  );
  const sendSupplierError = $derived(supplierError);
  const priceProblem = (l: Line) =>
    l.price.trim() && !isPrice(l.price) ? m.inv_po_err_price() : null;
  const hsnProblem = (l: Line) =>
    l.hsn.trim() && !/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn.replace(/\s/g, ''))
      ? m.inv_po_err_hsn()
      : null;
  const valid = $derived(
    lines.length > 0 &&
      lines.every((l) => !qtyProblem(l) && !priceProblem(l) && !hsnProblem(l)) &&
      !!orderDate &&
      !expectedError,
  );

  function payloadLines() {
    return lines.map((l) => ({
      ...(l.variant
        ? {
            catalogItemId: l.variant.catalogItemId,
            ...(l.variant.variantId ? { variantId: l.variant.variantId } : {}),
          }
        : { inventoryItemId: l.item.id, unit: l.unit }),
      quantity: qtyForWire(l.qty),
      ...(access.seeCost && l.price.trim() ? { unitPrice: priceForWire(l.price) } : {}),
      ...(l.hsn.trim() ? { hsnCode: l.hsn.replace(/\s/g, '') } : {}),
      ...(l.gst !== '' ? { gstRate: Number(l.gst) } : {}),
    }));
  }

  function mapError(e: unknown) {
    if (e instanceof ApiError) {
      const d = (e.details ?? {}) as { index?: number; field?: string };
      if (e.code === 'INVENTORY_ITEM_INVALID' && typeof d.index === 'number') {
        lineErrors = { [d.index]: { item: e.message } };
        return;
      }
      if (e.code === 'UNIT_INCOMPATIBLE' && typeof d.index === 'number') {
        lineErrors = { [d.index]: { unit: e.message } };
        return;
      }
      if (
        (e.code === 'PO_VARIANT_NO_STOCK_LINK' || e.code === 'PO_CATALOG_ITEM_INVALID') &&
        typeof d.index === 'number'
      ) {
        lineErrors = { [d.index]: { item: e.message } };
        return;
      }
      if (e.code === 'PO_TAX_INVALID' && typeof d.index === 'number') {
        lineErrors = { [d.index]: { tax: e.message } };
        if (lines[d.index]) lines[d.index]!.showTax = true;
        return;
      }
      if (e.code === 'SUPPLIER_INVALID' || e.code === 'PO_SUPPLIER_REQUIRED') {
        supplierError = e.message;
        return;
      }
      if (e.code === 'PO_DATES_INVALID') {
        dateError = { field: d.field ?? 'expectedDate', message: e.message };
        return;
      }
    }
    error = toPresentedError(e).message;
  }

  async function save(send: boolean) {
    touched = true;
    error = null;
    supplierError = null;
    dateError = null;
    lineErrors = {};
    if (!valid || busy || linesBlocked) return;
    if (send && !supplierId) {
      supplierError = m.inv_po_err_supplier_send();
      return;
    }
    busy = true;
    try {
      let po: PurchaseOrder;
      if (draft) {
        po = await updatePurchaseOrder(client, p.businessId, draft.id, {
          // Only a changed supplier: an archived one already on the draft stays.
          ...((supplierId || null) !== (draft.supplier?.id ?? null)
            ? { supplierId: supplierId || null }
            : {}),
          orderDate,
          expectedDate: expectedDate || null,
          notes: notes.trim() || null,
          items: payloadLines(),
        });
        if (send) po = await sendPurchaseOrder(client, p.businessId, draft.id);
      } else {
        po = await createPurchaseOrder(client, p.businessId, {
          ...(supplierId ? { supplierId } : {}),
          status: send ? 'sent' : 'draft',
          orderDate,
          ...(expectedDate ? { expectedDate } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          items: payloadLines(),
          idempotencyKey: attemptKey,
        });
      }
      attemptKey = crypto.randomUUID();
      await invalidatePurchasing(queryClient, p.businessId);
      saved = true;
      toast.success(
        send
          ? m.inv_po_toast_sent({ number: po.orderNumber })
          : m.inv_po_toast_draft({ number: po.orderNumber }),
      );
      // CQ-17b: "sent" only marks it; the PO page then offers to tell the supplier.
      await goto(
        `${p.tenant}/inventory/purchase-orders/${po.id}${send && po.status === 'sent' ? `?${TELL_PARAM}=1` : ''}`,
      );
    } catch (e) {
      mapError(e);
    } finally {
      busy = false;
      confirmSend = false;
    }
  }

  beforeNavigate((navigation) => {
    if (dirty && !saved && !busy && navigation.type !== 'leave') {
      if (!confirm(m.inv_po_confirm_discard())) navigation.cancel();
    }
  });
  const touch = () => (dirty = true);
</script>

{#snippet lineRow(line: Line, i: number, inGroup: string | null, groupTax: boolean)}
  {@const qErr = touched ? qtyProblem(line) : null}
  {@const errs = lineErrors[i]}
  <li
    class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 py-4 @md:grid-cols-[minmax(0,1fr)_7rem_7.5rem_auto] @xl:grid-cols-[minmax(0,1fr)_7rem_7.5rem_9rem_auto]"
  >
    <div class="flex min-w-0 flex-col gap-0.5 pt-2.5 @max-md:col-start-1">
      <span class="truncate text-[0.9375rem] font-medium text-foreground"
        >{inGroup ?? line.variant?.label ?? line.item.name}</span
      >
      <span class="text-xs text-muted-foreground tabular-nums"
        >{line.variant
          ? m.inv_po_stock_item({ name: line.item.name })
          : m.inv_on_hand_qty({
              qty: formatQuantity(line.item.stockBase, line.item.baseUnit, line.item.displayUnit),
            })}</span
      >
      {#if errs?.item}<span class="text-xs text-destructive">{errs.item}</span>{/if}
      {#if !line.showTax && !groupTax}
        <Button
          variant="link"
          class="h-auto min-h-11 self-start px-0 text-xs"
          onclick={() => (line.showTax = true)}>{m.inv_po_add_tax()}</Button
        >
      {/if}
    </div>
    <Field.Root invalid={!!qErr} class="@max-md:col-span-2 @max-md:row-start-2">
      <Field.Label class="sr-only">{m.inv_po_qty_of({ name: line.item.name })}</Field.Label>
      <Input
        bind:value={line.qty}
        inputmode="decimal"
        autocomplete="off"
        placeholder={m.inv_qty_placeholder()}
        class="text-right tabular-nums"
      />
      <Field.Error message={qErr ?? undefined} />
    </Field.Root>
    <Field.Root invalid={!!errs?.unit} class="@max-md:row-start-2">
      <Field.Label class="sr-only">{m.inv_count_unit_for({ name: line.item.name })}</Field.Label>
      {#if line.variant}
        <span class="flex h-11 items-center text-sm text-muted-foreground">{line.unit}</span>
      {:else}
        <Select
          bind:value={() => line.unit, (v) => ((line.unit = v), touch())}
          options={unitsOf(line.item)}
        />
      {/if}
      <Field.Error message={errs?.unit} />
    </Field.Root>
    {#if access.seeCost}
      {@const pErr = touched ? priceProblem(line) : null}
      <Field.Root invalid={!!pErr} class="@max-xl:col-span-2 @max-xl:row-start-3 @xl:col-auto">
        <Field.Label class="sr-only"
          >{m.inv_po_price_per({ unit: line.unit, name: line.item.name })}</Field.Label
        >
        <MoneyInput
          bind:value={line.price}
          currency={p.currency}
          placeholder={m.inv_avg_cost_placeholder()}
          decimals={4}
          class="text-right"
        />
        <Field.Error message={pErr ?? undefined} />
      </Field.Root>
    {/if}
    <IconButton
      icon="trash"
      label={m.inv_remove_name({ name: line.variant?.label ?? line.item.name })}
      variant="ghost"
      class="col-start-2 row-start-1 @md:col-start-auto @md:row-start-auto"
      onclick={() => remove(line.key)}
    />
    {#if line.showTax && !groupTax}
      {@const hErr = hsnProblem(line) ?? errs?.tax}
      <div class="col-span-full grid max-w-md grid-cols-2 gap-3">
        <Field.Root invalid={!!hErr}>
          <Field.Label>{m.inv_po_hsn()}</Field.Label>
          <Input
            bind:value={line.hsn}
            inputmode="numeric"
            maxlength={8}
            autocomplete="off"
            placeholder={m.inv_po_hsn_placeholder()}
          />
          <Field.Error message={hErr ?? undefined} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.inv_po_gst_rate()}</Field.Label>
          <Select
            bind:value={() => line.gst, (v) => ((line.gst = v), touch())}
            options={gstOptions}
          />
        </Field.Root>
      </div>
    {/if}
  </li>
{/snippet}

<form
  class="flex flex-col gap-10"
  novalidate
  oninput={touch}
  onsubmit={(e) => {
    e.preventDefault();
    void save(false);
  }}
>
  <section aria-labelledby="po-who" class="grid gap-6 xl:grid-cols-[14rem_minmax(0,1fr)]">
    <div class="flex flex-col gap-1">
      <h2 id="po-who" class="text-base font-semibold text-foreground">{m.inv_po_who_title()}</h2>
      <p class="text-sm text-muted-foreground">{m.inv_po_who_lead()}</p>
    </div>
    <div class="flex max-w-2xl flex-col gap-5">
      <Field.Root invalid={!!sendSupplierError}>
        <Field.Label>{m.inv_supplier()}</Field.Label>
        <SupplierPicker
          bind:value={() => supplierId, (v) => ((supplierId = v), (supplierError = null), touch())}
          businessId={p.businessId}
          {client}
          canCreate={access.manageSuppliers}
          current={draft?.supplier ?? null}
        />
        <Field.Description>{m.inv_po_supplier_help()}</Field.Description>
        <Field.Error message={sendSupplierError ?? undefined} />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!orderDateError} required>
          <Field.Label>{m.inv_po_order_date()}</Field.Label>
          <Input type="date" bind:value={orderDate} />
          <Field.Error message={orderDateError ?? undefined} />
        </Field.Root>
        <Field.Root invalid={!!expectedError}>
          <Field.Label>{m.inv_expected()}</Field.Label>
          <Input type="date" bind:value={expectedDate} min={orderDate || undefined} />
          <Field.Error message={expectedError ?? undefined} />
        </Field.Root>
      </div>
    </div>
  </section>

  <section
    aria-labelledby="po-lines"
    class="grid gap-6 border-t pt-8 xl:grid-cols-[14rem_minmax(0,1fr)]"
  >
    <div class="flex flex-col gap-1">
      <h2 id="po-lines" class="text-base font-semibold text-foreground">{m.inv_po_what_title()}</h2>
      <p class="text-sm text-muted-foreground">
        {access.seeCost
          ? m.inv_po_what_lead_cost({ vertical: businessVertical() })
          : m.inv_po_what_lead({ vertical: businessVertical() })}
      </p>
    </div>
    <div class="flex min-w-0 flex-col gap-4">
      {#if loadingLines}
        <div class="divide-y border-y">
          {#each [0, 1] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-11 w-28" /><Skeleton
                class="h-11 w-24"
              />
            </div>
          {/each}
        </div>
      {:else}
        {#if loadError}<Alert tone={linesBlocked ? 'destructive' : 'warning'}>{loadError}</Alert
          >{/if}
        {#if lines.length}
          <ul class="@container divide-y border-y" aria-label={m.inv_lines()}>
            {#each groupPoLines(lines) as entry (entry.key)}
              {#if entry.kind === 'line'}
                {@render lineRow(entry.line, entry.index, null, false)}
              {:else}
                {@const open = styleOpen(entry)}
                {@const shared = taxShared(entry)}
                <li class="flex flex-col gap-3 py-4" data-po-style={entry.catalogItemId}>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span class="truncate text-[0.9375rem] font-medium text-foreground"
                        >{entry.name}</span
                      >
                      <span class="text-xs text-muted-foreground"
                        >{m.inv_po_style_count({
                          count: entry.items.length,
                          shown: String(entry.items.length),
                        })}</span
                      >
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={open}
                      aria-controls="po-style-{entry.catalogItemId}"
                      onclick={() => (openStyles[entry.key] = !open)}
                    >
                      <Icon name="chevron-down" size={16} class={open ? 'rotate-180' : ''} />{open
                        ? m.inv_po_style_hide()
                        : m.inv_po_style_show({ count: entry.items.length })}
                    </Button>
                  </div>
                  {#if shared}
                    {@const first = entry.items[0]!.line}
                    {@const hErr = hsnProblem(first) ?? lineErrors[entry.items[0]!.index]?.tax}
                    <div class="grid max-w-md grid-cols-2 gap-3">
                      <Field.Root invalid={!!hErr}>
                        <Field.Label>{m.inv_po_hsn()}</Field.Label>
                        <Input
                          bind:value={() => first.hsn, (v) => setStyleTax(entry, 'hsn', v)}
                          inputmode="numeric"
                          maxlength={8}
                          autocomplete="off"
                          placeholder={m.inv_po_hsn_placeholder()}
                        />
                        <Field.Description>{m.inv_po_style_tax_hint()}</Field.Description>
                        <Field.Error message={hErr ?? undefined} />
                      </Field.Root>
                      <Field.Root>
                        <Field.Label>{m.inv_po_gst_rate()}</Field.Label>
                        <Select
                          bind:value={() => first.gst, (v) => setStyleTax(entry, 'gst', v)}
                          options={gstOptions}
                        />
                      </Field.Root>
                    </div>
                  {/if}
                  {#if open}
                    <ul
                      id="po-style-{entry.catalogItemId}"
                      class="divide-y border-t"
                      aria-label={entry.name}
                    >
                      {#each entry.items as it (it.line.key)}
                        {@render lineRow(it.line, it.index, it.variantLabel, shared)}
                      {/each}
                    </ul>
                  {/if}
                </li>
              {/if}
            {/each}
          </ul>
        {/if}
        <Field.Root invalid={!!linesError}>
          <Field.Label class={lines.length ? 'sr-only' : ''}>{m.inv_po_add_an_item()}</Field.Label>
          <Combobox
            options={candidateOptions}
            bind:value={pick}
            placeholder={m.inv_po_search_items()}
            emptyText={candidates.isError
              ? m.inv_search_error()
              : candidates.isPending
                ? m.inv_searching()
                : query
                  ? m.inv_nothing_called({ q: query })
                  : m.inv_po_every_item_added()}
            onSearch={(q) => (query = q.trim())}
            onValueChange={(v) => v && add(v)}
            class="max-w-xl"
          />
          <Field.Error message={linesError ?? undefined} />
        </Field.Root>
        {#if showVariantGrid}<Field.Root data-po-variant-grid>
            <Field.Label>{m.inv_po_add_by_variant()}</Field.Label>
            <Combobox
              options={productOptions}
              bind:value={productPick}
              placeholder={m.inv_po_search_products()}
              emptyText={products.isError
                ? m.inv_search_error()
                : products.isPending
                  ? m.inv_searching()
                  : m.inv_nothing_called({ q: productQuery })}
              onSearch={(q) => (productQuery = q.trim())}
              onValueChange={(v) => v && openGrid(v)}
              class="max-w-xl"
            />
            <Field.Description>{m.inv_po_add_by_variant_help()}</Field.Description>
          </Field.Root>{/if}
        {#if lines.length}
          <p class="text-sm text-muted-foreground">
            {m.inv_po_lines_count({ count: lines.length })}
          </p>
          {#if access.seeCost}
            <div class="flex flex-col gap-1">
              <p class="text-sm font-medium text-foreground tabular-nums">
                {m.inv_po_running_value({ amount: formatMoney(running.amount, p.currency) })}
              </p>
              <p class="text-xs text-muted-foreground">
                {[
                  supplierNoGst ? m.inv_po_running_no_gst() : m.inv_po_running_gst_later(),
                  running.unpriced ? m.inv_po_running_unpriced() : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            </div>
          {/if}
        {/if}
      {/if}
    </div>
  </section>

  <section
    aria-labelledby="po-notes"
    class="grid gap-6 border-t pt-8 xl:grid-cols-[14rem_minmax(0,1fr)]"
  >
    <div class="flex flex-col gap-1">
      <h2 id="po-notes" class="text-base font-semibold text-foreground">{m.inv_notes()}</h2>
      <p class="text-sm text-muted-foreground">{m.inv_po_notes_lead()}</p>
    </div>
    <Field.Root class="max-w-2xl">
      <Field.Label class="sr-only">{m.inv_notes()}</Field.Label>
      <Textarea
        bind:value={notes}
        rows={3}
        maxlength={PURCHASE_ORDER_NOTES_MAX}
        placeholder={m.inv_po_notes_placeholder()}
      />
    </Field.Root>
  </section>

  {#if error}<Alert tone="destructive" class="max-w-2xl">{error}</Alert>{/if}

  <div
    class="sticky bottom-[var(--shell-bottom-inset,0px)] z-20 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-1 py-3.5 backdrop-blur supports-[backdrop-filter]:bg-background/80"
  >
    <div class="flex w-full items-center justify-end gap-2">
      <Button
        variant="ghost"
        href={draft
          ? `${p.tenant}/inventory/purchase-orders/${draft.id}`
          : `${p.tenant}/inventory/purchase-orders`}
        class="mr-auto max-sm:hidden">{m.common_cancel()}</Button
      >
      <Button
        type="submit"
        variant="outline"
        loading={busy && !confirmSend}
        disabled={busy || linesBlocked}>{m.inv_po_save_draft()}</Button
      >
      <Button
        disabled={busy || linesBlocked}
        onclick={() => {
          touched = true;
          if (!valid) return;
          if (!supplierId) {
            supplierError = m.inv_po_err_supplier_send();
            return;
          }
          confirmSend = true;
        }}><Icon name="check" size={16} />{m.inv_po_save_send()}</Button
      >
    </div>
  </div>
</form>

<ConfirmDialog
  bind:open={confirmSend}
  title={m.inv_po_send_title()}
  description={m.inv_po_send_desc()}
  confirmLabel={m.inv_po_save_send()}
  {busy}
  onConfirm={() => save(true)}
/>

<Dialog.Root bind:open={gridOpen}>
  <Dialog.Content class="max-w-3xl">
    <Dialog.Header>
      <Dialog.Title>{grid?.item.name ?? m.inv_po_add_by_variant()}</Dialog.Title>
      <Dialog.Description>{m.inv_po_grid_desc()}</Dialog.Description>
    </Dialog.Header>
    {#if gridLoading}
      <div class="flex flex-col gap-3">
        <div class="flex gap-2">
          <Skeleton class="h-4 w-20" />{#each [0, 1, 2, 3, 4] as i (i)}<Skeleton
              class="h-4 w-12"
            />{/each}
        </div>
        {#each [0, 1, 2] as r (r)}
          <div class="flex items-center gap-2">
            <Skeleton class="h-4 w-20" />{#each [0, 1, 2, 3, 4] as i (i)}<Skeleton
                class="h-11 w-16"
              />{/each}
          </div>
        {/each}
      </div>
    {:else if gridError}
      <Alert tone="destructive">{gridError}</Alert>
    {:else if grid && gridShape}
      {@const shape = gridShape}
      <Table.Root caption={m.inv_po_grid_caption({ name: grid.item.name })}>
        {#if shape.across}
          <Table.Header>
            <tr>
              <Table.Head>{shape.down?.label ?? ''}</Table.Head>
              {#each shape.cols as col (col)}
                <Table.Head class="text-center">{col}</Table.Head>
              {/each}
            </tr>
          </Table.Header>
        {/if}
        <Table.Body>
          {#each shape.rows as row (row)}
            <Table.Row>
              <Table.Head scope="row" class="text-foreground">{row || grid.item.name}</Table.Head>
              {#each shape.cols as col (col)}
                {@const v = shape.cell(row, col)}
                <Table.Cell class="px-1">
                  {#if v && v.stock}
                    <Field.Root>
                      <Field.Label class="sr-only">{m.inv_po_qty_of({ name: v.label })}</Field.Label
                      >
                      <Input
                        bind:value={
                          () => gridQty[gridKey(v.id)] ?? '',
                          (x) => (gridQty = { ...gridQty, [gridKey(v.id)]: x })
                        }
                        inputmode="decimal"
                        autocomplete="off"
                        placeholder="0"
                        class="w-16 text-right tabular-nums"
                      />
                    </Field.Root>
                  {:else if v}
                    <span class="block text-center text-xs text-muted-foreground"
                      >{m.inv_po_grid_not_linked()}</span
                    >
                  {:else}
                    <span class="block text-center text-muted-foreground">—</span>
                  {/if}
                </Table.Cell>
              {/each}
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
      {#if gridQtyError}<Alert tone="destructive">{gridQtyError}</Alert>{/if}
      {#if grid.variants.some((v) => !v.stock)}
        <p class="text-xs text-muted-foreground">{m.inv_po_grid_unlinked_help()}</p>
      {/if}
      <div class="grid gap-4 sm:grid-cols-3">
        {#if access.seeCost}
          <Field.Root>
            <Field.Label>{m.inv_po_grid_price()}</Field.Label>
            <MoneyInput
              bind:value={gridPrice}
              currency={p.currency}
              placeholder={m.inv_avg_cost_placeholder()}
              decimals={4}
              class="text-right"
            />
          </Field.Root>
        {/if}
        <Field.Root invalid={!!gridHsnError}>
          <Field.Label>{m.inv_po_hsn()}</Field.Label>
          <Input
            bind:value={gridHsn}
            inputmode="numeric"
            maxlength={8}
            autocomplete="off"
            placeholder={m.inv_po_hsn_placeholder()}
          />
          <Field.Error message={gridHsnError ?? undefined} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.inv_po_gst_rate()}</Field.Label>
          <Select bind:value={gridGst} options={gstOptions} />
        </Field.Root>
      </div>
    {/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (gridOpen = false)}>{m.common_cancel()}</Button>
      <Button disabled={!gridCount || !!gridQtyError || !!gridHsnError} onclick={addGrid}
        >{m.inv_po_grid_add({ count: gridCount })}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
