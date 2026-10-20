<script lang="ts">
  import { receiptForSplit, splitPaymentsOf, type PosReceipt } from '@ocopus/client-core';
  import { Button, Icon, toast } from '@ocopus/ui';
  import { tick } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { failureMessage, printReceiptOnDevice } from '$lib/print/till';
  import ReceiptDocument from '$lib/pos/ReceiptDocument.svelte';
  import { money } from '$lib/pos/money';
  import { printElement } from '$lib/pos/print';

  /**
   * The receipts of a split bill's shares (QA P2-1): one row per paid share
   * with its amount and Print. Each prints its own receipt (its items or
   * share, its service charge and tax heads, its payment) on this device's
   * receipt printer, else through the browser.
   */
  interface Props {
    receipt: PosReceipt;
    timezone: string;
    class?: string;
  }

  let { receipt, timezone, class: className }: Props = $props();

  const shares = $derived(splitPaymentsOf(receipt));
  let printing = $state<string | null>(null);
  let printable = $state.raw<PosReceipt | null>(null);
  let printRef = $state<HTMLElement | null>(null);

  function shareLabel(p: (typeof shares)[number]): string {
    const s = p.split!;
    return s.mode === 'equal' && s.parts
      ? m.pay_split_share_of({ part: s.part, parts: s.parts })
      : m.pay_split_guest({ part: s.part });
  }

  async function print(paymentId: string) {
    const doc = receiptForSplit(receipt, paymentId);
    if (!doc || printing) return;
    printing = paymentId;
    try {
      if (await printReceiptOnDevice(doc, timezone)) {
        toast.success(m.pos_success_receipt_printing());
        return;
      }
      printable = doc;
      await tick();
      printElement(printRef);
    } catch (e) {
      toast.error(m.pos_success_print_failed(), { description: failureMessage(e) });
    } finally {
      printing = null;
    }
  }
</script>

{#if shares.length > 0}
  <section class={className} aria-label={m.pay_split_receipts()} data-split-receipts>
    <h3 class="text-sm font-semibold text-foreground">{m.pay_split_receipts()}</h3>
    <ul class="mt-1 flex flex-col divide-y border-y">
      {#each shares as p (p.id)}
        <li class="flex min-h-12 items-center justify-between gap-3 py-1.5" data-split-share>
          <span class="text-sm text-foreground">{shareLabel(p)}</span>
          <span class="flex items-center gap-2">
            <span class="text-sm font-semibold text-foreground tabular-nums"
              >{money(p.amountMinor, receipt.currency)}</span
            >
            <Button
              variant="outline"
              size="sm"
              class="h-11"
              loading={printing === p.id}
              aria-label={m.pay_split_print_share({ share: shareLabel(p) })}
              onclick={() => print(p.id)}
            >
              <Icon name="printer" size={20} />{m.pay_split_print()}
            </Button>
          </span>
        </li>
      {/each}
    </ul>
    <!-- What the browser prints: the share's own receipt, off screen. -->
    {#if printable}
      <div
        aria-hidden="true"
        class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
      >
        <ReceiptDocument receipt={printable} {timezone} bind:ref={printRef} />
      </div>
    {/if}
  </section>
{/if}
