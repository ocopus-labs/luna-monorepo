<script lang="ts">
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
      return kind === 'adjust' ? 'Enter what is on the shelf now.' : 'Enter a quantity.';
    if (kind !== 'adjust' && preview.delta === '0.000') return 'Enter a quantity above zero.';
    return null;
  });
  const reasonError = $derived(touched && kind !== 'add' && !reason ? 'Pick a reason.' : null);
  const noteError = $derived(
    touched && reason === 'other' && !note.trim() ? 'Say what happened.' : null,
  );
  const wasteValue = $derived(
    seeCost && kind === 'waste' && preview
      ? valueOf(preview.delta, item.avgCostBase ?? null)
      : null,
  );

  const title = $derived(
    kind === 'add' ? 'Add stock' : kind === 'waste' ? 'Log waste' : 'Adjust on hand',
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
          ? `${item.name}: ${show(result.item.stockBase)} on hand`
          : `${item.name} already had that on hand`,
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STOCK_WOULD_GO_NEGATIVE') {
        const onHand =
          (e.details as { onHandBase?: string } | undefined)?.onHandBase ?? item.stockBase;
        error = `Only ${show(onHand)} on hand. Count it first if the shelf has more.`;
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
          {item.name} · {show(item.stockBase)} on hand
        </Dialog.Description>
      </Dialog.Header>

      <QtyUnitField
        label={kind === 'adjust' ? 'Set on hand to' : kind === 'waste' ? 'Thrown away' : 'Quantity'}
        bind:qty
        bind:unit
        {units}
        touch
        required
        error={qtyError}
      />

      {#if kind === 'add' && canCost}
        <Field.Root>
          <Field.Label>Cost per {units.find((u) => u.value === unit)?.label ?? unit}</Field.Label>
          <MoneyInput
            bind:value={() => cost, (v) => ((cost = v), (costEdited = true))}
            {currency}
          />
          <Field.Description
            >Updates the average cost. Leave it if you don’t know.</Field.Description
          >
        </Field.Root>
      {/if}

      {#if kind !== 'add'}
        <Field.Root invalid={!!reasonError} required>
          <Field.Label>Reason</Field.Label>
          <Select bind:value={reason} options={reasons} placeholder="Pick a reason" />
          <Field.Error message={reasonError ?? undefined} />
        </Field.Root>
      {/if}
      <Field.Root invalid={!!noteError} required={reason === 'other'}>
        <Field.Label>Note{reason === 'other' ? '' : ' (optional)'}</Field.Label>
        <Textarea bind:value={note} rows={2} maxlength={500} />
        <Field.Error message={noteError ?? undefined} />
      </Field.Root>

      {#if preview}
        <p class="text-sm leading-6 text-muted-foreground tabular-nums" role="status">
          {#if kind === 'adjust'}
            This records <span class="font-medium text-foreground"
              >{signedQuantity(preview.delta, item.baseUnit, item.displayUnit)}</span
            > as an adjustment. For a full correction, start a count.
          {:else}
            {show(item.stockBase)} →
            <span class="font-medium text-foreground">{show(preview.after)}</span>
            {#if wasteValue}· {signedMoneyLabel(wasteValue, currency)}{/if}
          {/if}
        </p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}>Cancel</Button>
        <Button
          type="submit"
          size="touch"
          variant={kind === 'waste' ? 'destructive' : 'primary'}
          disabled={busy}
        >
          {busy
            ? 'Saving…'
            : kind === 'add'
              ? 'Add stock'
              : kind === 'waste'
                ? 'Log waste'
                : 'Save'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
