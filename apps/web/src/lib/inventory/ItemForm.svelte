<script lang="ts">
  import {
    ApiError,
    compareQty,
    costPerUnit,
    createInventoryItem,
    entryUnitsFor,
    inUnit,
    invalidateInventory,
    qtyForWire,
    toPresentedError,
    updateInventoryItem,
    type CreateInventoryItemInput,
    type InventoryItem,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    baseUnitOf,
    INVENTORY_KINDS,
    type InventoryCategory,
    type InventoryKind,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    IconButton,
    Input,
    MoneyInput,
    SegmentedControl,
    Select,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import QtyUnitField from './QtyUnitField.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { defaultInventoryCategory } from '@ocopus/domain/browser';
  import { businessVertical } from '$lib/i18n/vertical';
  import { categoryOptions } from './format';
  import { kindHelp, kindWord, unitFamilyLabel } from './labels';
  import ScanInput from '$lib/scan/ScanInput.svelte';

  /**
   * The item form (inventory-brief §5.1), new and edit. The unit picked first
   * fixes the family (weight → g, volume → ml, count → pc); once an item has
   * stock, movements or recipes the API refuses a family change
   * (`UNIT_FAMILY_LOCKED`) and the message shows on the unit. Quantities and
   * the cost are entered in the display unit; the API stores base units.
   */
  interface Props {
    item: InventoryItem | null;
    businessId: string;
    currency: string;
    client: PolicyClient;
    canCost: boolean;
    onSaved: (item: InventoryItem) => void;
    onCancel: () => void;
  }
  let { item, businessId, currency, client, canCost, onSaved, onCancel }: Props = $props();
  const queryClient = useQueryClient();

  const UNIT_OPTIONS = $derived(
    (
      [
        ['kg', 'kg', 'g'],
        ['g', 'g', 'g'],
        ['l', 'L', 'ml'],
        ['ml', 'ml', 'ml'],
        ['piece', 'pc', 'pc'],
        ['dozen', 'dozen', 'pc'],
        ['pack', 'pack', 'pc'],
        ['bottle', 'bottle', 'pc'],
      ] as const
    ).map(([value, label, base]) => ({ value, label, hint: unitFamilyLabel(base) })),
  );

  // The form seeds once from the item it opened with.
  const init = untrack(() => item);
  type UnitRow = { key: string; name: string; qty: string; unit: string };
  const seedUnits = (): UnitRow[] =>
    (init?.units ?? []).map((u) => {
      const big = init!.baseUnit === 'g' ? 'kg' : init!.baseUnit === 'ml' ? 'l' : 'piece';
      return { key: u.id, name: u.name, qty: inUnit(u.factorBase, big, init!.baseUnit), unit: big };
    });

  let name = $state(init?.name ?? '');
  let kind = $state<InventoryKind>((init?.kind as InventoryKind) ?? 'raw');
  let category = $state<string>(init?.category ?? defaultInventoryCategory(businessVertical()));
  let displayUnit = $state(init?.displayUnit ?? 'kg');
  let units = $state<UnitRow[]>(seedUnits());
  let openingQty = $state('');
  let openingUnit = $state(init?.displayUnit ?? 'kg');
  let par = $state(init ? inUnit(init.parBase, init.displayUnit, init.baseUnit) : '');
  let cost = $state(
    init ? (costPerUnit(init.avgCostBase ?? null, init.displayUnit, init.baseUnit) ?? '') : '',
  );
  let yieldPct = $state(init ? init.yieldPct.replace(/\.00$/, '') : '100');
  let ownTolerance = $state(
    !!init && (init.tolerancePct !== null || init.toleranceAbsBase !== null),
  );
  let tolPct = $state(init?.tolerancePct?.replace(/\.00$/, '') ?? '');
  let tolAbs = $state(
    init?.toleranceAbsBase ? inUnit(init.toleranceAbsBase, init.displayUnit, init.baseUnit) : '',
  );
  let trackStock = $state(init?.trackStock ?? true);
  let gates = $state(init?.gatesAvailability ?? true);
  let restock = $state(init?.restockOnReturn ?? false);
  let barcode = $state(init?.barcode ?? '');
  let gatesTouched = $state(!!init);
  let restockTouched = $state(!!init);

  // Kind defaults (until the switch is touched): supply never 86es a dish;
  // retail goes back on the shelf on a refund.
  $effect(() => {
    if (!gatesTouched) gates = kind !== 'supply';
    if (!restockTouched) restock = kind === 'retail';
  });

  const family = $derived(baseUnitOf(displayUnit) ?? 'pc');
  const unitShort = $derived(
    displayUnit === 'l' ? 'L' : displayUnit === 'piece' ? 'pc' : displayUnit,
  );
  const familyUnits = $derived(
    entryUnitsFor(family).filter((u) => u.value !== 'dozen' || family === 'pc'),
  );
  const openingUnits = $derived([
    ...entryUnitsFor(family),
    ...units
      .filter((u) => u.name.trim())
      .map((u) => ({ value: u.name.trim(), label: u.name.trim() })),
  ]);
  $effect(() => {
    // A unit row's unit follows the family.
    for (const u of units)
      if (!familyUnits.some((f) => f.value === u.unit)) u.unit = familyUnits[0]!.value;
    if (!openingUnits.some((f) => f.value === openingUnit)) openingUnit = displayUnit;
  });

  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let unitError = $state<string | null>(null);
  let rowErrors = $state<Record<number, string>>({});

  const DEC3 = /^\d+(\.\d{1,3})?$/;
  const DEC2 = /^\d+(\.\d{1,2})?$/;
  const errs = $derived.by(() => {
    const e: Record<string, string> = {};
    if (!touched) return e;
    if (!name.trim()) e.name = m.inv_item_err_name();
    if (par.trim() && !DEC3.test(par.trim())) e.par = m.inv_err_number_3dp();
    if (cost.trim() && !DEC2.test(cost.trim())) e.cost = m.inv_err_amount();
    if (
      !DEC2.test(yieldPct.trim()) ||
      compareQty(yieldPct, '1') === -1 ||
      compareQty(yieldPct, '100') === 1
    )
      e.yieldPct = m.inv_err_1_to_100();
    if (!item && openingQty.trim() && !DEC3.test(openingQty.trim()))
      e.opening = m.inv_err_number_3dp();
    if (ownTolerance) {
      if (tolPct.trim() && (!DEC2.test(tolPct.trim()) || compareQty(tolPct, '100') === 1))
        e.tolPct = m.inv_err_0_to_100();
      if (tolAbs.trim() && !DEC3.test(tolAbs.trim())) e.tolAbs = m.inv_err_number();
    }
    units.forEach((u, i) => {
      if (!u.name.trim() || !DEC3.test(u.qty.trim()) || compareQty(u.qty, '0') !== 1)
        e[`unit${i}`] = m.inv_item_err_unit_row();
    });
    return e;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    unitError = null;
    rowErrors = {};
    if (Object.keys(errs).length || busy) return;
    busy = true;
    error = null;
    const body = {
      name: name.trim(),
      category: category as InventoryCategory,
      kind,
      displayUnit,
      units: units.map((u) => ({ name: u.name.trim(), qty: qtyForWire(u.qty), unit: u.unit })),
      parLevel: par.trim() ? qtyForWire(par) : 0,
      ...(canCost && cost.trim() ? { unitCost: qtyForWire(cost) } : {}),
      yieldPct: qtyForWire(yieldPct),
      tolerancePct: ownTolerance && tolPct.trim() ? qtyForWire(tolPct) : null,
      toleranceAbs: ownTolerance && tolAbs.trim() ? qtyForWire(tolAbs) : null,
      trackStock,
      gatesAvailability: gates,
      restockOnReturn: restock,
      ...(barcode.trim() ? { barcode: barcode.trim() } : {}),
    } satisfies Partial<CreateInventoryItemInput>;
    try {
      const saved = item
        ? await updateInventoryItem(client, businessId, item.id, body)
        : await createInventoryItem(client, businessId, {
            ...body,
            ...(compareQty(openingQty, '0') === 1
              ? { openingStock: { qty: qtyForWire(openingQty), unit: openingUnit } }
              : {}),
          });
      await invalidateInventory(queryClient, businessId);
      toast.success(
        item ? m.inv_toast_saved({ name: saved.name }) : m.inv_toast_added({ name: saved.name }),
      );
      onSaved(saved);
    } catch (e) {
      const presented = toPresentedError(e).message;
      if (e instanceof ApiError && e.code === 'UNIT_FAMILY_LOCKED') unitError = presented;
      else if (e instanceof ApiError && e.code === 'UNIT_INCOMPATIBLE') {
        const path = (e.details as { path?: string } | undefined)?.path ?? '';
        const hit = /^units\.(\d+)$/.exec(path);
        if (hit) rowErrors = { [Number(hit[1])]: presented };
        else error = presented;
      } else error = presented;
    } finally {
      busy = false;
    }
  }

  const kindOptions = $derived(INVENTORY_KINDS.map((k) => ({ value: k, label: kindWord(k) })));
</script>

<form
  class="flex flex-col"
  onsubmit={submit}
  novalidate
  aria-label={item ? m.inv_edit_name({ name: item.name }) : m.inv_new_stock_item()}
>
  <div class="flex flex-col gap-5 px-6 py-5">
    <Field.Root invalid={!!errs.name} required>
      <Field.Label>{m.common_name()}</Field.Label>
      <Input bind:value={name} maxlength={100} autocomplete="off" />
      <Field.Error message={errs.name} />
    </Field.Root>

    <Field.Root>
      <Field.Label>{m.inv_kind()}</Field.Label>
      <SegmentedControl
        bind:value={() => kind, (v) => (kind = v as InventoryKind)}
        options={kindOptions}
        block
        aria-label={m.inv_kind()}
      />
      <Field.Description>{kindHelp(kind)}</Field.Description>
    </Field.Root>

    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>{m.inv_category()}</Field.Label>
        <Select
          bind:value={category}
          options={categoryOptions(businessVertical(), init?.category ? [init.category] : [])}
        />
      </Field.Root>
      <Field.Root invalid={!!unitError}>
        <Field.Label>{m.inv_unit()}</Field.Label>
        <Select bind:value={displayUnit} options={UNIT_OPTIONS} />
        <Field.Description>
          {family === 'g'
            ? m.inv_item_weighed()
            : family === 'ml'
              ? m.inv_item_poured()
              : m.inv_item_counted()}
        </Field.Description>
        <Field.Error message={unitError ?? undefined} />
      </Field.Root>
    </div>
  </div>

  <section class="flex flex-col gap-3 border-t px-6 py-5" aria-labelledby="units-h">
    <div class="flex items-baseline justify-between gap-3">
      <h3 id="units-h" class="text-sm font-semibold text-foreground">{m.inv_item_packs_title()}</h3>
      <Button
        variant="ghost"
        size="sm"
        onclick={() =>
          (units = [
            ...units,
            { key: crypto.randomUUID(), name: '', qty: '', unit: familyUnits[0]!.value },
          ])}>{m.inv_item_add_unit()}</Button
      >
    </div>
    {#if units.length === 0}
      <p class="text-sm text-muted-foreground">
        {m.inv_item_packs_empty()}
      </p>
    {/if}
    {#each units as u, i (u.key)}
      <div class="flex items-end gap-2">
        <Field.Root class="w-28 shrink-0" invalid={!!errs[`unit${i}`] || !!rowErrors[i]}>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input bind:value={u.name} maxlength={30} placeholder={m.inv_item_pack_placeholder()} />
        </Field.Root>
        <div class="min-w-0 flex-1">
          <QtyUnitField
            label={m.inv_item_holds()}
            unitLabel={m.inv_item_of()}
            bind:qty={u.qty}
            bind:unit={u.unit}
            units={familyUnits}
            error={errs[`unit${i}`] ?? rowErrors[i] ?? null}
          />
        </div>
        <IconButton
          icon="trash"
          label={m.inv_remove_name({ name: u.name || m.inv_item_unit_word() })}
          variant="ghost"
          onclick={() => (units = units.filter((x) => x.key !== u.key))}
        />
      </div>
    {/each}
  </section>

  <section class="flex flex-col gap-5 border-t px-6 py-5" aria-label={m.inv_tab_stock()}>
    {#if !item}
      <QtyUnitField
        label={m.inv_item_opening_stock()}
        unitLabel={m.inv_item_counted_in()}
        bind:qty={openingQty}
        bind:unit={openingUnit}
        units={openingUnits}
        description={m.inv_item_opening_help()}
        error={errs.opening ?? null}
      />
    {/if}
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root invalid={!!errs.par}>
        <Field.Label>{m.inv_item_low_below()}</Field.Label>
        <Input bind:value={par} inputmode="decimal" class="tabular-nums" />
        <Field.Description>{m.inv_item_par_help({ unit: unitShort })}</Field.Description>
        <Field.Error message={errs.par} />
      </Field.Root>
      {#if canCost}
        <Field.Root invalid={!!errs.cost}>
          <Field.Label>{m.inv_cost_per({ unit: unitShort })}</Field.Label>
          <MoneyInput bind:value={cost} {currency} />
          <Field.Description
            >{item ? m.inv_item_cost_help_edit() : m.inv_item_cost_help_new()}</Field.Description
          >
          <Field.Error message={errs.cost} />
        </Field.Root>
      {/if}
      <Field.Root invalid={!!errs.yieldPct}>
        <Field.Label>{m.inv_item_yield()}</Field.Label>
        <Input bind:value={yieldPct} inputmode="decimal" class="tabular-nums" />
        <Field.Description>{m.inv_item_yield_help()}</Field.Description>
        <Field.Error message={errs.yieldPct} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.inv_item_barcode()}</Field.Label>
        <ScanInput
          bind:value={barcode}
          scanLabel={m.catalog_scan_barcode_of({ field: m.inv_item_barcode() })}
        />
      </Field.Root>
    </div>
  </section>

  <section
    class="flex flex-col gap-4 border-t px-6 py-5"
    aria-label={m.inv_item_tolerance_section()}
  >
    <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label>{m.inv_item_own_tolerance()}</Field.Label>
        <Field.Description>{m.inv_item_own_tolerance_help()}</Field.Description>
      </div>
      <Switch bind:checked={ownTolerance} />
    </Field.Root>
    {#if ownTolerance}
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!errs.tolPct}>
          <Field.Label>{m.inv_item_pct_of_usage()}</Field.Label>
          <Input bind:value={tolPct} inputmode="decimal" class="tabular-nums" />
          <Field.Error message={errs.tolPct} />
        </Field.Root>
        <Field.Root invalid={!!errs.tolAbs}>
          <Field.Label>{m.inv_item_or_at_least({ unit: unitShort })}</Field.Label>
          <Input bind:value={tolAbs} inputmode="decimal" class="tabular-nums" />
          <Field.Error message={errs.tolAbs} />
        </Field.Root>
      </div>
    {/if}
  </section>

  <section class="flex flex-col divide-y border-t px-6" aria-label={m.inv_item_behaviour()}>
    {#each [{ id: 'track', label: m.inv_item_track_stock(), help: m.inv_item_track_stock_help(), get: () => trackStock, set: (v: boolean) => (trackStock = v) }, { id: 'gates', label: m.inv_item_gates(), help: m.inv_item_gates_help(), get: () => gates, set: (v: boolean) => ((gates = v), (gatesTouched = true)) }, { id: 'restock', label: m.inv_item_restock(), help: m.inv_item_restock_help(), get: () => restock, set: (v: boolean) => ((restock = v), (restockTouched = true)) }] as row (row.id)}
      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-6 py-4"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>{row.label}</Field.Label>
          <Field.Description>{row.help}</Field.Description>
        </div>
        <Switch bind:checked={row.get, row.set} />
      </Field.Root>
    {/each}
  </section>

  <div class="sticky bottom-0 flex flex-col gap-3 border-t bg-background px-6 py-4">
    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    <div class="flex justify-end gap-2">
      <Button variant="outline" size="touch" onclick={onCancel}>{m.common_cancel()}</Button>
      <Button type="submit" size="touch" disabled={busy}
        >{busy ? m.common_saving() : item ? m.common_save() : m.inv_add_item()}</Button
      >
    </div>
  </div>
</form>
