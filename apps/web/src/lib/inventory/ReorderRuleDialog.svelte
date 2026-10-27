<script lang="ts">
  import {
    fetchInventoryList,
    fetchReplenishmentSources,
    inventoryKeys,
    invalidateReplenishment,
    replenishmentKeys,
    saveReplenishmentRules,
    toPresentedError,
    type PolicyClient,
    type ReplenishmentRule,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    REPLENISH_COVER_DEFAULT,
    REPLENISH_COVER_MAX,
    REPLENISH_COVER_MIN,
    REPLENISH_LEAD_TIME_DEFAULT,
    REPLENISH_LEAD_TIME_MAX,
    REPLENISH_VELOCITY_DEFAULT,
    REPLENISH_VELOCITY_WINDOWS,
    type ReplenishMode,
    type ReplenishSource,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Input,
    RadioGroup,
    SegmentedControl,
    Select,
    Skeleton,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { tick } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import SupplierPicker from './SupplierPicker.svelte';

  /**
   * Set a reorder rule (RX-47, MANAGER+) on one or more stock items: fixed
   * (reorder point, order quantity, optional max) or from sales velocity
   * (safety stock, lead time, days of cover, demand window), and the source:
   * a supplier (draft POs) or a warehouse of this outlet (transfer
   * requests). With no items given it lets you tick items first.
   */
  interface Props {
    open: boolean;
    businessId: string;
    client: PolicyClient;
    /** The items to set; empty = pick them here. */
    items: ReadonlyArray<{ id: string; name: string }>;
    /** Prefill from this rule (editing one item, or the first of several). */
    rule?: ReplenishmentRule | null;
    canCreateSupplier: boolean;
  }
  let {
    open = $bindable(false),
    businessId,
    client,
    items,
    rule = null,
    canCreateSupplier,
  }: Props = $props();
  const queryClient = useQueryClient();

  let mode = $state<ReplenishMode>('fixed');
  let point = $state('');
  let qty = $state('');
  let max = $state('');
  let velocityWindow = $state(String(REPLENISH_VELOCITY_DEFAULT));
  let lead = $state(String(REPLENISH_LEAD_TIME_DEFAULT));
  let cover = $state(String(REPLENISH_COVER_DEFAULT));
  let source = $state<ReplenishSource>('supplier');
  let supplierId = $state('');
  let warehouseId = $state('');
  let enabled = $state(true);
  let picked = $state<string[]>([]);
  let search = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);

  $effect(() => {
    if (!open) return;
    const r = rule;
    mode = r?.mode === 'velocity' ? 'velocity' : 'fixed';
    point = r ? String(Number(r.reorderPoint)) : '';
    qty = r ? String(Number(r.reorderQuantity)) : '';
    max = r?.maxLevel ? String(Number(r.maxLevel)) : '';
    velocityWindow = String(r?.velocityDays ?? REPLENISH_VELOCITY_DEFAULT);
    lead = String(r?.leadTimeDays ?? REPLENISH_LEAD_TIME_DEFAULT);
    cover = String(r?.coverDays ?? REPLENISH_COVER_DEFAULT);
    source = r?.source === 'warehouse' ? 'warehouse' : 'supplier';
    supplierId = r?.supplier?.id ?? '';
    warehouseId = r?.warehouse?.id ?? '';
    enabled = r?.enabled ?? true;
    picked = [];
    search = '';
    error = null;
    touched = false;
  });

  const sources = createQuery(() => ({
    queryKey: replenishmentKeys.sources(businessId),
    queryFn: () => fetchReplenishmentSources(client, businessId),
    enabled: open,
  }));
  const warehouses = $derived(sources.data?.warehouses ?? []);

  const picking = $derived(items.length === 0);
  const list = createQuery(() => ({
    queryKey: inventoryKeys.list(businessId, { q: search.trim() || undefined, limit: 50 }),
    queryFn: () =>
      fetchInventoryList(client, businessId, { q: search.trim() || undefined, limit: 50 }),
    enabled: open && picking,
  }));
  const pickable = $derived((list.data?.items ?? []).filter((i) => i.trackStock && i.isActive));
  const targetIds = $derived(picking ? picked : items.map((i) => i.id));

  const num = (s: string) => {
    const t = s.trim();
    return /^\d+(\.\d{1,3})?$/.test(t) ? Number(t) : null;
  };
  const int = (s: string, lo: number, hi: number) => {
    const n = Number(s.trim());
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  };

  const errors = $derived.by(() => {
    if (!touched) return {} as Record<string, string>;
    const e: Record<string, string> = {};
    const p = num(point);
    const q = num(qty || '0');
    const mx = max.trim() ? num(max) : null;
    if (p === null) e.point = m.inv_ro_err_number();
    if (q === null) e.qty = m.inv_ro_err_number();
    if (mode === 'fixed') {
      if (max.trim() && mx === null) e.max = m.inv_ro_err_number();
      else if (mx !== null && p !== null && mx < p) e.max = m.inv_ro_err_max();
      if (!max.trim() && q !== null && q <= 0) e.qty = m.inv_ro_err_qty();
    } else {
      if (int(lead, 0, REPLENISH_LEAD_TIME_MAX) === null)
        e.lead = m.inv_ro_err_days({ max: REPLENISH_LEAD_TIME_MAX });
      if (int(cover, REPLENISH_COVER_MIN, REPLENISH_COVER_MAX) === null)
        e.cover = m.inv_ro_err_days({ max: REPLENISH_COVER_MAX });
    }
    if (source === 'warehouse' && !warehouseId) e.warehouse = m.inv_ro_err_warehouse();
    if (!targetIds.length) e.items = m.inv_ro_err_items();
    return e;
  });

  const modeOptions = $derived([
    { value: 'fixed', label: m.inv_ro_mode_fixed() },
    { value: 'velocity', label: m.inv_ro_mode_velocity() },
  ]);
  const sourceOptions = $derived([
    {
      value: 'supplier',
      label: m.inv_ro_source_supplier(),
      description: m.inv_ro_source_supplier_help(),
    },
    {
      value: 'warehouse',
      label: m.inv_ro_source_warehouse(),
      description: warehouses.length
        ? m.inv_ro_source_warehouse_help()
        : m.inv_ro_source_warehouse_none(),
      disabled: !warehouses.length,
    },
  ]);
  const windowOptions = $derived(
    REPLENISH_VELOCITY_WINDOWS.map((d) => ({
      value: String(d),
      label: m.inv_ro_last_days({ days: d }),
    })),
  );
  const warehouseOptions = $derived(warehouses.map((w) => ({ value: w.id, label: w.name })));

  function toggle(id: string, on: boolean) {
    picked = on ? [...new Set([...picked, id])] : picked.filter((v) => v !== id);
  }

  // QA INV-7: tick a whole style at once (search "Anarkali", tick all).
  const allShownPicked = $derived(
    pickable.length > 0 && pickable.every((i) => picked.includes(i.id)),
  );
  function toggleShown(on: boolean) {
    const ids = pickable.map((i) => i.id);
    picked = on ? [...new Set([...picked, ...ids])] : picked.filter((v) => !ids.includes(v));
  }

  let formEl: HTMLFormElement | undefined;
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy) return;
    if (Object.keys(errors).length) {
      // QA INV-7: never a silent Save. The summary sits by the button and the
      // first marked field scrolls into view (the drawer may hide it).
      await tick();
      const first = formEl?.querySelector<HTMLElement>('[aria-invalid="true"]');
      first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      first?.focus({ preventScroll: true });
      return;
    }
    busy = true;
    error = null;
    try {
      await saveReplenishmentRules(client, businessId, {
        inventoryItemIds: targetIds,
        mode,
        reorderPoint: num(point) ?? 0,
        reorderQuantity: num(qty || '0') ?? 0,
        ...(mode === 'fixed' && max.trim() ? { maxLevel: num(max) } : { maxLevel: null }),
        source,
        ...(source === 'supplier'
          ? { supplierId: supplierId || null }
          : { sourceBusinessId: warehouseId }),
        ...(mode === 'velocity'
          ? {
              velocityDays: Number(velocityWindow),
              leadTimeDays: Number(lead),
              coverDays: Number(cover),
            }
          : {}),
        enabled,
      });
      await invalidateReplenishment(queryClient, businessId);
      toast.success(m.inv_ro_saved({ count: targetIds.length }));
      open = false;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate bind:this={formEl}>
      <Dialog.Header>
        <Dialog.Title>{rule ? m.inv_ro_edit_title() : m.inv_ro_new_title()}</Dialog.Title>
        <Dialog.Description>
          {items.length === 1
            ? items[0]!.name
            : items.length > 1
              ? m.inv_ro_items_count({ count: items.length })
              : m.inv_ro_new_lead()}
        </Dialog.Description>
      </Dialog.Header>

      {#if picking}
        <div class="flex flex-col gap-2">
          <Field.Root invalid={!!errors.items}>
            <Field.Label>{m.inv_items()}</Field.Label>
            <Input type="search" bind:value={search} placeholder={m.inv_search_stock()} />
            <Field.Description>{m.inv_picked_count({ count: picked.length })}</Field.Description>
            {#if errors.items}<Field.Error>{errors.items}</Field.Error>{/if}
          </Field.Root>
          {#if search.trim() && pickable.length > 1}
            <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
              <Checkbox
                checked={allShownPicked}
                indeterminate={!allShownPicked && pickable.some((i) => picked.includes(i.id))}
                onCheckedChange={(v) => toggleShown(v === true)}
              />
              <Field.Label class="flex-1 font-normal"
                >{m.inv_ro_tick_shown({ count: pickable.length })}</Field.Label
              >
            </Field.Root>
          {/if}
          <ul class="max-h-48 divide-y overflow-y-auto border-y" aria-label={m.inv_stock_items()}>
            {#if list.isPending}
              {#each [0, 1, 2] as i (i)}
                <li class="flex items-center gap-3 py-3">
                  <Skeleton class="size-5" /><Skeleton class="h-4 w-40" />
                </li>
              {/each}
            {:else if list.isError}
              <li class="py-3">
                <Alert tone="destructive" title={m.inv_stock_items_error()}>
                  {#snippet actions()}<Button
                      variant="outline"
                      size="sm"
                      onclick={() => list.refetch()}>{m.common_retry()}</Button
                    >{/snippet}
                </Alert>
              </li>
            {:else}
              {#each pickable as it (it.id)}
                <li>
                  <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3 py-1">
                    <Checkbox
                      checked={picked.includes(it.id)}
                      onCheckedChange={(v) => toggle(it.id, v === true)}
                    />
                    <Field.Label class="flex-1 font-normal">
                      {it.name}{#if it.sku}<span class="text-muted-foreground">
                          · {it.sku}</span
                        >{/if}
                    </Field.Label>
                  </Field.Root>
                </li>
              {:else}
                <li class="py-3 text-sm text-muted-foreground">
                  {m.inv_no_stock_items_match_period()}
                </li>
              {/each}
            {/if}
          </ul>
        </div>
      {/if}

      <Field.Root>
        <Field.Label>{m.inv_ro_how()}</Field.Label>
        <SegmentedControl
          value={mode}
          options={modeOptions}
          onValueChange={(v) => (mode = v === 'velocity' ? 'velocity' : 'fixed')}
          block
        />
        <Field.Description
          >{mode === 'velocity'
            ? m.inv_ro_velocity_help()
            : m.inv_ro_fixed_help()}</Field.Description
        >
      </Field.Root>

      <div class="grid grid-cols-2 gap-4">
        <Field.Root invalid={!!errors.point}>
          <Field.Label>{mode === 'velocity' ? m.inv_ro_safety() : m.inv_ro_point()}</Field.Label>
          <Input bind:value={point} inputmode="decimal" class="tabular-nums" />
          {#if errors.point}<Field.Error>{errors.point}</Field.Error>{/if}
        </Field.Root>
        <Field.Root invalid={!!errors.qty}>
          <Field.Label
            >{mode === 'fixed' && !max.trim()
              ? m.inv_ro_order_qty()
              : m.inv_ro_min_order()}</Field.Label
          >
          <Input bind:value={qty} inputmode="decimal" class="tabular-nums" />
          {#if errors.qty}<Field.Error>{errors.qty}</Field.Error>{/if}
        </Field.Root>
        {#if mode === 'fixed'}
          <Field.Root invalid={!!errors.max} class="col-span-2 sm:col-span-1">
            <Field.Label>{m.inv_ro_max_optional()}</Field.Label>
            <Input bind:value={max} inputmode="decimal" class="tabular-nums" />
            <Field.Description>{m.inv_ro_max_help()}</Field.Description>
            {#if errors.max}<Field.Error>{errors.max}</Field.Error>{/if}
          </Field.Root>
        {:else}
          <Field.Root invalid={!!errors.lead}>
            <Field.Label>{m.inv_ro_lead_time()}</Field.Label>
            <Input bind:value={lead} inputmode="numeric" class="tabular-nums" />
            {#if errors.lead}<Field.Error>{errors.lead}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.cover}>
            <Field.Label>{m.inv_ro_cover()}</Field.Label>
            <Input bind:value={cover} inputmode="numeric" class="tabular-nums" />
            {#if errors.cover}<Field.Error>{errors.cover}</Field.Error>{/if}
          </Field.Root>
          <Field.Root class="col-span-2">
            <Field.Label>{m.inv_ro_window()}</Field.Label>
            <Select
              value={velocityWindow}
              options={windowOptions}
              onValueChange={(v) => (velocityWindow = v)}
            />
            <Field.Description>{m.inv_ro_window_help()}</Field.Description>
          </Field.Root>
        {/if}
      </div>

      <Field.Root>
        <Field.Label>{m.inv_ro_source()}</Field.Label>
        <RadioGroup
          value={source}
          options={sourceOptions}
          onValueChange={(v: string) => (source = v === 'warehouse' ? 'warehouse' : 'supplier')}
          variant="card"
        />
      </Field.Root>
      {#if source === 'supplier'}
        <Field.Root>
          <Field.Label>{m.inv_ro_supplier_optional()}</Field.Label>
          <SupplierPicker
            bind:value={supplierId}
            {businessId}
            {client}
            canCreate={canCreateSupplier}
            current={rule?.supplier ?? null}
          />
        </Field.Root>
      {:else}
        <Field.Root invalid={!!errors.warehouse}>
          <Field.Label>{m.inv_ro_warehouse()}</Field.Label>
          <Select
            value={warehouseId}
            options={warehouseOptions}
            placeholder={m.inv_ro_pick_warehouse()}
            onValueChange={(v) => (warehouseId = v)}
          />
          {#if errors.warehouse}<Field.Error>{errors.warehouse}</Field.Error>{/if}
        </Field.Root>
      {/if}

      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-4 border-t pt-4"
      >
        <div class="flex min-w-0 flex-col gap-0.5">
          <Field.Label class="font-medium">{m.inv_ro_enabled()}</Field.Label>
          <Field.Description>{m.inv_ro_enabled_help()}</Field.Description>
        </div>
        <Switch bind:checked={enabled} />
      </Field.Root>

      {#if touched && Object.keys(errors).length}
        <Alert tone="destructive" title={m.inv_ro_err_title()}>
          <ul class="list-disc pl-4">
            {#each Object.entries(errors) as [field, message] (field)}<li>{message}</li>{/each}
          </ul>
        </Alert>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" loading={busy}>{m.inv_ro_save()}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
