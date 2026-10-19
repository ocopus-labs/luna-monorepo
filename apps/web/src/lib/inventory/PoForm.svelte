<script lang="ts">
  import {
    ApiError,
    createPurchaseOrder,
    dateKey,
    entryUnitsFor,
    fetchInventoryItem,
    fetchInventoryList,
    formatQuantity,
    invalidatePurchasing,
    inventoryKeys,
    isPrice,
    priceForWire,
    qtyForWire,
    sendPurchaseOrder,
    toMilli,
    toPresentedError,
    updatePurchaseOrder,
    type InventoryItem,
    type PolicyClient,
    type PurchaseOrder,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { PURCHASE_ORDER_NOTES_MAX } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Combobox,
    ConfirmDialog,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Select,
    Skeleton,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { browser } from '$app/environment';
  import { beforeNavigate, goto } from '$app/navigation';
  import type { InventoryAccess, InventoryPage } from './access';
  import { priceInput, trimQty } from './purchasing';
  import { m } from '@ocopus/i18n/messages';
  import SupplierPicker from './SupplierPicker.svelte';

  /**
   * New purchase order, or a draft's edit (PRD 09 INV-FR-22, -23; inventory-
   * brief §5.7). Lines are in the item's purchase unit ("4 Bag"), priced per
   * that unit; a blank price is the item's average cost, set by the server.
   * There is no client total: the server prices the order on save. "Save &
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
  }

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
  let lineErrors = $state<Record<number, { unit?: string; item?: string }>>({});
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
    const seeds = draft
      ? draft.lines.map((l) => ({
          id: l.inventoryItemId,
          qty: trimQty(l.quantity),
          unit: l.unit,
          price: priceInput(l.unitPrice),
        }))
      : prefillItemIds.map((id) => ({ id, qty: '', unit: '', price: '' }));
    if (!seeds.length) {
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
        });
      });
      linesBlocked = failed;
      loadError = failed
        ? m.inv_po_lines_failed()
        : next.length < seeds.length
          ? m.inv_po_lines_archived()
          : null;
      lines = next;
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
      { key: crypto.randomUUID(), item, qty: '', unit: defaultUnit(item), price: '' },
    ];
    dirty = true;
    queueMicrotask(() => (pick = ''));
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
  const valid = $derived(
    lines.length > 0 &&
      lines.every((l) => !qtyProblem(l) && !priceProblem(l)) &&
      !!orderDate &&
      !expectedError,
  );

  function payloadLines() {
    return lines.map((l) => ({
      inventoryItemId: l.item.id,
      quantity: qtyForWire(l.qty),
      unit: l.unit,
      ...(access.seeCost && l.price.trim() ? { unitPrice: priceForWire(l.price) } : {}),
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
      await goto(`${p.tenant}/inventory/purchase-orders/${po.id}`);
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
        {access.seeCost ? m.inv_po_what_lead_cost() : m.inv_po_what_lead()}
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
            {#each lines as line, i (line.key)}
              {@const qErr = touched ? qtyProblem(line) : null}
              {@const errs = lineErrors[i]}
              <li
                class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 py-4 @md:grid-cols-[minmax(0,1fr)_7rem_7.5rem_auto] @xl:grid-cols-[minmax(0,1fr)_7rem_7.5rem_9rem_auto]"
              >
                <div class="flex min-w-0 flex-col gap-0.5 pt-2.5 @max-md:col-start-1">
                  <span class="truncate text-[0.9375rem] font-medium text-foreground"
                    >{line.item.name}</span
                  >
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{m.inv_on_hand_qty({
                      qty: formatQuantity(
                        line.item.stockBase,
                        line.item.baseUnit,
                        line.item.displayUnit,
                      ),
                    })}</span
                  >
                  {#if errs?.item}<span class="text-xs text-destructive">{errs.item}</span>{/if}
                </div>
                <Field.Root invalid={!!qErr} class="@max-md:col-span-2 @max-md:row-start-2">
                  <Field.Label class="sr-only"
                    >{m.inv_po_qty_of({ name: line.item.name })}</Field.Label
                  >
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
                  <Field.Label class="sr-only"
                    >{m.inv_count_unit_for({ name: line.item.name })}</Field.Label
                  >
                  <Select
                    bind:value={() => line.unit, (v) => ((line.unit = v), touch())}
                    options={unitsOf(line.item)}
                  />
                  <Field.Error message={errs?.unit} />
                </Field.Root>
                {#if access.seeCost}
                  {@const pErr = touched ? priceProblem(line) : null}
                  <Field.Root
                    invalid={!!pErr}
                    class="@max-xl:col-span-2 @max-xl:row-start-3 @xl:col-auto"
                  >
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
                  label={m.inv_remove_name({ name: line.item.name })}
                  variant="ghost"
                  class="col-start-2 row-start-1 @md:col-start-auto @md:row-start-auto"
                  onclick={() => remove(line.key)}
                />
              </li>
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
        {#if lines.length}
          <p class="text-sm text-muted-foreground">
            {access.seeCost
              ? m.inv_po_lines_count_cost({ count: lines.length })
              : m.inv_po_lines_count({ count: lines.length })}
          </p>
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
    class="sticky bottom-24 z-20 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-1 py-3.5 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:bottom-0"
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
