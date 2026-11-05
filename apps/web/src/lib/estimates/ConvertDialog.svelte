<script lang="ts">
  import {
    ApiError,
    convertEstimate,
    estimateKeys,
    invalidateEstimates,
    previewEstimateConversion,
    toPresentedError,
    type Estimate,
    type EstimateConvertLine,
    type EstimateConvertResult,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    Dialog,
    Field,
    Skeleton,
    type BadgeTone,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { estimateMoney } from './format';

  /**
   * RX-70: turn an estimate into an order (MANAGER+). The server prices
   * every line from today's catalog first; this shows each line then and
   * now (up, down, same, no longer sold, typed by hand), both totals, and
   * asks before leaving typed lines off. Confirming sends the total shown:
   * if prices moved meanwhile the server says so and the new figures load.
   * The order then goes through the normal flow (payment invoices it).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    estimate: Estimate;
    onConverted: (result: EstimateConvertResult) => void;
  }
  let { open = $bindable(false), client, businessId, estimate, onConverted }: Props = $props();
  const queryClient = useQueryClient();
  const ref = $derived({ businessId, estimateId: estimate.id });

  const preview = createQuery(() => ({
    queryKey: estimateKeys.convert(ref),
    queryFn: () => previewEstimateConversion(client, ref),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
  }));
  const p = $derived(preview.data);
  let dropManual = $state(false);
  let stockOverride = $state(false);
  let outOfStock = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let repriced = $state(false);

  $effect(() => {
    if (!open) {
      dropManual = false;
      stockOverride = false;
      outOfStock = false;
      error = null;
      repriced = false;
    }
  });

  const CHANGE_TONE: Record<EstimateConvertLine['change'], BadgeTone> = {
    same: 'neutral',
    up: 'warning',
    down: 'success',
    unavailable: 'destructive',
    manual: 'outline',
  };
  function changeLabel(c: EstimateConvertLine['change']): string {
    switch (c) {
      case 'same':
        return m.orders_est_conv_same();
      case 'up':
        return m.orders_est_conv_up();
      case 'down':
        return m.orders_est_conv_down();
      case 'unavailable':
        return m.orders_est_conv_unavailable();
      case 'manual':
        return m.orders_est_conv_manual();
    }
  }
  const money = (v: string | null | undefined) =>
    v ? estimateMoney(v, p?.currency ?? 'INR') : '—';
  const carried = $derived((p?.lines ?? []).filter((l) => l.now !== null).length);
  const blocked = $derived(!p || carried === 0 || (p.manualLines > 0 && !dropManual));

  async function confirm() {
    if (!p || busy || blocked) return;
    busy = true;
    error = null;
    try {
      const result = await convertEstimate(client, ref, {
        expectedTotal: Number(p.orderTotal),
        ...(p.manualLines > 0 && { dropManualLines: true }),
        ...(stockOverride && { stockOverride: true }),
      });
      await invalidateEstimates(queryClient, businessId);
      open = false;
      onConverted(result);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === 'ESTIMATE_REPRICED') {
        repriced = true;
        await preview.refetch();
      } else if (code === 'ITEM_OUT_OF_STOCK') {
        outOfStock = true;
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-2xl" data-estimate-convert>
    <Dialog.Header>
      <Dialog.Title>{m.orders_est_conv_title({ number: estimate.number })}</Dialog.Title>
      <Dialog.Description>{m.orders_est_conv_desc()}</Dialog.Description>
    </Dialog.Header>

    {#if preview.isPending}
      <div class="flex flex-col gap-3" aria-hidden="true">
        <Skeleton class="h-6 w-full" /><Skeleton class="h-6 w-full" /><Skeleton class="h-6 w-2/3" />
      </div>
    {:else if preview.isError}
      <Alert tone="destructive" title={toPresentedError(preview.error).message}>
        {#snippet actions()}<Button variant="outline" size="sm" onclick={() => preview.refetch()}
            >{m.common_retry()}</Button
          >{/snippet}
      </Alert>
    {:else if p}
      <div class="flex flex-col gap-4">
        {#if repriced}<Alert tone="warning">{m.orders_est_conv_repriced()}</Alert>{/if}
        {#if p.expired}<Alert tone="info">{m.orders_est_conv_expired()}</Alert>{/if}
        <ul class="divide-y border-y" aria-label={m.orders_est_conv_lines()}>
          {#each p.lines as l (l.lineIndex)}
            <li
              class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3"
              data-convert-line={l.change}
            >
              <span class="min-w-0 flex-1">
                <span class="block font-medium text-foreground">{l.name}</span>
                <span class="text-sm text-muted-foreground tabular-nums"
                  >{m.orders_est_conv_qty_unit({
                    qty: String(l.quantity),
                    then: money(l.beforeUnit),
                    now: money(l.nowUnit),
                  })}</span
                >
              </span>
              <span class="flex items-center gap-3 tabular-nums">
                {#if l.now !== null && l.change !== 'same'}
                  <span class="text-sm text-muted-foreground line-through">{money(l.before)}</span>
                {/if}
                <span class="font-medium text-foreground"
                  >{l.now !== null ? money(l.now) : money(l.before)}</span
                >
                <Badge tone={CHANGE_TONE[l.change]}>{changeLabel(l.change)}</Badge>
              </span>
            </li>
          {/each}
        </ul>
        <dl class="flex flex-col gap-1 text-sm tabular-nums">
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.orders_est_conv_estimate_total()}</dt>
            <dd class="text-foreground">{money(p.estimateTotal)}</dd>
          </div>
          <div class="flex justify-between gap-4 text-base font-semibold">
            <dt class="text-foreground">{m.orders_est_conv_order_total()}</dt>
            <dd class="text-foreground" data-order-total>{money(p.orderTotal)}</dd>
          </div>
        </dl>
        {#if p.manualLines > 0}
          <Field.Root orientation="horizontal" class="items-start gap-3 border-t pt-4">
            <Checkbox checked={dropManual} onCheckedChange={(v) => (dropManual = v === true)} />
            <div class="flex min-w-0 flex-col">
              <Field.Label class="font-normal"
                >{m.orders_est_conv_drop_manual({ count: p.manualLines })}</Field.Label
              >
              <Field.Description>{m.orders_est_conv_drop_manual_help()}</Field.Description>
            </div>
          </Field.Root>
        {/if}
        {#if p.unavailableLines > 0}
          <p class="text-sm text-muted-foreground">
            {m.orders_est_conv_unavailable_note({ count: p.unavailableLines })}
          </p>
        {/if}
        {#if outOfStock}
          <Alert tone="warning" title={m.orders_est_conv_out_of_stock()}>
            {#snippet actions()}<Button
                variant="outline"
                size="sm"
                onclick={() => {
                  stockOverride = true;
                  outOfStock = false;
                  void confirm();
                }}>{m.orders_est_conv_sell_anyway()}</Button
              >{/snippet}
          </Alert>
        {/if}
        <p class="text-xs text-muted-foreground">{m.orders_est_conv_flow_note()}</p>
      </div>
    {/if}

    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button onclick={confirm} loading={busy} disabled={busy || blocked} data-confirm-convert>
        {m.orders_est_conv_confirm()}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
