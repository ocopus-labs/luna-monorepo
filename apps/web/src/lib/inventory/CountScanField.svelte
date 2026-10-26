<script lang="ts">
  import {
    formatQuantity,
    scanCount,
    toPresentedError,
    type PolicyClient,
    type ScanCountInput,
    type StockCountScanResult,
  } from '@ocopus/client-core';
  import { STOCK_COUNT_SCAN_MAX_QTY, STOCK_COUNT_ZONE_MAX } from '@ocopus/domain/browser';
  import { Button, Field, Icon, Input } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { readAttempt, runAttempt } from './transfer-attempt';

  /**
   * Count by scan (RX-12): a barcode scanner types the code and Enter, or
   * someone types a SKU. Each scan adds one (or the quantity typed) to the
   * line in this device's zone; several devices scan the same count and the
   * server adds them up. The zone is kept per count on this device, so a
   * reload keeps counting the same rack. One scan in flight; the field keeps
   * focus for the next scan.
   *
   * Every scan carries its own attempt key (`runAttempt`): if an answer is
   * lost, the same key and body go first with the next scan, so a scan is
   * never counted twice or dropped.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    countId: string;
    onScanned: (res: StockCountScanResult) => void;
    /** Reload the count: a lost answer turned out to have gone through. */
    onResync: () => void;
  }
  let { client, businessId, countId, onScanned, onResync }: Props = $props();

  const zoneKey = $derived(`ocopus:count-zone:${businessId}:${countId}`);
  const scope = $derived(`ocopus:count-scan-attempt:${businessId}:${countId}`);

  let zone = $state('');
  let code = $state('');
  let qty = $state('1');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let qtyError = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let pending = $state(false);
  let last = $state<StockCountScanResult | null>(null);
  let ref = $state<HTMLInputElement | null>(null);

  $effect(() => {
    try {
      zone = localStorage.getItem(zoneKey) ?? '';
    } catch {
      zone = '';
    }
    pending = !!readAttempt(scope);
  });

  function keepZone() {
    try {
      if (zone.trim()) localStorage.setItem(zoneKey, zone.trim());
      else localStorage.removeItem(zoneKey);
    } catch {
      // private mode: the zone lives for this page
    }
  }

  const qtyNumber = $derived(Number(qty));
  const qtyValid = $derived(
    /^\d+$/.test(qty.trim()) && qtyNumber >= 1 && qtyNumber <= STOCK_COUNT_SCAN_MAX_QTY,
  );

  const send = (body: ScanCountInput) => scanCount(client, businessId, countId, body);

  function said(res: StockCountScanResult) {
    const n = Number(res.scan.qtyBase);
    const where = res.scan.zone || m.inv_count_scan_no_zone();
    notice =
      n < 0
        ? m.inv_count_scan_taken_back({ name: res.label, zone: where })
        : m.inv_count_scan_added({
            name: res.label,
            qty: formatQuantity(res.scan.qtyBase, res.line.baseUnit, res.line.displayUnit),
            zone: where,
          });
    onScanned(res);
  }

  /** Send one write under the count's attempt; false when it must stop here. */
  async function attempt(build: (key: string) => ScanCountInput): Promise<boolean> {
    const out = await runAttempt(scope, build, send);
    pending = !!readAttempt(scope);
    if (out.ok) {
      said(out.result);
      if (Number(out.result.scan.qtyBase) > 0) last = out.result;
      else last = null;
      return true;
    }
    if (out.kind === 'unknown' || out.kind === 'retry-later') {
      error = m.inv_count_scan_unknown();
    } else if (out.kind === 'went-through') {
      // The key already counted an earlier body: reload what it did.
      error = null;
      onResync();
    } else {
      error = toPresentedError(out.error).message;
    }
    return false;
  }

  /** The earlier scan without an answer, resent as it was; true when clear. */
  async function flushPending(): Promise<boolean> {
    if (!readAttempt(scope)) {
      pending = false;
      return true;
    }
    return attempt(() => {
      throw new Error('a pending scan is always resent as it was');
    });
  }

  async function scan() {
    const c = code.trim();
    if (busy || (!c && !pending)) return;
    qtyError = null;
    if (c && !qtyValid) {
      qtyError = m.inv_count_scan_err_qty({ max: STOCK_COUNT_SCAN_MAX_QTY });
      return;
    }
    busy = true;
    error = null;
    notice = null;
    keepZone();
    try {
      // An earlier scan without an answer goes first, as it was sent.
      if (!(await flushPending())) return;
      if (!c) return;
      const ok = await attempt((idempotencyKey) => ({
        code: c,
        ...(qtyNumber !== 1 && { qty: qtyNumber }),
        ...(zone.trim() && { zone: zone.trim() }),
        idempotencyKey,
      }));
      if (ok) {
        code = '';
        qty = '1';
      }
    } finally {
      busy = false;
      ref?.focus();
    }
  }

  async function takeBack() {
    const l = last;
    if (!l || busy) return;
    busy = true;
    error = null;
    notice = null;
    try {
      if (!(await flushPending())) return;
      // By the code scanned, so a pack-of-6 variant takes back one pack.
      await attempt((idempotencyKey) => ({
        ...(l.scan.code ? { code: l.scan.code } : { inventoryItemId: l.scan.inventoryItemId }),
        qty: -1,
        ...(l.scan.zone && { zone: l.scan.zone }),
        idempotencyKey,
      }));
    } finally {
      busy = false;
      ref?.focus();
    }
  }
</script>

<div class="flex flex-col gap-3 border-b pb-5">
  <div class="grid gap-3 sm:grid-cols-[minmax(0,12rem)_6rem_minmax(0,1fr)] sm:items-start">
    <Field.Root>
      <Field.Label>{m.inv_count_zone()}</Field.Label>
      <Input
        bind:value={zone}
        onblur={keepZone}
        maxlength={STOCK_COUNT_ZONE_MAX}
        autocomplete="off"
        placeholder={m.inv_count_zone_placeholder()}
        class="h-12"
      />
      <Field.Description>{m.inv_count_zone_help()}</Field.Description>
    </Field.Root>
    <Field.Root invalid={!!qtyError}>
      <Field.Label>{m.inv_count_scan_qty()}</Field.Label>
      <Input
        bind:value={qty}
        oninput={() => (qtyError = null)}
        inputmode="numeric"
        autocomplete="off"
        class="h-12 tabular-nums"
      />
      {#if qtyError}
        <Field.Error message={qtyError} />
      {/if}
    </Field.Root>
    <Field.Root invalid={!!error}>
      <Field.Label>{m.inv_count_scan_label()}</Field.Label>
      <div class="flex gap-2">
        <Input
          bind:value={code}
          bind:ref
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          enterkeyhint="go"
          placeholder={m.inv_grn_scan_placeholder()}
          class="h-12 text-lg"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void scan();
            }
          }}
        />
        <Button variant="outline" size="touch" loading={busy} onclick={() => void scan()}>
          {#if !busy}<Icon name="barcode" size={16} />{/if}{pending && !code.trim()
            ? m.common_try_again()
            : m.inv_count_scan_add()}
        </Button>
      </div>
      {#if error}
        <Field.Error message={error} />
      {/if}
    </Field.Root>
  </div>
  <div class="flex min-h-11 flex-wrap items-center justify-between gap-3">
    <p class="min-w-0 flex-1 text-sm text-muted-foreground tabular-nums">{notice ?? ''}</p>
    {#if last}
      <Button
        variant="ghost"
        size="touch"
        class="max-w-full"
        disabled={busy}
        onclick={() => void takeBack()}
      >
        <Icon name="undo" size={16} /><span class="min-w-0 truncate"
          >{m.inv_count_scan_take_back({ name: last.label })}</span
        >
      </Button>
    {/if}
  </div>
  <!-- One live region, always present: the field keeps focus while scanning. -->
  <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
    {qtyError ?? error ?? notice ?? ''}
  </p>
</div>
