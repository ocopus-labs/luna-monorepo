<script lang="ts">
  import {
    previewBillSplit,
    toPresentedError,
    type BillSplitPreview,
    type BillSplitRequest,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, QuantityStepper, SegmentedControl, Skeleton, cn } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { money } from '$lib/pos/money';

  /**
   * Split bill (QA P2-1): pay one table's bill as several payments on the
   * same order, in equal parts or by item. The share is the server's
   * (`POST …/payments/split/preview`, the same sum the payment checks under
   * the lock), shown with its service charge and each tax head. `onShare`
   * hands the panel the request and amount to pay, or null while there is
   * nothing payable. `version` changes after every payment, to read the
   * next share.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    orderId: string;
    currency: string;
    version: string;
    onShare: (
      share: { request: BillSplitRequest; totalMinor: bigint; label: string } | null,
    ) => void;
  }

  let { client, businessId, orderId, currency, version, onShare }: Props = $props();

  const fmt = (minor: bigint) => money(minor, currency);
  const REFUSALS: Record<string, () => string> = {
    SPLIT_NOT_AVAILABLE: m.err_split_not_available,
    SPLIT_MODE_MISMATCH: m.err_split_mode_mismatch,
    SPLIT_ALREADY_PAID: m.err_split_already_paid,
    SPLIT_LINES_INVALID: m.err_split_lines_invalid,
    SPLIT_BALANCE_MISMATCH: m.err_split_balance_mismatch,
  };
  const errorSentence = (code: string) => (REFUSALS[code] ?? m.err_split_balance_mismatch)();
  let mode = $state<'equal' | 'items'>('equal');
  let parts = $state(2);
  /** By item: units of each line this guest pays for. */
  let picks = $state<Record<string, number>>({});
  let preview = $state.raw<BillSplitPreview | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let seq = 0;

  const request = $derived<BillSplitRequest | null>(
    mode === 'equal'
      ? { mode: 'equal', parts }
      : Object.entries(picks).some(([, q]) => q > 0)
        ? {
            mode: 'items',
            lines: Object.entries(picks)
              .filter(([, q]) => q > 0)
              .map(([lineId, quantity]) => ({ lineId, quantity })),
          }
        : null,
  );

  async function load(req: BillSplitRequest | null) {
    const mine = ++seq;
    loading = true;
    error = null;
    try {
      const next = await previewBillSplit(client, businessId, orderId, req, currency);
      if (mine !== seq) return;
      preview = next;
      // Once the bill is split one way, later shares keep to it.
      if (next.mode && next.mode !== mode) mode = next.mode;
      if (next.mode === 'equal' && next.parts && next.parts !== parts) parts = next.parts;
    } catch (e) {
      if (mine !== seq) return;
      error = toPresentedError(e).message;
      preview = null;
    } finally {
      if (mine === seq) loading = false;
    }
  }

  // A payment went through (or the order changed): start the next share.
  $effect(() => {
    void version;
    untrack(() => {
      picks = {};
    });
  });

  $effect(() => {
    void version;
    const req = request;
    const t = setTimeout(() => void load(req), 150);
    return () => clearTimeout(t);
  });

  const locked = $derived(!!preview?.mode);
  const share = $derived(preview?.share ?? null);
  const refusal = $derived(preview?.refusal ?? null);
  const shareLabel = $derived(
    share
      ? mode === 'equal' && share.parts
        ? m.pay_split_share_of({ part: share.part, parts: share.parts })
        : m.pay_split_guest({ part: share.part })
      : '',
  );

  $effect(() => {
    if (share && request && !refusal && !loading) {
      onShare({ request, totalMinor: share.totalMinor, label: shareLabel });
    } else {
      onShare(null);
    }
  });

  function setPick(lineId: string, q: number) {
    picks = { ...picks, [lineId]: q };
  }
</script>

<section class="flex flex-col gap-4" aria-label={m.pay_split_bill()} data-split-bill>
  {#if preview?.blocked}
    <Alert tone="info" role="status">{m.err_split_not_available()}</Alert>
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        aria-label={m.pay_split_bill_how()}
        value={mode}
        size="touch"
        disabled={locked}
        options={[
          { value: 'equal', label: m.pay_split_equal_parts() },
          { value: 'items', label: m.pay_split_by_item() },
        ]}
        onValueChange={(v) => (mode = v as 'equal' | 'items')}
      />
      {#if mode === 'equal'}
        <span class="flex items-center gap-2 text-sm text-muted-foreground">
          <RichText text={m.pay_split_into({ parts: slot('parts') })}>
            {#snippet part()}<QuantityStepper
                value={parts}
                label={m.pay_split_parts()}
                min={2}
                max={20}
                size="compact"
                disabled={locked}
                onValueChange={(v) => (parts = v)}
              />{/snippet}
          </RichText>
        </span>
      {/if}
    </div>

    {#if mode === 'items'}
      {#if !preview && loading}
        <div class="flex flex-col gap-2" aria-busy="true">
          <Skeleton class="h-12 w-full" /><Skeleton class="h-12 w-full" />
        </div>
      {:else if preview}
        <ul class="flex flex-col divide-y border-y" aria-label={m.pay_split_items_label()}>
          {#each preview.lines as line (line.lineId)}
            {@const left = line.quantity - line.paidQuantity}
            <li class="flex min-h-14 items-center justify-between gap-3 py-2" data-split-line>
              <span class="flex min-w-0 flex-col">
                <span
                  class={cn(
                    'line-clamp-2 text-[0.9375rem]',
                    left > 0 ? 'text-foreground' : 'text-muted-foreground line-through',
                  )}>{line.name}</span
                >
                <span class="text-[0.8125rem] text-muted-foreground tabular-nums">
                  {left > 0
                    ? m.pay_split_left_of({
                        left,
                        quantity: line.quantity,
                        each: fmt(line.unitMinor),
                      })
                    : m.pay_split_line_paid()}
                </span>
              </span>
              {#if left > 0}
                <QuantityStepper
                  value={picks[line.lineId] ?? 0}
                  label={line.name}
                  min={0}
                  max={left}
                  size="compact"
                  onValueChange={(v) => setPick(line.lineId, v)}
                />
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}

    {#if error}
      <Alert tone="destructive" role="alert">{error}</Alert>
    {:else if refusal && request}
      <Alert tone="warning" role="status">{errorSentence(refusal)}</Alert>
    {:else if share}
      <dl class="flex flex-col gap-1 text-sm" aria-live="polite" data-split-share-summary>
        <div class="flex justify-between font-semibold text-foreground">
          <dt>{shareLabel}</dt>
          <dd class="tabular-nums" data-split-total>{fmt(share.totalMinor)}</dd>
        </div>
        <div class="flex justify-between text-muted-foreground">
          <dt>{m.pay_split_items_part()}</dt>
          <dd class="tabular-nums">{fmt(share.subtotalMinor)}</dd>
        </div>
        {#if share.discountMinor > 0n}
          <div class="flex justify-between text-muted-foreground">
            <dt>{m.pay_split_discount_part()}</dt>
            <dd class="tabular-nums">−{fmt(share.discountMinor)}</dd>
          </div>
        {/if}
        {#if share.serviceChargeMinor > 0n}
          <div class="flex justify-between text-muted-foreground">
            <dt>{m.pay_split_service_part()}</dt>
            <dd class="tabular-nums">{fmt(share.serviceChargeMinor)}</dd>
          </div>
        {/if}
        {#each share.taxLines as t (t.label)}
          <div class="flex justify-between text-muted-foreground">
            <dt>{t.label}</dt>
            <dd class="tabular-nums">{fmt(t.amountMinor)}</dd>
          </div>
        {/each}
        {#if preview && preview.paid > 0}
          <p class="pt-1 text-[0.8125rem] text-muted-foreground">
            {m.pay_split_paid_so_far({ count: preview.paid })}
          </p>
        {/if}
      </dl>
    {:else if mode === 'items' && preview && !request}
      <p class="text-sm text-muted-foreground">{m.pay_split_pick_items()}</p>
    {/if}
  {/if}
</section>
