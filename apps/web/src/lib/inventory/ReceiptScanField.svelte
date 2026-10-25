<script lang="ts">
  import {
    lookupReceiptCode,
    toPresentedError,
    type GoodsReceiptLookup,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Button, Field, Icon, Input } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Scan to receive (RX-04): a barcode scanner types the code and Enter, or
   * someone types a SKU. The server resolves it (catalog variant → its stock
   * link, else the stock item's own code) and, for a PO, the open line it
   * fills; `onFound` adds it to the grid. The field keeps focus so the next
   * scan goes straight in. One lookup in flight.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    purchaseOrderId?: string;
    onFound: (hit: GoodsReceiptLookup) => string | null | void;
  }
  let { client, businessId, purchaseOrderId, onFound }: Props = $props();

  let code = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let ref = $state<HTMLInputElement | null>(null);

  async function scan() {
    const c = code.trim();
    if (!c || busy) return;
    busy = true;
    error = null;
    notice = null;
    try {
      const hit = await lookupReceiptCode(client, businessId, c, purchaseOrderId);
      const problem = onFound(hit);
      if (problem) error = problem;
      else notice = m.inv_grn_scanned({ name: hit.description ?? hit.name });
      code = '';
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
      ref?.focus();
    }
  }
</script>

<Field.Root invalid={!!error}>
  <Field.Label>{m.inv_grn_scan_label()}</Field.Label>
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
      {#if !busy}<Icon name="barcode" size={16} />{/if}{m.inv_grn_scan_add()}
    </Button>
  </div>
  {#if error}
    <Field.Error message={error} />
  {:else if notice}
    <p class="text-sm text-muted-foreground">{notice}</p>
  {/if}
  <!-- One live region, always present: the field keeps focus while scanning. -->
  <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{error ?? notice ?? ''}</p>
</Field.Root>
