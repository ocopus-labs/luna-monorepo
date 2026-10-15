<script lang="ts">
  import { formatMoney } from '@ocopus/client-core';
  import type { LocalOrder } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Icon, IconButton, MoneyInput } from '@ocopus/ui';
  import { localOrderLabel } from '@ocopus/client-core';

  /**
   * Take cash offline (OFF-04 with OFF-03a's cash-only rule, offline-write-
   * brief §8.1): the guest's own bill as this till estimates it, the cash
   * handed over, the change. Card and UPI wait for the connection. The
   * payment is a command the server records at sync; it numbers the tax
   * invoice then (W7), never this device. 48 px targets throughout.
   */
  interface Props {
    order: LocalOrder;
    currency: string;
    /** This person's grant allows cash offline. */
    cashAllowed: boolean;
    busy?: boolean;
    onRecord: (amount: number, received: number) => void;
    onPrintBill: () => void;
    onPayLater: () => void;
  }
  let {
    order,
    currency,
    cashAllowed,
    busy = false,
    onRecord,
    onPrintBill,
    onPayLater,
  }: Props = $props();

  const due = $derived(Math.max(0, Math.round(order.balanceDue * 100) / 100));
  // svelte-ignore state_referenced_locally
  let received = $state(due.toFixed(2));
  const receivedNum = $derived(Number(received) || 0);
  const change = $derived(Math.max(0, Math.round((receivedNum - due) * 100) / 100));
  const short = $derived(receivedNum > 0 && receivedNum < due);
  const fmt = (n: number) => formatMoney(n.toFixed(2), currency);
  const quick = $derived(
    [
      ...new Set([
        due,
        Math.ceil(due / 100) * 100,
        Math.ceil(due / 500) * 500,
        Math.ceil(due / 2000) * 2000,
      ]),
    ]
      .filter((v) => v >= due && v > 0)
      .slice(0, 4),
  );
</script>

<section class="flex h-full flex-col bg-card" aria-label="Take cash" data-offline-cash>
  <header class="flex items-center gap-3 border-b px-5 py-4">
    <IconButton label="Back" icon="arrow-left" size="touch" onclick={onPayLater} />
    <div class="min-w-0 flex-1">
      <h2 class="text-lg font-semibold text-foreground">Take cash · {localOrderLabel(order)}</h2>
      <p class="text-sm text-muted-foreground">Offline. Card and UPI wait for the connection.</p>
    </div>
  </header>
  <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5">
    <div>
      <p class="text-sm text-muted-foreground">To pay (this till's estimate)</p>
      <p class="text-4xl font-bold text-foreground tabular-nums" data-offline-due>{fmt(due)}</p>
      <p class="mt-1 text-sm text-muted-foreground">
        The server confirms the bill when it syncs. The tax invoice is issued then.
      </p>
    </div>
    {#if !cashAllowed}
      <Alert tone="warning" role="none" title="Cash isn't allowed offline for you on this device">
        Ask a manager, or keep the order unpaid until the connection is back.
      </Alert>
    {:else}
      <Field.Root>
        <Field.Label>Cash received</Field.Label>
        <MoneyInput bind:value={received} {currency} class="h-14 text-2xl" />
        {#if short}
          <Field.Description>Less than the bill: the rest stays due.</Field.Description>
        {/if}
      </Field.Root>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {#each quick as v (v)}
          <Button variant="outline" size="touch" onclick={() => (received = v.toFixed(2))}
            >{fmt(v)}</Button
          >
        {/each}
      </div>
      <div class="flex items-baseline justify-between border-t pt-4">
        <span class="text-base text-muted-foreground">Change</span>
        <span class="text-2xl font-semibold text-foreground tabular-nums" data-offline-change
          >{fmt(change)}</span
        >
      </div>
    {/if}
  </div>
  <footer class="grid grid-cols-2 gap-3 border-t px-5 py-4">
    <Button variant="outline" size="touch" onclick={onPrintBill}>
      <Icon name="printer" size={20} />Print bill
    </Button>
    <Button variant="outline" size="touch" onclick={onPayLater}>Pay later</Button>
    <Button
      size="touch"
      class="col-span-2 h-14 text-base font-semibold"
      disabled={!cashAllowed || receivedNum <= 0 || busy || due <= 0}
      loading={busy}
      onclick={() => onRecord(Math.min(receivedNum, due), receivedNum)}
    >
      <Icon name="cash" size={20} />Record {fmt(Math.min(receivedNum, due))} cash
    </Button>
  </footer>
</section>
