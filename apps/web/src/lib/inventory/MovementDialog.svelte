<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    ApiError,
    costPerUnit,
    entryUnitsFor,
    formatQuantity,
    invalidateInventory,
    postStockMovement,
    previewOnHand,
    qtyForWire,
    signedMoneyLabel,
    signedQuantity,
    toPresentedError,
    valueOf,
    type InventoryItem,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { ADJUST_REASONS, WASTE_REASONS } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, MoneyInput, Select, Textarea, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import QtyUnitField from './QtyUnitField.svelte';
  import { reasonLabel, type MovementKind } from './format';

  /**
   * Quick stock dialogs (inventory-brief §5.1): Add stock, Log waste and
   * Adjust. Roles are the server's (BE-INV-06): STAFF add without a cost and
   * log waste with a reason; managers adjust and enter costs. Each attempt
   * carries an idempotency key, so a retried tap never moves stock twice.
   * The preview is a hint; the server's figure is what the list shows next.
   */

  interface Props {
    open: boolean;
    kind: MovementKind;
    item: InventoryItem;
    businessId: string;
    currency: string;
    client: PolicyClient;
    /** Managers: cost on add. */
    canCost: boolean;
    seeCost: boolean;
  }
  let {
    open = $bindable(false),
    kind,
    item,
    businessId,
    currency,
    client,
    canCost,
    seeCost,
  }: Props = $props();

  const queryClient = useQueryClient();

  const units = $derived.by(() => {
    const list = entryUnitsFor(item.baseUnit, item.units);
    return list.some((u) => u.value === item.displayUnit)
      ? list
      : [{ value: item.displayUnit, label: item.displayUnit }, ...list];
  });

  let qty = $state('');
  let unit = $state('');
  let cost = $state('');
  let costEdited = $state(false);
  let reason = $state('');
  let note = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      qty = '';
      unit = item.displayUnit;
      cost = '';
      costEdited = false;
      reason = '';
      note = '';
      error = null;
      touched = false;
      attemptKey = crypto.randomUUID();
    }
  });

  // The cost field follows the unit until someone types in it.
  $effect(() => {
    if (!open || kind !== 'add' || !canCost || costEdited) return;
    cost =
      costPerUnit(item.lastCostBase ?? item.avgCostBase ?? null, unit, item.baseUnit, item.units) ??
      '';
  });

  const reasons = $derived(
    (kind === 'waste' ? WASTE_REASONS : ADJUST_REASONS).map((r) => ({
      value: r,
      label: reasonLabel(r),
    })),
  );
  const preview = $derived(
    qty.trim()
      ? previewOnHand(item.stockBase, kind, qty.trim(), unit, item.baseUnit, item.units)
      : null,
  );
  const qtyError = $derived.by(() => {
    if (!touched) return null;
    if (!preview)
      return kind === 'adjust' ? m.inv_move_err_shelf_now() : m.inv_err_enter_quantity();
    if (kind !== 'adjust' && preview.delta === '0.000') return m.inv_err_quantity_above_zero();
    return null;
  });
  const reasonError = $derived(
    touched && kind !== 'add' && !reason ? m.inv_err_pick_reason() : null,
  );
  const noteError = $derived(
    touched && reason === 'other' && !note.trim() ? m.inv_err_say_what_happened() : null,
  );
  const wasteValue = $derived(
    seeCost && kind === 'waste' && preview
      ? valueOf(preview.delta, item.avgCostBase ?? null)
      : null,
  );

  const title = $derived(
    kind === 'add'
      ? m.inv_add_stock()
      : kind === 'waste'
        ? m.inv_ui_write_off_action({ vertical: businessVertical() })
        : m.inv_adjust_on_hand(),
  );
  const show = (base: string) => formatQuantity(base, item.baseUnit, item.displayUnit);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (qtyError || reasonError || noteError || !preview || busy) return;
    busy = true;
    error = null;
    try {
      const result = await postStockMovement(client, businessId, item.id, {
        kind,
        qty: qtyForWire(qty),
        unit,
        ...(kind === 'add' && canCost && cost.trim() ? { unitCost: qtyForWire(cost) } : {}),
        ...(kind !== 'add' ? { reasonCode: reason } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        idempotencyKey: attemptKey,
      });
      await invalidateInventory(queryClient, businessId);
      open = false;
      toast.success(
        result.movement
          ? `${item.name}: ${m.inv_on_hand_qty({ qty: show(result.item.stockBase) })}`
          : m.inv_move_already_on_hand({ name: item.name }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STOCK_WOULD_GO_NEGATIVE') {
        const onHand =
          (e.details as { onHandBase?: string } | undefined)?.onHandBase ?? item.stockBase;
        error = m.inv_move_only_on_hand({ qty: show(onHand) });
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description>
          {item.name} · {m.inv_on_hand_qty({ qty: show(item.stockBase) })}
        </Dialog.Description>
      </Dialog.Header>

      <QtyUnitField
        label={kind === 'adjust'
          ? m.inv_move_set_on_hand_to()
          : kind === 'waste'
            ? m.inv_ui_written_off_qty({ vertical: businessVertical() })
            : m.inv_quantity()}
        bind:qty
        bind:unit
        {units}
        touch
        required
        error={qtyError}
      />

      {#if kind === 'add' && canCost}
        <Field.Root>
          <Field.Label
            >{m.inv_cost_per({
              unit: units.find((u) => u.value === unit)?.label ?? unit,
            })}</Field.Label
          >
          <MoneyInput
            bind:value={() => cost, (v) => ((cost = v), (costEdited = true))}
            {currency}
          />
          <Field.Description>{m.inv_move_cost_help()}</Field.Description>
        </Field.Root>
      {/if}

      {#if kind !== 'add'}
        <Field.Root invalid={!!reasonError} required>
          <Field.Label>{m.common_reason()}</Field.Label>
          <Select bind:value={reason} options={reasons} placeholder={m.inv_pick_reason()} />
          <Field.Error message={reasonError ?? undefined} />
        </Field.Root>
      {/if}
      <Field.Root invalid={!!noteError} required={reason === 'other'}>
        <Field.Label>{reason === 'other' ? m.common_note() : m.inv_note_optional()}</Field.Label>
        <Textarea bind:value={note} rows={2} maxlength={500} />
        <Field.Error message={noteError ?? undefined} />
      </Field.Root>

      {#if preview}
        <p class="text-sm leading-6 text-muted-foreground tabular-nums" role="status">
          {#if kind === 'adjust'}
            <RichText text={m.inv_move_adjust_preview_rich({ qty: slot('qty') })}
              >{#snippet part()}<span class="font-medium text-foreground"
                  >{signedQuantity(preview.delta, item.baseUnit, item.displayUnit)}</span
                >{/snippet}</RichText
            >
          {:else}
            {show(item.stockBase)} →
            <span class="font-medium text-foreground">{show(preview.after)}</span>
            {#if wasteValue}· {signedMoneyLabel(wasteValue, currency)}{/if}
          {/if}
        </p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button
          type="submit"
          size="touch"
          variant={kind === 'waste' ? 'destructive' : 'primary'}
          disabled={busy}
        >
          {busy
            ? m.common_saving()
            : kind === 'add'
              ? m.inv_add_stock()
              : kind === 'waste'
                ? m.inv_ui_write_off_action({ vertical: businessVertical() })
                : m.common_save()}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
