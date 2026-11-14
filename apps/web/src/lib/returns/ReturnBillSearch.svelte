<script lang="ts">
  import {
    findReturnBills,
    formatDateTime,
    toPresentedError,
    type PolicyClient,
    type ReturnBill,
  } from '@ocopus/client-core';
  import { Button, Field, Icon, Input, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import CameraScanSheet from '$lib/scan/CameraScanSheet.svelte';
  import { apiMoney } from './format';

  /**
   * CQ-14 (V-5): find the bill to return without its invoice number: by the
   * customer's phone (the server matches it through the blind index; it is
   * sent in a POST body, never a URL) or by an item's barcode (scanned or
   * typed). The last 90 days, newest first, a page at a time; each row is
   * one bill with its own amount (nothing is added up). Picking a row opens
   * its returnable lines.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    timezone: string;
    mode: 'phone' | 'barcode';
    canScan?: boolean;
    onPick: (orderId: string) => void;
  }
  let { client, businessId, timezone, mode, canScan = false, onPick }: Props = $props();

  const PAGE = 20;
  let term = $state('');
  let searching = $state(false);
  let error = $state<string | null>(null);
  let bills = $state.raw<ReturnBill[] | null>(null);
  let hasMore = $state(false);
  let scanOpen = $state(false);

  async function search(event?: SubmitEvent, more = false) {
    event?.preventDefault();
    const q = term.trim();
    if (!q || searching) return;
    searching = true;
    error = null;
    try {
      const res = await findReturnBills(client, businessId, {
        ...(mode === 'phone' ? { phone: q } : { barcode: q }),
        limit: PAGE,
        offset: more ? (bills?.length ?? 0) : 0,
      });
      bills = more ? [...(bills ?? []), ...res.bills] : res.bills;
      hasMore = res.hasMore;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      searching = false;
    }
  }
</script>

<div class="flex flex-col gap-4" data-return-search={mode}>
  <form class="flex flex-col gap-3" onsubmit={(e) => search(e)}>
    <Field.Root invalid={!!error}>
      <Field.Label
        >{mode === 'phone' ? m.orders_ret_by_phone() : m.orders_ret_by_barcode()}</Field.Label
      >
      <div class="flex gap-2">
        <Input
          bind:value={term}
          type={mode === 'phone' ? 'tel' : 'text'}
          inputmode={mode === 'phone' ? 'tel' : 'text'}
          autocomplete="off"
          spellcheck={false}
          class="h-12 flex-1 text-base"
          disabled={searching}
          data-return-search-input
        />
        <Button
          type="submit"
          size="touch"
          disabled={!term.trim() || searching}
          aria-busy={searching}
        >
          {#if searching}<Spinner class="size-4" label="" />{/if}{m.orders_ret_find()}
        </Button>
      </div>
      <Field.Description
        >{mode === 'phone'
          ? m.orders_ret_phone_hint()
          : m.orders_ret_barcode_hint()}</Field.Description
      >
      {#if error}<Field.Error>{error}</Field.Error>{/if}
    </Field.Root>
    {#if canScan && mode === 'barcode'}
      <Button
        variant="outline"
        size="touch"
        class="self-start"
        disabled={searching}
        onclick={() => (scanOpen = true)}
      >
        <Icon name="barcode" />{m.orders_ret_scan_item()}
      </Button>
    {/if}
  </form>

  <div aria-live="polite" class="contents">
    {#if bills && bills.length === 0}
      <p class="text-sm text-muted-foreground" data-return-search-none>
        {m.orders_ret_found_none()}
      </p>
    {:else if bills}
      <ul class="flex flex-col divide-y border-y" aria-label={m.orders_ret_found_list()}>
        {#each bills as b (b.orderId)}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-1 py-2" data-return-bill>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[0.9375rem] text-foreground"
                >{b.invoiceNumber ?? b.orderNumber}</span
              >
              <span class="truncate text-[0.8125rem] text-muted-foreground"
                >{formatDateTime(b.createdAt, { timeZone: timezone })} · {m.orders_ret_found_items({
                  count: b.itemCount,
                  names: b.itemNames.join(', '),
                })}</span
              >
            </span>
            <span class="text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{apiMoney(b.total, b.currency)}</span
            >
            <Button variant="outline" size="touch" onclick={() => onPick(b.orderId)}
              >{m.orders_ret_pick_bill()}</Button
            >
          </li>
        {/each}
      </ul>
      {#if hasMore}
        <Button
          variant="ghost"
          size="touch"
          class="self-start"
          disabled={searching}
          onclick={() => search(undefined, true)}>{m.orders_ret_found_more()}</Button
        >
      {/if}
    {/if}
  </div>
</div>

{#if canScan && mode === 'barcode'}
  <CameraScanSheet
    open={scanOpen}
    title={m.orders_ret_scan_item()}
    description={m.orders_ret_barcode_hint()}
    onOpenChange={(o) => (scanOpen = o)}
    onCode={(code) => {
      term = code;
      void search();
    }}
  />
{/if}
