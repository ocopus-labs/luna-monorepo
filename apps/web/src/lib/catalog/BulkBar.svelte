<script lang="ts">
  import {
    bulkPriceUpdates,
    formatMoney,
    invalidateCatalog,
    setItemsAvailability,
    toPresentedError,
    updateItemPrices,
    type BulkPriceChange,
    type CatalogItem,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { moneyString } from '@ocopus/validation';
  import {
    Button,
    Dialog,
    Field,
    Input,
    MoneyInput,
    RadioGroup,
    Table,
    toast,
  } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { applyItems } from './cache';

  /**
   * The selection bar (refs: Fourthwall's action bar, Marathon's bulk panel):
   * it appears only while rows are selected, sits above the bottom nav, and
   * offers the bulk writes the caller may make: mark available / sold out in
   * one request (CAT-FR-26), and change prices with a preview of old → new
   * that sends only the rows that change (CAT-FR-25).
   */
  interface Props {
    catalog: CatalogPage;
    selected: readonly CatalogItem[];
    onClear: () => void;
    /** The server's version of the selected rows after a write. */
    onDone: (updated: CatalogItem[]) => void;
  }

  let { catalog, selected, onClear, onDone }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const access = $derived(catalog.access);
  const count = $derived(selected.length);

  let busy = $state<'available' | 'sold-out' | null>(null);

  async function setAvailability(isAvailable: boolean) {
    busy = isAvailable ? 'available' : 'sold-out';
    try {
      const updated = await setItemsAvailability(
        client,
        catalog.businessId,
        selected.map((i) => i.id),
        isAvailable,
      );
      applyItems(queryClient, catalog.businessId, updated);
      await invalidateCatalog(queryClient, catalog.businessId);
      toast.success(
        `${updated.length} ${updated.length === 1 ? 'item' : 'items'} ${isAvailable ? 'available' : 'sold out'}`,
      );
      onDone(updated);
    } catch (failure) {
      toast.error("Couldn't update availability", {
        description: toPresentedError(failure).message,
      });
    } finally {
      busy = null;
    }
  }

  // ── Bulk price ────────────────────────────────────────────────────────
  let priceOpen = $state(false);
  let mode = $state<'percent' | 'set'>('percent');
  let percent = $state('');
  let fixed = $state('');
  let priceError = $state<string | null>(null);
  let saving = $state(false);

  const percentValid = $derived(/^-?\d{1,3}(?:\.\d{1,2})?$/.test(percent.trim()));
  const fixedValid = $derived(moneyString().safeParse(fixed).success);
  const change = $derived<BulkPriceChange | null>(
    mode === 'percent'
      ? percentValid
        ? { kind: 'percent', percent: percent.trim() }
        : null
      : fixedValid
        ? { kind: 'set', price: fixed.trim() }
        : null,
  );
  const preview = $derived(
    change ? bulkPriceUpdates(selected, change, catalog.currency) : [],
  );
  const names = $derived(new Map(selected.map((i) => [i.id, i.name])));

  function openPrice() {
    mode = 'percent';
    percent = '';
    fixed = '';
    priceError = null;
    priceOpen = true;
  }

  async function savePrices() {
    if (preview.length === 0) return;
    saving = true;
    priceError = null;
    try {
      await updateItemPrices(
        client,
        catalog.businessId,
        preview.map((p) => ({ itemId: p.itemId, newPrice: p.newPrice })),
      );
      const byId = new Map(preview.map((p) => [p.itemId, p.newPrice]));
      const updated = selected.map((i) => (byId.has(i.id) ? { ...i, price: byId.get(i.id)! } : i));
      applyItems(queryClient, catalog.businessId, updated);
      await invalidateCatalog(queryClient, catalog.businessId);
      toast.success(`${preview.length} ${preview.length === 1 ? 'price' : 'prices'} updated`);
      priceOpen = false;
      onDone(updated);
    } catch (failure) {
      priceError = toPresentedError(failure).message;
    } finally {
      saving = false;
    }
  }
</script>

<div
  class="sticky bottom-24 z-20 mt-6 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 pl-4 shadow-lg md:bottom-4"
  role="region"
  aria-label="Selected items"
>
  <p class="mr-auto text-sm font-medium tabular-nums" aria-live="polite">
    {count}
    {count === 1 ? 'item' : 'items'} selected
  </p>
  {#if access.bulkAvailability}
    <Button
      variant="outline"
      size="sm"
      loading={busy === 'available'}
      disabled={busy !== null}
      onclick={() => setAvailability(true)}>Mark available</Button
    >
    <Button
      variant="outline"
      size="sm"
      loading={busy === 'sold-out'}
      disabled={busy !== null}
      onclick={() => setAvailability(false)}>Mark sold out</Button
    >
  {/if}
  {#if access.bulkPrice}
    <Button variant="outline" size="sm" disabled={busy !== null} onclick={openPrice}
      >Change prices…</Button
    >
  {/if}
  <Button variant="ghost" size="sm" onclick={onClear}>Clear</Button>
</div>

<Dialog.Root bind:open={priceOpen}>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Change {count} {count === 1 ? 'price' : 'prices'}</Dialog.Title>
      <Dialog.Description>
        Prices round to the paisa and never go below zero. Only items whose price changes are
        saved.
      </Dialog.Description>
    </Dialog.Header>

    <form
      class="flex flex-col gap-5"
      onsubmit={(event) => {
        event.preventDefault();
        void savePrices();
      }}
    >
      {#if priceError}<FormAlert message={priceError} />{/if}
      <RadioGroup
        aria-label="How to change the prices"
        value={mode}
        onValueChange={(v) => (mode = v === 'set' ? 'set' : 'percent')}
        options={[
          { value: 'percent', label: 'By a percentage', description: 'Raise or lower each price' },
          { value: 'set', label: 'To one price', description: 'Every selected item costs the same' },
        ]}
      />
      {#if mode === 'percent'}
        <Field.Root invalid={percent.trim() !== '' && !percentValid}>
          <Field.Label>Change by (%)</Field.Label>
          <Input inputmode="decimal" bind:value={percent} placeholder="10 or -5" class="w-40" />
          <Field.Description>Use a minus sign to lower prices.</Field.Description>
        </Field.Root>
      {:else}
        <Field.Root>
          <Field.Label>New price</Field.Label>
          <MoneyInput bind:value={fixed} currency={catalog.currency} class="w-48" />
        </Field.Root>
      {/if}

      {#if preview.length > 0}
        <div class="max-h-64 overflow-y-auto">
          <Table.Root caption="Price changes">
            <Table.Header>
              <tr class="border-b">
                <Table.Head>Item</Table.Head>
                <Table.Head numeric>Now</Table.Head>
                <Table.Head numeric>New</Table.Head>
              </tr>
            </Table.Header>
            <Table.Body>
              {#each preview as row (row.itemId)}
                <Table.Row>
                  <Table.Cell class="h-11 py-1.5">{names.get(row.itemId)}</Table.Cell>
                  <Table.Cell numeric class="h-11 py-1.5 text-muted-foreground line-through">
                    {formatMoney(row.oldPrice, catalog.currency)}
                  </Table.Cell>
                  <Table.Cell numeric class="h-11 py-1.5 font-medium">
                    {formatMoney(row.newPrice, catalog.currency)}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {:else if change}
        <p class="text-sm text-muted-foreground">No price changes with this amount.</p>
      {/if}

      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}<Button {...props} variant="ghost">Cancel</Button>{/snippet}
        </Dialog.Close>
        <Button type="submit" loading={saving} disabled={preview.length === 0}>
          {saving
            ? 'Saving…'
            : `Update ${preview.length} ${preview.length === 1 ? 'price' : 'prices'}`}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
