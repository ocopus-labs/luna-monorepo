<script lang="ts">
  import {
    catalogKeys,
    fetchVariantStock,
    isCatalogVersionConflict,
    priceTagRows,
    toPresentedError,
    type CatalogItem,
    type GenerateVariantsResult,
    type SetItemVariantsRequest,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Popover,
    Section,
    Table,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import PrintTagsDialog from '$lib/labels/PrintTagsDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import VariantGenerator from './VariantGenerator.svelte';
  import { businessCatalogHost, type CatalogHost } from './host';
  import StockElsewhere from '$lib/inventory/StockElsewhere.svelte';
  import {
    applyRow,
    cellAt,
    cellLabel,
    cellsOf,
    firstAboveMrp,
    layoutOf,
    type MatrixCell,
  } from './variant-matrix';
  import ScanInput from '$lib/scan/ScanInput.svelte';
  import { barcodeFormatOf } from '$lib/scan/barcode-check';
  import CodeOwnerNote from './CodeOwnerNote.svelte';
  import { findCodeOwner, otherOwner, type CodeOwner } from './scan-to-add';

  /**
   * UI-4b: on the shared `Section`, full width so four colours fit at 1280;
   * more columns scroll inside the grid only, with the row names pinned.
   *
   * CAT-9 + RX-13: an item's variants as a colour × size grid. The last axis
   * runs across (sizes), the others down (colours). Each cell is one SKU:
   * its price and MRP (blank = the item's), availability, codes (behind a
   * popover) and, with Inventory on, its on-hand (read-only). A row's first
   * column sets price/MRP for the whole row. The grid saves the whole set at
   * once (`PUT …/variants`); a version conflict (409) says so and keeps the
   * edits. New sizes and colours come from the generator.
   */
  interface Props {
    catalog: CatalogPage;
    item: CatalogItem;
    readOnly: boolean;
    /** RX-40: where the grid saves; absent = this business. A brand host has no stock or tags. */
    host?: CatalogHost;
  }

  let { catalog, item, readOnly, host }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const h = $derived(host ?? businessCatalogHost(client, queryClient, catalog));
  const brand = $derived(h.kind === 'brand');

  // svelte-ignore state_referenced_locally
  let current = $state<CatalogItem>(item);
  // svelte-ignore state_referenced_locally
  let cells = $state<MatrixCell[]>(cellsOf(item));
  // svelte-ignore state_referenced_locally
  let generating = $state(item.variants.length === 0);
  let saving = $state(false);
  let failure = $state<string | null>(null);
  let bulk = $state<Record<string, { price: string; mrp: string }>>({});
  let tagging = $state(false);

  const axes = $derived(current.variantAxes);
  const layout = $derived(layoutOf(axes, cells));
  const label = (c: MatrixCell) => cellLabel(axes, c);

  const stock = createQuery(() => ({
    queryKey: catalogKeys.variantStock(catalog.businessId, item.id),
    queryFn: () => fetchVariantStock(client, catalog.businessId, item.id),
    enabled: !brand && !!catalog.stock && cells.some((c) => c.id),
  }));
  const onHand = (c: MatrixCell): string | null => {
    const s = c.id ? stock.data?.get(c.id) : undefined;
    return s ? String(Number(s.onHand)) : null;
  };

  // Scan to add: a cell's barcode another item already carries (named, linked).
  let owners = $state<Record<string, CodeOwner>>({});
  async function checkCode(key: string, code: string) {
    delete owners[key];
    if (brand || !code) return;
    try {
      const owner = otherOwner(await findCodeOwner(client, catalog.businessId, code), item.id);
      if (owner) owners[key] = owner;
    } catch {
      // A courtesy: the server refuses a duplicate anyway.
    }
  }

  const bulkOf = (row: string) => bulk[row] ?? { price: '', mrp: '' };

  function setBulk(row: string, field: 'price' | 'mrp', value: string) {
    bulk[row] = { ...bulkOf(row), [field]: value };
  }

  function applyBulk(row: string) {
    cells = applyRow(cells, layout.rowAxes, row, bulkOf(row));
    bulk[row] = { price: '', mrp: '' };
  }

  function remove(key: string) {
    cells = cells.filter((c) => c.key !== key);
  }

  function reset(saved: CatalogItem) {
    current = saved;
    cells = cellsOf(saved);
    bulk = {};
  }

  const amount = (v: string): number | null => {
    const t = v.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  async function save() {
    failure = null;
    const above = firstAboveMrp(current, cells);
    if (above) {
      failure = m.catalog_grid_price_above_mrp({ variant: label(above) });
      return;
    }
    saving = true;
    const body: SetItemVariantsRequest = {
      expectedVersion: current.version,
      axes: cells.length ? axes.map((a) => ({ key: a.key, label: a.label })) : [],
      variants: cells.map((c) => ({
        ...(c.id ? { id: c.id } : {}),
        ...(c.version !== undefined ? { expectedVersion: c.version } : {}),
        values: c.values,
        price: amount(c.price),
        mrp: amount(c.mrp),
        sku: c.sku.trim() || null,
        barcode: c.barcode.trim() || null,
        barcodeFormat: barcodeFormatOf(c.barcode, c.barcodeFormat),
        isAvailable: c.isAvailable ? null : false,
        sortOrder: c.sortOrder,
      })),
    };
    try {
      const saved = await h.setVariants(item.id, body);
      reset(saved);
      generating = saved.variants.length === 0;
      await h.settle([saved]);
      toast.success(m.catalog_variants_saved());
    } catch (error) {
      failure = isCatalogVersionConflict(error)
        ? m.catalog_variants_conflict()
        : toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }

  async function generated(result: GenerateVariantsResult) {
    reset(result.item);
    generating = false;
    await h.settle([result.item]);
    toast.success(
      result.addedIds.length
        ? m.catalog_gen_done({ count: result.addedIds.length })
        : m.catalog_gen_nothing(),
    );
  }
</script>

<Section
  id="item-variants"
  title={m.catalog_variants_title()}
  description={m.catalog_variants_hint()}
>
  <div class="flex flex-col gap-5">
    {#if cells.length > 0 && layout.columnAxis}
      <p class="text-sm text-muted-foreground">{m.catalog_grid_bulk_hint()}</p>
      <div class="-mx-1 overflow-x-auto px-1" data-variant-grid>
        <Table.Root label={m.catalog_grid_caption({ item: current.name })} tableClass="min-w-max">
          <Table.Header>
            <Table.Row>
              <Table.Head class="sticky left-0 z-10 min-w-40 bg-background"
                >{layout.rowAxes.map((a) => a.label).join(' / ')}</Table.Head
              >
              {#each layout.columns as column (column)}
                <Table.Head class="min-w-36">{column}</Table.Head>
              {/each}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each layout.rows as row (row.key)}
              {@const rowName = row.label || current.name}
              <Table.Row data-matrix-row={rowName}>
                <Table.Head
                  scope="row"
                  class="sticky left-0 z-10 h-auto bg-background align-top whitespace-normal"
                >
                  <div class="flex flex-col gap-2">
                    <span class="text-sm font-medium text-foreground">{rowName}</span>
                    {#if !readOnly}
                      <Field.Root>
                        <Field.Label class="text-xs text-muted-foreground"
                          >{m.catalog_variants_price()}</Field.Label
                        >
                        <MoneyInput
                          bind:value={
                            () => bulkOf(row.key).price, (v) => setBulk(row.key, 'price', v ?? '')
                          }
                          currency={catalog.currency}
                          aria-label={m.catalog_grid_row_price({ row: rowName })}
                        />
                      </Field.Root>
                      <Field.Root>
                        <Field.Label class="text-xs text-muted-foreground"
                          >{m.catalog_variants_mrp()}</Field.Label
                        >
                        <MoneyInput
                          bind:value={
                            () => bulkOf(row.key).mrp, (v) => setBulk(row.key, 'mrp', v ?? '')
                          }
                          currency={catalog.currency}
                          aria-label={m.catalog_grid_row_mrp({ row: rowName })}
                        />
                      </Field.Root>
                      <Button
                        type="button"
                        variant="outline"
                        onclick={() => applyBulk(row.key)}
                        disabled={!bulkOf(row.key).price.trim() && !bulkOf(row.key).mrp.trim()}
                        >{m.catalog_grid_row_apply({ row: rowName })}</Button
                      >
                    {/if}
                  </div>
                </Table.Head>
                {#each layout.columns as column (column)}
                  {@const index = layout.at.get(cellAt(row.key, column.toLowerCase()))}
                  <Table.Cell class="align-top">
                    {#if index === undefined}
                      <span class="text-sm text-muted-foreground">{m.catalog_grid_missing()}</span>
                    {:else}
                      {@const cell = cells[index]!}
                      <div class="flex flex-col gap-2" data-variant-cell={label(cell)}>
                        <Field.Root>
                          <Field.Label class="text-xs text-muted-foreground"
                            >{m.catalog_variants_price()}</Field.Label
                          >
                          <MoneyInput
                            bind:value={cells[index]!.price}
                            currency={catalog.currency}
                            disabled={readOnly}
                            aria-label={m.catalog_grid_price_of({ variant: label(cell) })}
                            placeholder={current.price}
                          />
                        </Field.Root>
                        <Field.Root>
                          <Field.Label class="text-xs text-muted-foreground"
                            >{m.catalog_variants_mrp()}</Field.Label
                          >
                          <MoneyInput
                            bind:value={cells[index]!.mrp}
                            currency={catalog.currency}
                            disabled={readOnly}
                            aria-label={m.catalog_grid_mrp_of({ variant: label(cell) })}
                            placeholder={current.mrp ?? undefined}
                          />
                        </Field.Root>
                        <div class="flex items-center justify-between gap-2">
                          <!-- A 44 px toggle (the 24 px switch was too small to tap, UI-0). -->
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            class="-ml-2 min-h-10 px-2 {cells[index]!.isAvailable
                              ? 'text-foreground'
                              : 'text-muted-foreground'}"
                            disabled={readOnly}
                            aria-pressed={cells[index]!.isAvailable}
                            aria-label={m.catalog_grid_available_of({ variant: label(cell) })}
                            onclick={() => (cells[index]!.isAvailable = !cells[index]!.isAvailable)}
                            ><Icon
                              name={cells[index]!.isAvailable ? 'eye' : 'eye-off'}
                              size={16}
                            />{cells[index]!.isAvailable
                              ? m.catalog_ed_variant_on_sale()
                              : m.catalog_ed_variant_hidden()}</Button
                          >
                          {#if !readOnly}
                            <Popover.Root>
                              <Popover.Trigger>
                                {#snippet child({ props })}
                                  <IconButton
                                    {...props}
                                    icon="edit"
                                    variant="ghost"
                                    label={m.catalog_grid_codes_of({ variant: label(cell) })}
                                  />
                                {/snippet}
                              </Popover.Trigger>
                              <Popover.Content
                                align="end"
                                sideOffset={6}
                                aria-label={m.catalog_grid_codes_of({ variant: label(cell) })}
                                class="flex w-72 flex-col gap-3 p-4"
                              >
                                <Field.Root>
                                  <Field.Label>{m.catalog_variants_sku()}</Field.Label>
                                  <Input
                                    bind:value={cells[index]!.sku}
                                    maxlength={64}
                                    class="font-mono"
                                  />
                                </Field.Root>
                                <Field.Root invalid={!!owners[cell.key]}>
                                  <Field.Label>{m.catalog_variants_barcode()}</Field.Label>
                                  <ScanInput
                                    bind:value={cells[index]!.barcode}
                                    maxlength={64}
                                    scanLabel={m.catalog_scan_barcode_of({ field: label(cell) })}
                                    onCommit={(code) => void checkCode(cell.key, code)}
                                  />
                                  {#if owners[cell.key]}
                                    <CodeOwnerNote owner={owners[cell.key]!} base={catalog.base} />
                                  {/if}
                                </Field.Root>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  onclick={() => remove(cell.key)}
                                  >{m.catalog_variants_remove()}</Button
                                >
                              </Popover.Content>
                            </Popover.Root>
                          {/if}
                        </div>
                        <div class="flex flex-col text-xs text-muted-foreground">
                          {#if cell.sku}<span class="font-mono">{cell.sku}</span>{/if}
                          {#if cell.barcode}<span class="font-mono tabular-nums"
                              >{cell.barcode}</span
                            >{/if}
                          {#if onHand(cell) !== null}
                            <span class="tabular-nums" data-on-hand
                              >{m.catalog_grid_on_hand({ count: onHand(cell)! })}</span
                            >
                          {/if}
                          {#if !brand && catalog.stock?.stockElsewhere && cell.id}
                            <StockElsewhere
                              {client}
                              businessId={catalog.businessId}
                              target={{ catalogItemId: item.id, variantId: cell.id }}
                              name={`${current.name} · ${label(cell)}`}
                              compact
                            />
                          {/if}
                        </div>
                      </div>
                    {/if}
                  </Table.Cell>
                {/each}
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
    {/if}

    {#if failure}
      <p class="text-sm font-medium text-destructive" role="alert">{failure}</p>
    {/if}

    <!-- RX-14: tags print what is saved (one per variant by default). -->
    {#if current.variants.length > 0 && !brand}
      <div class="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          onclick={() => (tagging = true)}
          data-print-tags-open><Icon name="printer" size={16} />{m.catalog_tags_open()}</Button
        >
      </div>
      <PrintTagsDialog
        open={tagging}
        businessId={catalog.businessId}
        rows={priceTagRows(current)}
        subject={current.name}
        onOpenChange={(o) => (tagging = o)}
      />
    {/if}

    {#if !readOnly}
      <!-- Removing the last variant still needs its save (the item turns plain). -->
      {#if cells.length > 0 || current.variants.length > 0}
        <div class="flex flex-wrap gap-3">
          <Button type="button" onclick={save} loading={saving}>{m.catalog_variants_save()}</Button>
          {#if !generating}
            <Button type="button" variant="outline" onclick={() => (generating = true)}
              >{m.catalog_gen_open()}</Button
            >
          {/if}
        </div>
      {/if}
      {#if generating}
        <div class={cells.length > 0 ? 'border-t border-border pt-5' : ''}>
          <VariantGenerator
            {catalog}
            host={h}
            item={current}
            ongenerated={generated}
            oncancel={cells.length > 0 ? () => (generating = false) : undefined}
          />
        </div>
      {/if}
    {/if}
  </div>
</Section>
