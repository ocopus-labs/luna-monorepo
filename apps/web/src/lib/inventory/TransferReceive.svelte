<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    invalidateTransfers,
    qtyForWire,
    receiveTransfer,
    toMilli,
    toPresentedError,
    transferLineOutstanding,
    type GoodsReceiptLookup,
    type PolicyClient,
    type ReceiveTransferInput,
    type StockTransfer,
    type StockTransferLine,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Checkbox, Field, Icon, Input, Table, Textarea, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import ReceiptScanField from './ReceiptScanField.svelte';
  import { qtyWithUnit, trimQty } from './transfers';
  import { STOCK_TRANSFER_NOTE_MAX } from '@ocopus/domain/browser';
  import {
    attemptScope,
    clearAttempt,
    readAttempt,
    runAttempt,
    type PendingTransferAttempt,
  } from './transfer-attempt';

  /**
   * Receive a transfer by scan (RX-10, retail-plan §2.4): each scan of a
   * variant barcode or SKU counts one good piece on its line; damaged pieces
   * are typed in (recorded, kept out of stock). Each line shows what is still
   * outstanding and, as a preview, the short or excess the receipt leaves
   * (the server values and records them on close). "Nothing more is coming"
   * closes the transfer with what is missing as short. One idempotency key
   * per attempt, kept across a reload until the server has answered.
   * Price tags for what arrived (RX-14) are offered on the transfer page.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    transfer: StockTransfer;
    onReceived: (t: StockTransfer) => void;
  }
  let { client, businessId, transfer, onReceived }: Props = $props();
  const queryClient = useQueryClient();

  interface Row {
    line: StockTransferLine;
    good: string;
    damaged: string;
  }
  const open = $derived(transfer.lines.filter((l) => transferLineOutstanding(l) > 0));
  // Rebuilt whenever the server's transfer changes (after a receipt). Rows
  // are edited in place (each scan), which needs deep $state, not $derived.
  // eslint-disable-next-line svelte/prefer-writable-derived
  let rows = $state<Row[]>([]);
  $effect(() => {
    rows = open.map((line) => ({ line, good: '', damaged: '' }));
  });
  let close = $state(false);
  let note = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  // CQ-24: a line with no stock item here, which this outlet may create from the transfer.
  let missing = $state<{ item: string; sku: string } | null>(null);

  const scope = $derived(attemptScope(businessId, 'receive', transfer.id));
  let pending = $derived<PendingTransferAttempt<ReceiveTransferInput> | null>(
    readAttempt<ReceiveTransferInput>(scope),
  );

  const num = (v: string) => Number((toMilli(v.trim() || '0') ?? 0n).toString()) / 1000;
  const plusOne = (v: string) => trimQty(num(v) + 1);

  function onScan(hit: GoodsReceiptLookup): string | null {
    const sku = (hit.sku ?? '').trim().toLowerCase();
    const row =
      rows.find(
        (r) =>
          !!hit.variantId &&
          r.line.variantId === hit.variantId &&
          r.line.catalogItemId === hit.catalogItemId,
      ) ??
      rows.find((r) => r.line.toItemId === hit.inventoryItemId) ??
      rows.find((r) => !!sku && r.line.sku.trim().toLowerCase() === sku);
    if (!row) return m.inv_tr_err_not_on_transfer({ name: hit.description ?? hit.name });
    row.good = plusOne(row.good);
    return null;
  }

  /**
   * QA INV-6: everything outstanding arrived; edit the odd line after.
   * Damaged pieces already typed are kept; the rest of each line is good.
   */
  function allArrived() {
    for (const r of rows) {
      const damaged = rowProblem(r) ? 0 : num(r.damaged);
      r.good = trimQty(Math.max(0, transferLineOutstanding(r.line) - damaged));
    }
  }

  /** Preview only: what this receipt leaves short (+) or over (−) on a line. */
  const leftover = (r: Row) =>
    Math.round((transferLineOutstanding(r.line) - num(r.good) - num(r.damaged)) * 1000) / 1000;

  const rowProblem = (r: Row): string | null => {
    for (const v of [r.good, r.damaged]) {
      if (v.trim() && (toMilli(v.trim()) === null || (toMilli(v.trim()) ?? 0n) < 0n))
        return m.inv_receive_err_scale({ vertical: businessVertical() });
    }
    return null;
  };
  const counted = $derived(rows.some((r) => num(r.good) > 0 || num(r.damaged) > 0));
  const problems = $derived(
    [...rows.map(rowProblem), counted || close ? null : m.inv_tr_err_nothing_received()].filter(
      Boolean,
    ),
  );
  const shortTotal = $derived(rows.reduce((s, r) => s + Math.max(0, leftover(r)), 0));
  /** A total only makes sense when every open line is counted in one unit. */
  const shortUnit = $derived(
    new Set(rows.map((r) => r.line.baseUnit)).size === 1 ? (rows[0]?.line.baseUnit ?? null) : null,
  );
  let touched = $state(false);

  function build(key: string, createMissing = false): ReceiveTransferInput {
    return {
      idempotencyKey: key,
      lines: rows
        .filter((r) => num(r.good) > 0 || num(r.damaged) > 0)
        .map((r) => ({
          lineId: r.line.id,
          qtyReceived: r.good.trim() ? qtyForWire(r.good) : 0,
          ...(num(r.damaged) > 0 ? { qtyDamaged: qtyForWire(r.damaged) } : {}),
        })),
      ...(close ? { close: true } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(createMissing ? { createMissing: true } : {}),
    };
  }

  async function send(createMissing = false) {
    busy = true;
    error = null;
    missing = null;
    const outcome = await runAttempt(
      scope,
      (key) => build(key, createMissing),
      (body) => receiveTransfer(client, businessId, transfer.id, body),
    );
    busy = false;
    pending = readAttempt<ReceiveTransferInput>(scope);
    if (outcome.ok) {
      await invalidateTransfers(queryClient, businessId);
      toast.success(
        outcome.result.idempotentReplay ? m.inv_tr_toast_replay() : m.inv_tr_toast_received(),
      );
      close = false;
      note = '';
      touched = false;
      onReceived(outcome.result.transfer);
      return;
    }
    if (outcome.kind === 'went-through') {
      await invalidateTransfers(queryClient, businessId);
      toast.success(m.inv_tr_toast_went_through());
      return;
    }
    if (outcome.kind === 'unknown') {
      error = m.inv_tr_err_unknown();
      return;
    }
    const presented = toPresentedError(outcome.error);
    const d = presented.details as
      { canCreate?: unknown; item?: unknown; sku?: unknown } | undefined;
    if (
      presented.code === 'TRANSFER_LINE_NO_STOCK_LINK' &&
      d?.canCreate === true &&
      typeof d.item === 'string' &&
      typeof d.sku === 'string'
    ) {
      missing = { item: d.item, sku: d.sku };
      return;
    }
    error = presented.message;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || pending || problems.length) return;
    await send();
  }
</script>

<form class="flex flex-col gap-5" onsubmit={submit} novalidate data-transfer-receive>
  {#if pending}
    <Alert tone="warning">
      <div class="flex flex-col gap-3">
        <p>{m.inv_tr_pending_body()}</p>
        <div class="flex flex-wrap gap-2">
          <Button size="sm" loading={busy} onclick={() => void send()}
            >{m.inv_tr_pending_retry()}</Button
          >
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onclick={() => {
              clearAttempt(scope);
              pending = null;
            }}>{m.inv_tr_pending_discard()}</Button
          >
        </div>
      </div>
    </Alert>
  {/if}

  {#if open.length}
    <div class="flex max-w-2xl flex-col gap-3">
      <ReceiptScanField {client} {businessId} onFound={onScan} />
      <div>
        <Button variant="outline" size="sm" onclick={allArrived} data-receive-all>
          <Icon name="check" size={16} />
          {m.inv_tr_all_arrived()}
        </Button>
      </div>
    </div>
    <Table.Root caption={m.inv_tr_receive_caption()} class="max-md:hidden">
      <Table.Header>
        <Table.Row>
          <Table.Head>{m.inv_tr_col_item()}</Table.Head>
          <Table.Head numeric>{m.inv_tr_col_outstanding()}</Table.Head>
          <Table.Head>{m.inv_tr_col_good()}</Table.Head>
          <Table.Head>{m.inv_tr_col_damaged()}</Table.Head>
          <Table.Head>{m.inv_tr_col_after()}</Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each rows as r (r.line.id)}
          {@const left = leftover(r)}
          {@const problem = rowProblem(r)}
          <Table.Row data-receive-line={r.line.sku}>
            <Table.Cell>
              <span class="flex flex-col gap-0.5">
                <span class="font-medium">{r.line.name}</span>
                <span class="font-mono text-xs text-muted-foreground">{r.line.sku}</span>
                {#if problem}<span id={`rcv-${r.line.id}-err`} class="text-xs text-destructive"
                    >{problem}</span
                  >{/if}
              </span>
            </Table.Cell>
            <Table.Cell numeric
              >{qtyWithUnit(transferLineOutstanding(r.line), r.line.baseUnit)}</Table.Cell
            >
            <Table.Cell class="w-32">
              <Input
                bind:value={r.good}
                inputmode="decimal"
                autocomplete="off"
                placeholder="0"
                aria-label={m.inv_tr_good_of({ name: r.line.name })}
                aria-invalid={!!problem}
                aria-describedby={problem ? `rcv-${r.line.id}-err` : undefined}
                class="h-12 tabular-nums"
              />
            </Table.Cell>
            <Table.Cell class="w-28">
              <Input
                bind:value={r.damaged}
                inputmode="decimal"
                autocomplete="off"
                placeholder="0"
                aria-label={m.inv_tr_damaged_of({ name: r.line.name })}
                aria-invalid={!!problem}
                aria-describedby={problem ? `rcv-${r.line.id}-err` : undefined}
                class="h-12 tabular-nums"
              />
            </Table.Cell>
            <Table.Cell class="text-sm tabular-nums" data-receive-after>
              <span role="status" aria-live="polite">
                {#if left > 0}
                  <span class="text-warning-soft-foreground"
                    >{m.inv_tr_left_short({ qty: qtyWithUnit(left, r.line.baseUnit) })}</span
                  >
                {:else if left < 0}
                  <span class="text-info-soft-foreground"
                    >{m.inv_tr_left_excess({ qty: qtyWithUnit(-left, r.line.baseUnit) })}</span
                  >
                {:else}
                  <span class="text-success-soft-foreground">{m.inv_tr_left_matched()}</span>
                {/if}
              </span>
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <ul class="divide-y border-y md:hidden" aria-label={m.inv_tr_receive_caption()}>
      {#each rows as r (r.line.id)}
        {@const left = leftover(r)}
        {@const problem = rowProblem(r)}
        <li class="flex flex-col gap-3 py-4">
          <div class="flex items-start justify-between gap-3">
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="font-medium text-foreground">{r.line.name}</span>
              <span class="text-xs text-muted-foreground tabular-nums"
                >{m.inv_tr_outstanding_qty({
                  qty: qtyWithUnit(transferLineOutstanding(r.line), r.line.baseUnit),
                })}</span
              >
            </span>
            <span class="shrink-0 text-xs tabular-nums">
              {#if left > 0}{m.inv_tr_left_short({
                  qty: qtyWithUnit(left, r.line.baseUnit),
                })}{:else if left < 0}{m.inv_tr_left_excess({
                  qty: qtyWithUnit(-left, r.line.baseUnit),
                })}{:else}{m.inv_tr_left_matched()}{/if}
            </span>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <Field.Root invalid={!!problem}>
              <Field.Label>{m.inv_tr_col_good()}</Field.Label>
              <Input
                bind:value={r.good}
                inputmode="decimal"
                autocomplete="off"
                placeholder="0"
                aria-label={m.inv_tr_good_of({ name: r.line.name })}
                class="h-12 tabular-nums"
              />
              <Field.Error message={problem ?? undefined} />
            </Field.Root>
            <Field.Root invalid={!!problem}>
              <Field.Label>{m.inv_tr_col_damaged()}</Field.Label>
              <Input
                bind:value={r.damaged}
                inputmode="decimal"
                autocomplete="off"
                placeholder="0"
                aria-label={m.inv_tr_damaged_of({ name: r.line.name })}
                class="h-12 tabular-nums"
              />
            </Field.Root>
          </div>
        </li>
      {/each}
    </ul>

    <Field.Root orientation="horizontal" class="min-h-11 max-w-2xl items-start">
      <Checkbox bind:checked={close} />
      <div class="flex flex-col gap-0.5">
        <Field.Label>{m.inv_tr_close()}</Field.Label>
        <Field.Description
          >{close && shortTotal > 0 && shortUnit
            ? m.inv_tr_close_help_short({ qty: qtyWithUnit(shortTotal, shortUnit) })
            : m.inv_tr_close_help()}</Field.Description
        >
      </div>
    </Field.Root>
    <Field.Root class="max-w-2xl">
      <Field.Label>{m.inv_tr_receive_note()}</Field.Label>
      <Textarea
        bind:value={note}
        rows={2}
        maxlength={STOCK_TRANSFER_NOTE_MAX}
        placeholder={m.inv_tr_note_placeholder()}
      />
    </Field.Root>
    {#if touched && !counted && !close}
      <p class="text-sm text-destructive" role="alert">{m.inv_tr_err_nothing_received()}</p>
    {/if}
    {#if missing}
      <Alert tone="warning" class="max-w-2xl">
        <div class="flex flex-col gap-3" data-transfer-create-missing>
          <p>{m.inv_tr_create_here_help({ item: missing.item, sku: missing.sku })}</p>
          <Button
            size="sm"
            class="self-start"
            loading={busy}
            disabled={!!pending}
            onclick={() => void send(true)}
            data-transfer-create-here>{m.inv_tr_create_here()}</Button
          >
        </div>
      </Alert>
    {/if}
    {#if error}<Alert tone="destructive" class="max-w-2xl">{error}</Alert>{/if}
    <div>
      <Button
        type="submit"
        size="touch"
        loading={busy && !pending}
        disabled={!!pending || (touched && problems.length > 0)}
        data-transfer-receive-submit
      >
        {#if !busy}<Icon name="check" size={16} />{/if}{m.inv_tr_receive_submit()}
      </Button>
    </div>
  {/if}
</form>
