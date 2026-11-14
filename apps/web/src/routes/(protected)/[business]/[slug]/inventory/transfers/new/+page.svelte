<script lang="ts">
  import {
    createTransfer,
    fetchPoCatalogItems,
    fetchTransferPartners,
    invalidateTransfers,
    purchasingKeys,
    qtyForWire,
    toMilli,
    toPresentedError,
    transferKeys,
    type CreateTransferInput,
    type GoodsReceiptLookup,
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
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { STOCK_TRANSFER_MAX_LINES, STOCK_TRANSFER_NOTE_MAX } from '@ocopus/domain/browser';
  import { inventoryPage } from '$lib/inventory/access';
  import ReceiptScanField from '$lib/inventory/ReceiptScanField.svelte';
  import TransferGridDialog, { type GridLine } from '$lib/inventory/TransferGridDialog.svelte';
  import { blockedPartnerText, outletKindLabel, trimQty } from '$lib/inventory/transfers';
  import {
    attemptScope,
    clearAttempt,
    readAttempt,
    runAttempt,
    type PendingTransferAttempt,
  } from '$lib/inventory/transfer-attempt';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * New transfer (RX-10): send stock to a branch or the warehouse, or ask one
   * for stock. The other outlet comes from the server's partner list (same
   * entity, same GSTIN). Lines are added by scan (a variant barcode or SKU:
   * each scan counts one more) or by a product's size × colour grid.
   * Quantities are in each item's base unit. One idempotency key per
   * attempt, kept across a reload until the server has answered.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  interface Row {
    key: string;
    catalogItemId: string | null;
    variantId: string | null;
    inventoryItemId: string | null;
    name: string;
    unit: string;
    qty: string;
  }

  let mode = $state<'send' | 'request'>('send');
  let partnerId = $state('');
  let rows = $state<Row[]>([]);
  let note = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);

  const scope = $derived(p ? attemptScope(p.businessId, 'create') : '');
  let pending = $state<PendingTransferAttempt<CreateTransferInput> | null>(null);
  $effect(() => {
    if (browser && scope) pending = readAttempt<CreateTransferInput>(scope);
  });

  const partners = createQuery(() => ({
    queryKey: transferKeys.partners(p?.businessId ?? ''),
    queryFn: () => fetchTransferPartners(client, p!.businessId),
    enabled: !!p && !!access?.manageTransfers,
  }));
  const partnerByInvoice = $derived(
    (partners.data?.partners ?? []).some((o) => o.id === partnerId && o.document === 'invoice'),
  );
  // CQ-24: outlets of the business that can't take part yet, with why.
  const blocked = $derived(partners.data?.blocked ?? []);
  const partnerOptions = $derived(
    (partners.data?.partners ?? []).map((o) => ({
      value: o.id,
      label: o.kind === 'warehouse' ? `${o.name} · ${outletKindLabel(o.kind)}` : o.name,
    })),
  );
  const modeOptions = $derived([
    { value: 'send', label: m.inv_tr_mode_send(), icon: 'arrow-up-right' as const },
    { value: 'request', label: m.inv_tr_mode_request(), icon: 'arrow-down' as const },
  ]);

  // ── Lines ───────────────────────────────────────────────────────────
  const rowKey = (catalogItemId: string | null, variantId: string | null, itemId: string | null) =>
    catalogItemId ? `c:${catalogItemId}:${variantId ?? ''}` : `i:${itemId}`;
  const plus = (v: string, by: string) => {
    const a = toMilli(v.trim() || '0') ?? 0n;
    const b = toMilli(by) ?? 0n;
    return trimQty(Number(a + b) / 1000);
  };

  function onScan(hit: GoodsReceiptLookup): string | null {
    if (mode === 'request' && !hit.catalogItemId) return m.inv_tr_err_request_catalog();
    const key = rowKey(hit.catalogItemId, hit.variantId, hit.inventoryItemId);
    const same = rows.find((r) => r.key === key);
    if (same) same.qty = plus(same.qty, '1');
    else
      rows.push({
        key,
        catalogItemId: hit.catalogItemId,
        variantId: hit.variantId,
        inventoryItemId: hit.inventoryItemId,
        name: hit.description ?? hit.name,
        unit: hit.baseUnit,
        qty: '1',
      });
    return null;
  }

  function onGrid(lines: GridLine[]) {
    for (const l of lines) {
      const key = rowKey(l.catalogItemId, l.variantId, null);
      const same = rows.find((r) => r.key === key);
      if (same) same.qty = plus(same.qty, l.qty);
      else
        rows.push({
          key,
          catalogItemId: l.catalogItemId,
          variantId: l.variantId,
          inventoryItemId: null,
          name: l.name,
          unit: 'pc',
          qty: l.qty,
        });
    }
  }

  let productQuery = $state('');
  let productPick = $state('');
  let gridItem = $state<string | null>(null);
  let gridOpen = $state(false);
  const products = createQuery(() => ({
    queryKey: purchasingKeys.poCatalog(p?.businessId ?? '', productQuery),
    queryFn: () => fetchPoCatalogItems(client, p!.businessId, productQuery || undefined),
    enabled: browser && !!p && !!access?.manageTransfers,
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
  function openGrid(id: string) {
    gridItem = id;
    gridOpen = true;
    productPick = '';
  }

  // Asking for stock names catalog products only: the other outlet finds its own stock item.
  function setMode(v: string) {
    mode = v === 'request' ? 'request' : 'send';
    if (mode !== 'request') return;
    const dropped = rows.filter((r) => !r.catalogItemId).length;
    if (!dropped) return;
    rows = rows.filter((r) => r.catalogItemId);
    toast.info(m.inv_tr_dropped_non_catalog({ count: dropped }));
  }

  const rowProblem = (r: Row): string | null => {
    const milli = toMilli(r.qty.trim());
    if (!r.qty.trim() || milli === null) return m.inv_err_enter_quantity();
    if (milli <= 0n) return m.inv_err_quantity_above_zero();
    return null;
  };
  const problems = $derived(
    [
      partnerId ? null : m.inv_tr_err_partner(),
      rows.length ? null : m.inv_tr_err_no_lines(),
      rows.length > STOCK_TRANSFER_MAX_LINES
        ? m.inv_tr_err_too_many_lines({ max: STOCK_TRANSFER_MAX_LINES })
        : null,
      ...rows.map(rowProblem),
    ].filter(Boolean),
  );

  function build(key: string): CreateTransferInput {
    const here = p!.businessId;
    return {
      fromBusinessId: mode === 'send' ? here : partnerId,
      toBusinessId: mode === 'send' ? partnerId : here,
      lines: rows.map((r) => ({
        ...(r.catalogItemId
          ? { catalogItemId: r.catalogItemId, ...(r.variantId ? { variantId: r.variantId } : {}) }
          : { inventoryItemId: r.inventoryItemId! }),
        qty: qtyForWire(r.qty),
      })),
      ...(note.trim() ? { note: note.trim() } : {}),
      idempotencyKey: key,
    };
  }

  async function send() {
    if (!p) return;
    busy = true;
    error = null;
    const outcome = await runAttempt(scope, build, (body) =>
      createTransfer(client, p.businessId, body),
    );
    busy = false;
    pending = readAttempt<CreateTransferInput>(scope);
    if (outcome.ok) {
      await invalidateTransfers(queryClient, p.businessId);
      toast.success(
        outcome.result.idempotentReplay ? m.inv_tr_toast_replay() : m.inv_tr_toast_created(),
      );
      // CQ-24: lines with nowhere to land yet; dispatch asks to confirm them.
      const unplaceable = outcome.result.unplaceable ?? [];
      if (unplaceable.length) {
        toast.warning(
          m.inv_tr_unplaceable_toast({
            outlet: outcome.result.transfer.to.name,
            items: unplaceable.map((l) => l.name).join(', '),
          }),
        );
      }
      await goto(`${p.tenant}/inventory/transfers/${outcome.result.transfer.id}`);
      return;
    }
    if (outcome.kind === 'went-through') {
      await invalidateTransfers(queryClient, p.businessId);
      toast.success(m.inv_tr_toast_went_through());
      await goto(`${p.tenant}/inventory/transfers`);
      return;
    }
    error = outcome.kind === 'unknown' ? m.inv_tr_err_unknown() : createError(outcome.error);
  }

  /** CQ-24: name the product and the outlet when the sender doesn't carry it. */
  function createError(e: unknown): string {
    const presented = toPresentedError(e);
    const d = presented.details as { item?: unknown; outlet?: unknown } | undefined;
    if (
      presented.code === 'TRANSFER_SOURCE_NO_ITEM' &&
      typeof d?.item === 'string' &&
      typeof d.outlet === 'string'
    ) {
      return m.inv_tr_err_source_no_item({ item: d.item, outlet: d.outlet });
    }
    return presented.message;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || !p || pending || problems.length) return;
    await send();
  }

  function discardPending() {
    clearAttempt(scope);
    pending = null;
    error = null;
  }
</script>

<svelte:head
  ><title>{m.inv_tr_new_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.manageTransfers}
  <StateNotice
    icon={access.transfersReason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.transfersReason === 'feature_disabled'
      ? m.inv_tr_off_title()
      : m.inv_tr_forbidden_title()}
    body={access.transfersReason === 'feature_disabled'
      ? m.inv_tr_off_body()
      : m.inv_tr_forbidden_create()}
  />
{:else}
  <form class="flex flex-col gap-10 pb-28 sm:pb-8" onsubmit={submit} novalidate>
    <div class="flex flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/inventory/transfers`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.inv_tab_transfers()}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.inv_tr_new_title()}
      </h1>
      <p class="text-sm text-muted-foreground">{m.inv_tr_new_lead()}</p>
    </div>

    {#if pending}
      <div class="max-w-2xl" data-transfer-pending>
        <Alert tone="warning">
          <div class="flex flex-col gap-3">
            <p>{m.inv_tr_pending_body()}</p>
            <div class="flex flex-wrap gap-2">
              <Button size="sm" loading={busy} onclick={() => void send()}
                >{m.inv_tr_pending_retry()}</Button
              >
              <Button size="sm" variant="outline" disabled={busy} onclick={discardPending}
                >{m.inv_tr_pending_discard()}</Button
              >
            </div>
          </div>
        </Alert>
      </div>
    {/if}

    <section class="flex max-w-2xl flex-col gap-5" aria-labelledby="tr-where">
      <h2 id="tr-where" class="sr-only">{m.inv_tr_where()}</h2>
      <Field.Root>
        <Field.Label>{m.inv_tr_mode()}</Field.Label>
        <SegmentedControl
          value={mode}
          options={modeOptions}
          onValueChange={setMode}
          aria-label={m.inv_tr_mode()}
          size="touch"
        />
        <Field.Description
          >{mode === 'send'
            ? m.inv_tr_mode_send_help()
            : m.inv_tr_mode_request_help()}</Field.Description
        >
      </Field.Root>
      <Field.Root invalid={touched && !partnerId} required>
        <Field.Label>{mode === 'send' ? m.inv_tr_to_outlet() : m.inv_tr_from_outlet()}</Field.Label>
        {#if partners.isPending}
          <Skeleton class="h-11 w-full" />
        {:else if partners.isError}
          <Alert tone="destructive">
            <div class="flex flex-col gap-2">
              <p>{toPresentedError(partners.error).message}</p>
              <Button
                size="sm"
                variant="outline"
                class="self-start"
                loading={partners.isFetching}
                onclick={() => partners.refetch()}>{m.common_retry()}</Button
              >
            </div>
          </Alert>
        {:else if partnerOptions.length === 0}
          <p class="text-sm text-muted-foreground" data-no-partners>{m.inv_tr_no_partners_any()}</p>
        {:else}
          <Select
            bind:value={partnerId}
            options={partnerOptions}
            placeholder={m.inv_tr_pick_outlet()}
          />
          {#if partnerByInvoice}
            <!-- RX-11: another GSTIN of the entity: a tax invoice, not a challan. -->
            <Field.Description>{m.inv_tr_new_invoice_note()}</Field.Description>
          {/if}
        {/if}
        <Field.Error message={touched && !partnerId ? m.inv_tr_err_partner() : undefined} />
      </Field.Root>
      {#if blocked.length}
        <div class="flex flex-col gap-2" data-blocked-partners>
          <h3 class="text-sm font-medium text-foreground">{m.inv_tr_blocked_title()}</h3>
          <ul class="flex flex-col divide-y border-y">
            {#each blocked as b (b.id)}
              <li class="flex flex-col gap-1 py-2.5 text-sm" data-blocked-reason={b.reason}>
                <span class="font-medium text-foreground"
                  >{b.kind === 'warehouse'
                    ? `${b.name} · ${outletKindLabel(b.kind)}`
                    : b.name}</span
                >
                <span class="text-muted-foreground">{blockedPartnerText(b)}</span>
                {#if b.reason === 'needs_gstin' && b.fixHere}
                  <Button
                    variant="link"
                    size="sm"
                    href={`${p.tenant}/settings/tax`}
                    class="self-start px-0">{m.inv_tr_fix_tax()}</Button
                  >
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </section>

    <section class="flex flex-col gap-4" aria-labelledby="tr-items">
      <h2 id="tr-items" class="text-base font-semibold text-foreground">{m.inv_tr_lines()}</h2>
      <div class="grid max-w-3xl gap-4 lg:grid-cols-2">
        <ReceiptScanField {client} businessId={p.businessId} onFound={onScan} />
        <Field.Root>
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
          />
        </Field.Root>
      </div>
      {#if !rows.length}
        <p class="border-y py-8 text-sm text-muted-foreground">
          {touched ? m.inv_tr_err_no_lines() : m.inv_tr_no_lines()}
        </p>
      {:else}
        <Table.Root caption={m.inv_tr_lines()} class="max-md:hidden" data-transfer-lines>
          <Table.Header>
            <Table.Row>
              <Table.Head>{m.inv_tr_col_item()}</Table.Head>
              <Table.Head>{m.inv_tr_col_qty()}</Table.Head>
              <Table.Head><span class="sr-only">{m.inv_grn_remove_col()}</span></Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each rows as r, i (r.key)}
              {@const problem = touched ? rowProblem(r) : null}
              {@const errId = `tr-row-${i}-err`}
              <Table.Row>
                <Table.Cell>
                  <span class="flex flex-col gap-0.5">
                    <span class="font-medium">{r.name}</span>
                    <span class="text-xs text-muted-foreground"
                      >{r.unit}{#if problem}<span id={errId} class="text-destructive">
                          · {problem}</span
                        >{/if}</span
                    >
                  </span>
                </Table.Cell>
                <Table.Cell class="w-36">
                  <Input
                    bind:value={r.qty}
                    inputmode="decimal"
                    autocomplete="off"
                    aria-label={m.inv_tr_qty_of({ name: r.name, unit: r.unit })}
                    aria-invalid={!!problem}
                    aria-describedby={problem ? errId : undefined}
                    class="h-12 tabular-nums"
                  />
                </Table.Cell>
                <Table.Cell class="w-12">
                  <IconButton
                    icon="trash"
                    variant="ghost"
                    label={m.inv_remove_name({ name: r.name })}
                    onclick={() => rows.splice(i, 1)}
                  />
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
        <ul class="divide-y border-y md:hidden" aria-label={m.inv_tr_lines()}>
          {#each rows as r, i (r.key)}
            {@const problem = touched ? rowProblem(r) : null}
            <li class="flex items-end gap-3 py-4">
              <Field.Root class="min-w-0 flex-1" invalid={!!problem}>
                <Field.Label class="font-medium text-foreground">{r.name}</Field.Label>
                <Input
                  bind:value={r.qty}
                  inputmode="decimal"
                  autocomplete="off"
                  class="h-12 tabular-nums"
                />
                <Field.Error message={problem ?? undefined} />
              </Field.Root>
              <IconButton
                icon="trash"
                variant="ghost"
                label={m.inv_remove_name({ name: r.name })}
                onclick={() => rows.splice(i, 1)}
              />
            </li>
          {/each}
        </ul>
        <p class="text-sm text-muted-foreground" role="status">
          {m.inv_tr_lines_count({ count: rows.length })}
        </p>
      {/if}
    </section>

    <Field.Root class="max-w-2xl">
      <Field.Label>{m.inv_tr_note()}</Field.Label>
      <Textarea
        bind:value={note}
        rows={2}
        maxlength={STOCK_TRANSFER_NOTE_MAX}
        placeholder={m.inv_tr_note_placeholder()}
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
          loading={busy && !pending}
          disabled={!!pending || (touched && problems.length > 0)}
          class="max-sm:flex-1"
          data-transfer-submit
        >
          {#if !busy}<Icon name="transfer" size={16} />{/if}{mode === 'send'
            ? m.inv_tr_submit_send()
            : m.inv_tr_submit_request()}
        </Button>
        <Button variant="outline" size="touch" href={`${p.tenant}/inventory/transfers`}
          >{m.common_cancel()}</Button
        >
      </div>
    </div>
  </form>

  <TransferGridDialog
    bind:open={gridOpen}
    {client}
    businessId={p.businessId}
    itemId={gridItem}
    {mode}
    onAdd={onGrid}
  />
{/if}
