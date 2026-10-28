<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    fetchInventoryItem,
    fetchInventoryList,
    formatQuantity,
    inventoryKeys,
    toPresentedError,
    type InventoryItem,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Combobox, Dialog, Field } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import MovementDialog from './MovementDialog.svelte';

  /**
   * Log waste from the wastage log (inventory-brief §5.6, STAFF+): pick the
   * item, then the same Log waste dialog as on the stock list (quantity in any
   * of its units, a reason, the below-zero refusal).
   */
  interface Props {
    open: boolean;
    businessId: string;
    currency: string;
    client: PolicyClient;
    seeCost: boolean;
  }
  let { open = $bindable(false), businessId, currency, client, seeCost }: Props = $props();

  let search = $state('');
  let picked = $state('');
  let item = $state<InventoryItem | null>(null);
  let wasteOpen = $state(false);
  let error = $state<string | null>(null);
  let loading = $state(false);

  $effect(() => {
    if (open) {
      search = '';
      picked = '';
      error = null;
    }
  });

  const filters = $derived({ q: search.trim() || undefined, limit: 30 });
  const items = createQuery(() => ({
    queryKey: inventoryKeys.list(businessId, filters),
    queryFn: () => fetchInventoryList(client, businessId, filters),
    enabled: open,
  }));
  const options = $derived(
    (items.data?.items ?? [])
      .filter((i) => i.trackStock)
      .map((i) => ({
        value: i.id,
        label: i.name,
        hint: m.inv_on_hand_qty({ qty: formatQuantity(i.stockBase, i.baseUnit, i.displayUnit) }),
      })),
  );

  async function next(event: SubmitEvent) {
    event.preventDefault();
    if (!picked) {
      error = m.inv_waste_err_pick_item();
      return;
    }
    loading = true;
    error = null;
    try {
      item = await fetchInventoryItem(client, businessId, picked);
      open = false;
      wasteOpen = true;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      loading = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={next} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.inv_ui_write_off_action({ vertical: businessVertical() })}</Dialog.Title>
        <Dialog.Description>{m.inv_waste_pick_lead()}</Dialog.Description>
      </Dialog.Header>
      <Field.Root invalid={!!error && !picked} required>
        <Field.Label>{m.inv_item()}</Field.Label>
        <Combobox
          bind:value={picked}
          {options}
          placeholder={m.inv_search_stock()}
          emptyText={items.isPending
            ? m.inv_loading()
            : items.isError
              ? m.inv_waste_items_error()
              : m.inv_no_stock_items_match()}
          onSearch={(q) => (search = q)}
        />
      </Field.Root>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" disabled={loading}
          >{loading ? m.inv_opening() : m.inv_next()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

{#if item}
  <MovementDialog
    bind:open={wasteOpen}
    kind="waste"
    {item}
    {businessId}
    {currency}
    {client}
    canCost={false}
    {seeCost}
  />
{/if}
