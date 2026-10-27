<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    ApiError,
    createGoodsReceipt,
    dateKey,
    formatMoney,
    invalidatePurchasing,
    isPrice,
    priceForWire,
    qtyForWire,
    toMilli,
    toPresentedError,
    type DirectReceiptLineInput,
    type GoodsReceiptLookup,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { priceInput, trimQty } from '$lib/inventory/purchasing';
  import GrnDetailsFields from '$lib/inventory/GrnDetailsFields.svelte';
  import ReceiptScanField from '$lib/inventory/ReceiptScanField.svelte';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Receive without a purchase order (RX-04): a delivery from a supplier
   * that came without a PO, with the price the supplier billed. Each scan
   * (variant barcode or SKU) adds its stock item or counts one more; the
   * supplier invoice and freight/other charges go on the receipt. The
   * totals shown are a preview: the server prices and spreads everything
   * again. One submit in flight, one idempotency key per attempt.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  interface Row {
    key: string;
    hit: GoodsReceiptLookup;
    qty: string;
    cost: string;
    damaged: string;
  }
  let rows = $state<Row[]>([]);
  let supplierId = $state('');
  let invoiceNo = $state('');
  let invoiceDate = $state('');
  let freight = $state('');
  let other = $state('');
  let basis = $state<'value' | 'qty'>('value');
  let note = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state(crypto.randomUUID());
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');

  const label = (h: GoodsReceiptLookup) => h.description ?? h.name;
  const plusOne = (v: string) => {
    const now = toMilli(v.trim() || '0') ?? 0n;
    return trimQty(String(Number(now + 1000n) / 1000));
  };

  function onScan(hit: GoodsReceiptLookup): null {
    const same = rows.find((r) => r.hit.inventoryItemId === hit.inventoryItemId);
    if (same) same.qty = plusOne(same.qty);
    else
      rows.push({
        key: hit.inventoryItemId,
        hit,
        qty: '1',
        cost: priceInput(hit.lastUnitCost),
        damaged: '',
      });
    return null;
  }

  function rowProblem(r: Row): string | null {
    const q = r.qty.trim();
    const dmg = r.damaged.trim();
    if (q && toMilli(q) === null) return m.inv_receive_err_scale({ vertical: businessVertical() });
    if (dmg && toMilli(dmg) === null)
      return m.inv_receive_err_scale({ vertical: businessVertical() });
    if (!q && !dmg) return m.inv_grn_err_qty();
    if (Number(q || 0) <= 0 && Number(dmg || 0) <= 0) return m.inv_grn_err_qty();
    if (!isPrice(r.cost)) return m.inv_po_err_price();
    return null;
  }
  const isPriceIssue = (problem: string | null) => problem === m.inv_po_err_price();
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
      supplierId ? null : m.inv_grn_err_supplier(),
      rows.length ? null : m.inv_grn_err_no_lines(),
      ...rows.map(rowProblem),
      chargeError,
      invoiceDateError,
    ].filter(Boolean),
  );

  /** Preview only (the server recomputes): Σ qty × price and the charges. */
  const goods = $derived(
    rows.reduce((s, r) => s + (isPrice(r.cost) ? Number(r.qty || 0) * Number(r.cost) : 0), 0),
  );
  const charges = $derived(
    (isPrice(freight) ? Number(freight) : 0) + (isPrice(other) ? Number(other) : 0),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy || !p || problems.length) return;
    busy = true;
    try {
      const lines: DirectReceiptLineInput[] = rows.map((r) => ({
        ...(r.hit.catalogItemId
          ? {
              catalogItemId: r.hit.catalogItemId,
              ...(r.hit.variantId ? { variantId: r.hit.variantId } : {}),
            }
          : { inventoryItemId: r.hit.inventoryItemId }),
        unit: r.hit.unit,
        quantity: r.qty.trim() ? qtyForWire(r.qty) : 0,
        unitCost: priceForWire(r.cost),
        ...(r.damaged.trim() ? { damagedQuantity: qtyForWire(r.damaged) } : {}),
      }));
      const fr = freight.trim() ? priceForWire(freight) : 0;
      const ot = other.trim() ? priceForWire(other) : 0;
      const res = await createGoodsReceipt(client, p.businessId, {
        supplierId,
        lines,
        idempotencyKey: attemptKey,
        ...(invoiceNo.trim() ? { supplierInvoiceNo: invoiceNo.trim() } : {}),
        ...(invoiceDate ? { supplierInvoiceDate: invoiceDate } : {}),
        ...(fr > 0 ? { freightAmount: fr } : {}),
        ...(ot > 0 ? { otherCharges: ot } : {}),
        ...(fr > 0 || ot > 0 ? { landedBasis: basis } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(
        res.idempotentReplay
          ? m.inv_receive_toast_replay()
          : m.inv_grn_toast_saved({ number: res.receipt.grnNumber }),
      );
      await goto(`${p.tenant}/inventory/goods-received/${res.receipt.id}`);
    } catch (e) {
      error = toPresentedError(e).message;
      if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
        attemptKey = crypto.randomUUID();
      }
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>{m.inv_grn_new_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.directReceipt}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled' ? m.inv_po_off_body() : m.inv_grn_forbidden_direct()}
  />
{:else}
  <form class="flex flex-col gap-10 pb-28 sm:pb-8" onsubmit={submit} novalidate>
    <div class="flex flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/inventory/goods-received`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.inv_tab_goods_received()}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.inv_grn_new_title()}
      </h1>
      <p class="text-sm text-muted-foreground">{m.inv_grn_new_lead()}</p>
    </div>

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="grn-supplier">
      <h2 id="grn-supplier" class="sr-only">{m.inv_supplier()}</h2>
      <Field.Root invalid={touched && !supplierId} required>
        <Field.Label>{m.inv_supplier()}</Field.Label>
        <SupplierPicker
          bind:value={supplierId}
          businessId={p.businessId}
          {client}
          canCreate={access.manageSuppliers}
        />
        <Field.Error message={touched && !supplierId ? m.inv_grn_err_supplier() : undefined} />
      </Field.Root>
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
    </section>

    <section class="flex flex-col gap-4" aria-labelledby="grn-items">
      <h2 id="grn-items" class="text-base font-semibold text-foreground">{m.inv_grn_lines()}</h2>
      <div class="max-w-2xl">
        <ReceiptScanField {client} businessId={p.businessId} onFound={onScan} />
      </div>
      {#if !rows.length}
        <p class="border-y py-8 text-sm text-muted-foreground">
          {touched ? m.inv_grn_err_no_lines() : m.inv_grn_no_lines()}
        </p>
      {:else}
        <Table.Root caption={m.inv_grn_lines()} class="max-md:hidden">
          <Table.Header>
            <Table.Row>
              <Table.Head>{m.inv_grn_col_item()}</Table.Head>
              <Table.Head>{m.inv_grn_col_qty()}</Table.Head>
              <Table.Head>{m.inv_grn_col_price()}</Table.Head>
              <Table.Head>{m.inv_grn_col_damaged()}</Table.Head>
              <Table.Head><span class="sr-only">{m.inv_grn_remove_col()}</span></Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each rows as r, i (r.key)}
              {@const problem = touched ? rowProblem(r) : null}
              {@const errId = `grn-row-${r.key}-err`}
              <Table.Row>
                <Table.Cell>
                  <span class="flex flex-col gap-0.5">
                    <span class="font-medium">{label(r.hit)}</span>
                    <span class="text-xs text-muted-foreground"
                      >{r.hit.unit}{#if problem}<span id={errId} class="text-destructive">
                          · {problem}</span
                        >{/if}</span
                    >
                  </span>
                </Table.Cell>
                <Table.Cell class="w-32">
                  <Input
                    bind:value={r.qty}
                    inputmode="decimal"
                    autocomplete="off"
                    aria-label={m.inv_grn_qty_label({ name: label(r.hit), unit: r.hit.unit })}
                    aria-invalid={!!problem && !isPriceIssue(problem)}
                    aria-describedby={problem && !isPriceIssue(problem) ? errId : undefined}
                    class="h-12 tabular-nums"
                  />
                </Table.Cell>
                <Table.Cell class="w-40">
                  <MoneyInput
                    bind:value={r.cost}
                    currency={p.currency}
                    decimals={4}
                    aria-label={m.inv_price_per({ unit: r.hit.unit })}
                    aria-invalid={isPriceIssue(problem)}
                    aria-describedby={isPriceIssue(problem) ? errId : undefined}
                    class="h-12"
                  />
                </Table.Cell>
                <Table.Cell class="w-28">
                  <Input
                    bind:value={r.damaged}
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="0"
                    aria-label={m.inv_grn_damaged_label({ unit: r.hit.unit })}
                    class="h-12 tabular-nums"
                  />
                </Table.Cell>
                <Table.Cell class="w-12">
                  <IconButton
                    icon="trash"
                    variant="ghost"
                    label={m.inv_remove_name({ name: label(r.hit) })}
                    onclick={() => rows.splice(i, 1)}
                  />
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
        <ul class="divide-y border-y md:hidden" aria-label={m.inv_grn_lines()}>
          {#each rows as r, i (r.key)}
            {@const problem = touched ? rowProblem(r) : null}
            <li class="flex flex-col gap-3 py-4">
              <div class="flex items-start justify-between gap-3">
                <span class="flex min-w-0 flex-col gap-0.5">
                  <span class="font-medium text-foreground">{label(r.hit)}</span>
                  <span class="text-xs text-muted-foreground">{r.hit.unit}</span>
                </span>
                <IconButton
                  icon="trash"
                  variant="ghost"
                  label={m.inv_remove_name({ name: label(r.hit) })}
                  onclick={() => rows.splice(i, 1)}
                />
              </div>
              <div class="grid grid-cols-3 gap-3">
                <Field.Root invalid={!!problem && !isPriceIssue(problem)}>
                  <Field.Label>{m.inv_grn_col_qty()}</Field.Label>
                  <Input
                    bind:value={r.qty}
                    inputmode="decimal"
                    autocomplete="off"
                    class="h-12 tabular-nums"
                  />
                </Field.Root>
                <Field.Root invalid={isPriceIssue(problem)}>
                  <Field.Label>{m.inv_grn_col_price()}</Field.Label>
                  <MoneyInput bind:value={r.cost} currency={p.currency} decimals={4} class="h-12" />
                </Field.Root>
                <Field.Root>
                  <Field.Label>{m.inv_grn_col_damaged()}</Field.Label>
                  <Input
                    bind:value={r.damaged}
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="0"
                    class="h-12 tabular-nums"
                  />
                </Field.Root>
              </div>
              {#if problem}<p class="text-sm font-medium text-destructive">{problem}</p>{/if}
            </li>
          {/each}
        </ul>
        {#if access.seeCost}
          <p class="text-sm text-muted-foreground tabular-nums" role="status">
            {m.inv_grn_preview({
              goods: formatMoney(goods.toFixed(2), p.currency),
              charges: formatMoney(charges.toFixed(2), p.currency),
              total: formatMoney((goods + charges).toFixed(2), p.currency),
            })}
          </p>
        {/if}
      {/if}
    </section>

    <Field.Root class="max-w-2xl">
      <Field.Label>{m.inv_receive_delivery_note()}</Field.Label>
      <Textarea
        bind:value={note}
        rows={2}
        maxlength={500}
        placeholder={m.inv_receive_note_placeholder()}
      />
    </Field.Root>

    <div
      class="flex flex-col gap-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-16 max-sm:z-20 max-sm:border-t max-sm:bg-background max-sm:px-4 max-sm:py-3"
    >
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <div class="flex gap-2">
        <Button
          type="submit"
          size="touch"
          loading={busy}
          disabled={touched && problems.length > 0}
          class="max-sm:flex-1"
        >
          {#if !busy}<Icon name="delivery" size={16} />{/if}{m.inv_grn_save()}
        </Button>
        <Button variant="outline" size="touch" href={`${p.tenant}/inventory/goods-received`}
          >{m.common_cancel()}</Button
        >
      </div>
    </div>
  </form>
{/if}
