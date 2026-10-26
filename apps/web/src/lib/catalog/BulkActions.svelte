<script lang="ts">
  import {
    bulkPriceUpdates,
    formatMoney,
    invalidateCatalog,
    setItemsAvailability,
    toPresentedError,
    type BulkPriceChange,
    type CatalogItem,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { moneyString } from '@ocopus/validation';
  import { Button, Dialog, Field, Input, MoneyInput, RadioGroup, Table, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { applyItems } from './cache';
  import { businessCatalogHost, type CatalogHost } from './host';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The bulk actions inside the data table's selection bar (refs:
   * Fourthwall's action bar, Marathon's bulk panel): the bulk writes the
   * caller may make: mark available / sold out in
   * one request (CAT-FR-26), and change prices with a preview of old → new
   * that sends only the rows that change (CAT-FR-25).
   */
  interface Props {
    catalog: CatalogPage;
    /** The selected rows (from any page the table has shown). */
    selected: readonly CatalogItem[];
    /** RX-40: absent = this business (a brand host: bulk price only). */
    host?: CatalogHost;
  }

  let { catalog, selected, host }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const h = $derived(host ?? businessCatalogHost(client, queryClient, catalog));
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
        isAvailable
          ? m.catalog_bulk_available_toast({ count: updated.length })
          : m.catalog_bulk_sold_out_toast({ count: updated.length }),
      );
    } catch (failure) {
      toast.error(m.catalog_bulk_availability_failed(), {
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
  const preview = $derived(change ? bulkPriceUpdates(selected, change, catalog.currency) : []);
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
      await h.updatePrices(preview.map((p) => ({ itemId: p.itemId, newPrice: p.newPrice })));
      const byId = new Map(preview.map((p) => [p.itemId, p.newPrice]));
      const updated = selected.map((i) => (byId.has(i.id) ? { ...i, price: byId.get(i.id)! } : i));
      await h.settle(updated);
      toast.success(m.catalog_bulk_prices_updated({ count: preview.length }));
      priceOpen = false;
    } catch (failure) {
      priceError = toPresentedError(failure).message;
    } finally {
      saving = false;
    }
  }
</script>

{#if access.bulkAvailability && h.kind === 'business'}
  <Button
    variant="outline"
    size="sm"
    loading={busy === 'available'}
    disabled={busy !== null}
    onclick={() => setAvailability(true)}>{m.catalog_bulk_mark_available()}</Button
  >
  <Button
    variant="outline"
    size="sm"
    loading={busy === 'sold-out'}
    disabled={busy !== null}
    onclick={() => setAvailability(false)}>{m.catalog_bulk_mark_sold_out()}</Button
  >
{/if}
{#if access.bulkPrice}
  <Button variant="outline" size="sm" disabled={busy !== null} onclick={openPrice}
    >{m.catalog_bulk_change_prices()}</Button
  >
{/if}

<Dialog.Root bind:open={priceOpen}>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>{m.catalog_bulk_change_title({ count })}</Dialog.Title>
      <Dialog.Description>
        {m.catalog_bulk_change_desc()}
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
        aria-label={m.catalog_bulk_how()}
        value={mode}
        onValueChange={(v) => (mode = v === 'set' ? 'set' : 'percent')}
        options={[
          {
            value: 'percent',
            label: m.catalog_bulk_by_percent(),
            description: m.catalog_bulk_by_percent_desc(),
          },
          {
            value: 'set',
            label: m.catalog_bulk_to_one(),
            description: m.catalog_bulk_to_one_desc(),
          },
        ]}
      />
      {#if mode === 'percent'}
        <Field.Root invalid={percent.trim() !== '' && !percentValid}>
          <Field.Label>{m.catalog_bulk_change_by()}</Field.Label>
          <Input
            inputmode="decimal"
            bind:value={percent}
            placeholder={m.catalog_bulk_percent_placeholder()}
            class="w-40"
          />
          <Field.Description>{m.catalog_bulk_minus_hint()}</Field.Description>
        </Field.Root>
      {:else}
        <Field.Root>
          <Field.Label>{m.catalog_bulk_new_price()}</Field.Label>
          <MoneyInput bind:value={fixed} currency={catalog.currency} class="w-48" />
        </Field.Root>
      {/if}

      {#if preview.length > 0}
        <div class="max-h-64 overflow-y-auto">
          <Table.Root caption={m.catalog_bulk_price_changes()}>
            <Table.Header>
              <tr class="border-b">
                <Table.Head>{m.catalog_col_item()}</Table.Head>
                <Table.Head numeric>{m.catalog_col_now()}</Table.Head>
                <Table.Head numeric>{m.catalog_col_new()}</Table.Head>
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
        <p class="text-sm text-muted-foreground">{m.catalog_bulk_no_changes()}</p>
      {/if}

      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}<Button {...props} variant="ghost">{m.common_cancel()}</Button
            >{/snippet}
        </Dialog.Close>
        <Button type="submit" loading={saving} disabled={preview.length === 0}>
          {saving ? m.common_saving() : m.catalog_bulk_update_prices({ count: preview.length })}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
