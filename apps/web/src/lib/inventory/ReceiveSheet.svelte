<script lang="ts">
  import {
    ApiError,
    fetchInventorySettings,
    formatQuantity,
    invalidatePurchasing,
    inventoryKeys,
    isPrice,
    previewReceive,
    priceForWire,
    qtyForWire,
    receivePurchaseOrder,
    scaleBase,
    toMilli,
    toPresentedError,
    type PolicyClient,
    type PurchaseOrder,
    type PurchaseOrderLine,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { RECEIVE_OVER_REASONS, RECEIVE_SHORT_REASONS } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    Input,
    MoneyInput,
    SegmentedControl,
    Select,
    Sheet,
    Textarea,
    cn,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import type { InventoryAccess, InventoryPage } from './access';
  import {
    isPackUnit,
    poUnit,
    priceInput,
    receiveReasonLabel,
    samePrice,
    trimQty,
  } from './purchasing';

  /**
   * Receive a delivery (inventory-brief §5.7, D14), built for a tablet in the
   * store room: one row per open line with the weighed quantity in the line's
   * unit (48 px), the actual price (cost roles), and a live verdict against
   * the receiving tolerance on the line's running total: within closes it,
   * short stays open or is closed short with a reason, over needs a reason,
   * beyond the over limit is refused. The verdict is a preview; the server
   * judges again. One submit in flight, one idempotency key per attempt.
   */
  interface Props {
    open: boolean;
    po: PurchaseOrder;
    page: InventoryPage;
    access: InventoryAccess;
    client: PolicyClient;
  }
  let { open = $bindable(false), po, page: p, access, client }: Props = $props();
  const queryClient = useQueryClient();

  const settings = createQuery(() => ({
    queryKey: inventoryKeys.settings(p.businessId),
    queryFn: () => fetchInventorySettings(client, p.businessId),
    enabled: open,
  }));
  const rules = $derived({
    enforced: settings.data?.receivingToleranceEnforced ?? true,
    tolerancePct: settings.data?.receivingTolerancePct ?? 2,
    overMaxPct: settings.data?.receivingOverMaxPct ?? 10,
  });

  interface Draft {
    qty: string;
    cost: string;
    close: boolean;
    reason: string;
    note: string;
  }
  const openLines = $derived(po.lines.filter((l) => !l.closed));
  let drafts = $state<Record<string, Draft>>({});
  let note = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let attemptKey = $state('');

  $effect(() => {
    if (!open) return;
    const next: Record<string, Draft> = {};
    for (const l of po.lines.filter((x) => !x.closed))
      next[l.id] = {
        qty: '',
        cost: priceInput(l.unitPrice),
        close: false,
        reason: '',
        note: '',
      };
    drafts = next;
    note = '';
    error = null;
    touched = false;
    attemptKey = crypto.randomUUID();
  });

  const unitOf = (l: PurchaseOrderLine) => poUnit(l);
  const entered = (d: Draft | undefined) => !!d && d.qty.trim() !== '';
  function previewOf(l: PurchaseOrderLine) {
    const d = drafts[l.id];
    if (!d || (!entered(d) && !d.close)) return null;
    return previewReceive({
      orderedBase: l.qtyBase,
      receivedBase: l.receivedBase,
      qty: entered(d) ? d.qty.trim() : '0',
      factorBase: l.factorBase,
      baseUnit: l.baseUnit,
      closeShort: d.close,
      rules,
    });
  }
  function problemOf(l: PurchaseOrderLine): string | null {
    const d = drafts[l.id];
    if (!d) return null;
    if (entered(d) && toMilli(d.qty.trim()) === null) return m.inv_receive_err_scale();
    if (d.cost.trim() && !isPrice(d.cost)) return m.inv_po_err_price();
    const v = previewOf(l);
    if (!v) return null;
    if (v.refused) return m.inv_receive_err_over_max({ pct: rules.overMaxPct });
    if (v.needsReason && !d.reason) return m.inv_err_pick_reason();
    if (v.needsReason && d.reason === 'other' && !d.note.trim())
      return m.inv_err_say_what_happened();
    return null;
  }
  /** The price problem goes under the price field, every other one under the quantity. */
  const isPriceProblem = (problem: string | null | undefined) =>
    !!problem && problem === m.inv_po_err_price();
  const sending = $derived(openLines.filter((l) => entered(drafts[l.id]) || drafts[l.id]?.close));
  const problems = $derived(sending.map((l) => problemOf(l)).filter(Boolean));
  const shortReasons = $derived(
    RECEIVE_SHORT_REASONS.map((r) => ({ value: r, label: receiveReasonLabel(r) })),
  );
  const overReasons = $derived(
    RECEIVE_OVER_REASONS.map((r) => ({ value: r, label: receiveReasonLabel(r) })),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (busy) return;
    if (!sending.length) {
      error = m.inv_receive_err_nothing();
      return;
    }
    if (problems.length) return;
    busy = true;
    try {
      const items = sending.map((l) => {
        const d = drafts[l.id]!;
        const v = previewOf(l);
        const cost = d.cost.trim();
        return {
          purchaseOrderItemId: l.id,
          receivedQuantity: entered(d) ? qtyForWire(d.qty) : 0,
          ...(access.seeCost && cost && !samePrice(cost, l.unitPrice)
            ? { unitCost: priceForWire(cost) }
            : {}),
          ...(d.close && v?.verdict === 'short_closed' ? { closeShort: true } : {}),
          ...(v?.needsReason && d.reason ? { reasonCode: d.reason } : {}),
          ...(d.note.trim() ? { note: d.note.trim() } : {}),
        };
      });
      const result = await receivePurchaseOrder(client, p.businessId, po.id, {
        items,
        idempotencyKey: attemptKey,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      attemptKey = crypto.randomUUID();
      await invalidatePurchasing(queryClient, p.businessId);
      open = false;
      const st = result.purchaseOrder.status;
      toast.success(
        result.idempotentReplay
          ? m.inv_receive_toast_replay()
          : st === 'received'
            ? m.inv_receive_toast_full({ number: po.orderNumber })
            : m.inv_receive_toast_part({ number: po.orderNumber }),
      );
    } catch (e) {
      error = toPresentedError(e).message;
      // The order moved under us (closed line, status, tolerance): show the
      // server's message and reload the PO behind the sheet.
      if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
        attemptKey = crypto.randomUUID();
        await invalidatePurchasing(queryClient, p.businessId);
      }
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(46rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={submit} novalidate>
      <Sheet.Header class="gap-1 border-b px-6 pt-6 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
          >{m.inv_receive_title({ number: po.orderNumber })}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground">
          {m.inv_receive_lead({
            supplier: po.supplier?.name ?? m.inv_no_supplier(),
            pct: rules.enforced ? rules.tolerancePct : 0,
          })}
        </Sheet.Description>
      </Sheet.Header>

      <div class="min-h-0 flex-1 overflow-y-auto px-6">
        {#if settings.isError}
          <Alert tone="warning" class="mt-5">{m.inv_receive_rules_error()}</Alert>
        {/if}
        <ul class="divide-y" aria-label={m.inv_receive_lines()}>
          {#each openLines as l (l.id)}
            {@const d = drafts[l.id]}
            {@const v = previewOf(l)}
            {@const problem = touched ? problemOf(l) : v?.refused ? problemOf(l) : null}
            {#if d}
              <li class="flex flex-col gap-3 py-5">
                <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span class="text-base font-medium text-foreground">{l.name}</span>
                  <span class="text-sm text-muted-foreground tabular-nums">
                    {m.inv_receive_ordered_so_far({
                      ordered: trimQty(l.quantity),
                      received: trimQty(l.receivedQuantity),
                      unit: unitOf(l),
                    })}
                  </span>
                </div>
                <div
                  class={cn(
                    'grid items-start gap-3',
                    access.seeCost ? 'sm:grid-cols-[minmax(0,1fr)_12rem]' : '',
                  )}
                >
                  <Field.Root invalid={!!problem && !v?.needsReason && !isPriceProblem(problem)}>
                    <Field.Label>{m.inv_receive_arrived({ unit: unitOf(l) })}</Field.Label>
                    <Input
                      bind:value={d.qty}
                      inputmode="decimal"
                      autocomplete="off"
                      placeholder={trimQty(l.quantity)}
                      class="h-12 text-lg tabular-nums"
                    />
                    {@const asBase =
                      isPackUnit(l) && entered(d) ? scaleBase(d.qty.trim(), l.factorBase) : null}
                    {#if asBase}
                      <Field.Description
                        >= {formatQuantity(asBase, l.baseUnit, l.displayUnit)}</Field.Description
                      >
                    {/if}
                    <Field.Error
                      message={problem && !v?.needsReason && !v?.refused && !isPriceProblem(problem)
                        ? problem
                        : undefined}
                    />
                  </Field.Root>
                  {#if access.seeCost}
                    <Field.Root invalid={isPriceProblem(problem)}>
                      <Field.Label>{m.inv_price_per({ unit: unitOf(l) })}</Field.Label>
                      <MoneyInput
                        bind:value={d.cost}
                        currency={p.currency}
                        decimals={4}
                        class="h-12 text-lg"
                      />
                      <Field.Error message={isPriceProblem(problem) ? problem! : undefined} />
                    </Field.Root>
                  {/if}
                </div>

                {#if v}
                  <div class="flex flex-col gap-3" role="status" aria-live="polite">
                    {#if v.refused}
                      <p class="flex items-center gap-2 text-sm text-destructive">
                        <Icon name="x-circle" size={16} />
                        <span
                          ><RichText
                            text={m.inv_receive_refused_rich({
                              over: slot('over'),
                              max: rules.overMaxPct,
                            })}
                            >{#snippet part()}<span class="font-medium"
                                >{m.inv_receive_pct_over({ pct: v.pct })}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else if v.verdict === 'within'}
                      <p class="flex items-center gap-2 text-sm text-success">
                        <Icon name="check-circle" size={16} />
                        <span
                          ><RichText text={m.inv_receive_within_rich({ pct: slot('pct') })}
                            >{#snippet part()}<span class="font-medium tabular-nums"
                                >{v.pct === '0.0'
                                  ? m.inv_receive_exact()
                                  : `${v.pct.startsWith('−') ? '' : '+'}${v.pct} %`}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else if v.verdict === 'over'}
                      <p class="flex items-center gap-2 text-sm text-info">
                        <Icon name="info" size={16} />
                        <span
                          ><RichText text={m.inv_receive_over_rich({ over: slot('over') })}
                            >{#snippet part()}<span class="font-medium tabular-nums"
                                >{m.inv_receive_pct_over({ pct: v.pct })}</span
                              >{/snippet}</RichText
                          ></span
                        >
                      </p>
                    {:else}
                      <p class="flex items-center gap-2 text-sm text-warning-soft-foreground">
                        <Icon name="warning" size={16} />
                        <span class="font-medium tabular-nums"
                          >{m.inv_receive_pct_short({ pct: v.pct })}</span
                        >
                      </p>
                      {#if access.closeShort}
                        <SegmentedControl
                          aria-label={m.inv_receive_rest_of({ name: l.name })}
                          size="touch"
                          value={d.close ? 'close' : 'open'}
                          options={[
                            { value: 'open', label: m.inv_receive_keep_open() },
                            { value: 'close', label: m.inv_receive_close_short() },
                          ]}
                          onValueChange={(val) => (d.close = val === 'close')}
                          class="self-start"
                        />
                      {:else}
                        <p class="text-sm text-muted-foreground">
                          {m.inv_receive_rest_stays()}
                        </p>
                      {/if}
                    {/if}

                    {#if v.needsReason && !v.refused}
                      <div class="grid gap-3 sm:grid-cols-2">
                        <Field.Root invalid={touched && !d.reason} required>
                          <Field.Label>{m.common_reason()}</Field.Label>
                          <Select
                            bind:value={d.reason}
                            options={v.verdict === 'over' ? overReasons : shortReasons}
                            placeholder={m.inv_pick_reason()}
                            class="h-12"
                          />
                          <Field.Error
                            message={touched && !d.reason ? m.inv_err_pick_reason() : undefined}
                          />
                        </Field.Root>
                        <Field.Root
                          invalid={touched && d.reason === 'other' && !d.note.trim()}
                          required={d.reason === 'other'}
                        >
                          <Field.Label
                            >{d.reason === 'other'
                              ? m.common_note()
                              : m.inv_note_optional()}</Field.Label
                          >
                          <Input bind:value={d.note} maxlength={500} class="h-12" />
                          <Field.Error
                            message={touched && d.reason === 'other' && !d.note.trim()
                              ? m.inv_err_say_what_happened()
                              : undefined}
                          />
                        </Field.Root>
                      </div>
                    {/if}
                  </div>
                {:else if access.closeShort && l.variancePct}
                  <Button
                    variant="ghost"
                    size="touch"
                    class="self-start px-0 text-muted-foreground"
                    onclick={() => (d.close = true)}>{m.inv_receive_nothing_more()}</Button
                  >
                {/if}
              </li>
            {/if}
          {/each}
        </ul>

        <Field.Root class="border-t py-5">
          <Field.Label>{m.inv_receive_delivery_note()}</Field.Label>
          <Textarea
            bind:value={note}
            rows={2}
            maxlength={500}
            placeholder={m.inv_receive_note_placeholder()}
          />
        </Field.Root>
      </div>

      <Sheet.Footer class="flex-col gap-3 border-t px-6 py-4 sm:flex-col sm:justify-start">
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm text-muted-foreground tabular-nums" role="status">
            {m.inv_receive_sending({ sending: sending.length, count: openLines.length })}
          </span>
          <div class="flex gap-2">
            <Button variant="outline" size="touch" onclick={() => (open = false)}
              >{m.common_cancel()}</Button
            >
            <Button
              type="submit"
              size="touch"
              loading={busy}
              disabled={touched && problems.length > 0}
            >
              {#if !busy}<Icon name="delivery" size={16} />{/if}{m.inv_receive()}
            </Button>
          </div>
        </div>
      </Sheet.Footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
