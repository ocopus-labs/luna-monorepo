<script lang="ts">
  import {
    invalidateCatalog,
    isCatalogVersionConflict,
    setItemVariants,
    toPresentedError,
    type CatalogItem,
    type SetItemVariantsRequest,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Field, IconButton, Input, MoneyInput, Switch, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';

  /**
   * CAT-9: an item's variants (sizes, colours: a SKU each with its own price,
   * MRP, SKU, barcode and availability). Saved on its own (`PUT …/variants`,
   * the whole set at once) so the item form above is untouched. The axes are
   * typed as a comma-separated list; each row takes one value per axis. A
   * blank price or MRP means the item's own. Version conflicts (409) say so
   * and keep the edits on screen.
   */
  interface Props {
    catalog: CatalogPage;
    item: CatalogItem;
    readOnly: boolean;
  }

  let { catalog, item, readOnly }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  interface Row {
    key: string;
    id?: string;
    version?: number;
    values: Record<string, string>;
    price: string;
    mrp: string;
    sku: string;
    barcode: string;
    isAvailable: boolean;
  }

  const slug = (label: string) =>
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^(\d)/, 'a_$1')
      .slice(0, 32);

  let seq = 0;
  const fromItem = (i: CatalogItem): Row[] =>
    i.variants.map((v) => ({
      key: v.id,
      id: v.id,
      version: v.version,
      values: { ...v.values },
      price: v.price ?? '',
      mrp: v.mrp ?? '',
      sku: v.sku ?? '',
      barcode: v.barcode ?? '',
      isAvailable: v.isAvailable,
    }));

  // svelte-ignore state_referenced_locally
  let axesText = $state(item.variantAxes.map((a) => a.label).join(', '));
  // svelte-ignore state_referenced_locally
  let rows = $state<Row[]>(fromItem(item));
  let saving = $state(false);
  let failure = $state<string | null>(null);

  /** The axes as typed: labels, with a stable key (an existing axis keeps its key). */
  const axes = $derived.by(() => {
    const known = new Map(item.variantAxes.map((a) => [a.label.toLowerCase(), a.key]));
    const seen = new Set<string>();
    return axesText
      .split(',')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((label) => ({ label, key: known.get(label.toLowerCase()) ?? slug(label) }))
      .filter((a) => a.key && !seen.has(a.key) && (seen.add(a.key), true));
  });

  function addRow() {
    rows = [
      ...rows,
      {
        key: `new-${++seq}`,
        values: {},
        price: '',
        mrp: '',
        sku: '',
        barcode: '',
        isAvailable: true,
      },
    ];
  }

  function removeRow(key: string) {
    rows = rows.filter((r) => r.key !== key);
  }

  const amount = (v: string): number | null => {
    const t = v.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  async function save() {
    failure = null;
    saving = true;
    const body: SetItemVariantsRequest = {
      expectedVersion: item.version,
      axes: rows.length ? axes : [],
      variants: rows.map((r, i) => ({
        ...(r.id ? { id: r.id } : {}),
        ...(r.version !== undefined ? { expectedVersion: r.version } : {}),
        values: Object.fromEntries(axes.map((a) => [a.key, (r.values[a.key] ?? '').trim()])),
        price: amount(r.price),
        mrp: amount(r.mrp),
        sku: r.sku.trim() || null,
        barcode: r.barcode.trim() || null,
        isAvailable: r.isAvailable ? null : false,
        sortOrder: i,
      })),
    };
    try {
      const saved = await setItemVariants(client, catalog.businessId, item.id, body);
      rows = fromItem(saved);
      axesText = saved.variantAxes.map((a) => a.label).join(', ');
      await invalidateCatalog(queryClient, catalog.businessId);
      toast.success(m.catalog_variants_saved());
    } catch (error) {
      failure = isCatalogVersionConflict(error)
        ? m.catalog_variants_conflict()
        : toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }
</script>

<SettingsSection
  id="item-variants"
  title={m.catalog_variants_title()}
  description={m.catalog_variants_hint()}
>
  <Field.Root>
    <Field.Label>{m.catalog_variants_axes()}</Field.Label>
    <Input bind:value={axesText} maxlength={120} disabled={readOnly} />
  </Field.Root>

  {#if rows.length === 0}
    <p class="text-sm text-muted-foreground">{m.catalog_variants_none()}</p>
  {:else}
    <ul class="flex flex-col divide-y divide-border">
      {#each rows as row, index (row.key)}
        <li class="flex flex-col gap-3 py-4 first:pt-0" data-variant-row>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {#each axes as axis (axis.key)}
              <Field.Root>
                <Field.Label>{axis.label}</Field.Label>
                <Input
                  value={row.values[axis.key] ?? ''}
                  maxlength={60}
                  disabled={readOnly}
                  oninput={(e) => (rows[index]!.values[axis.key] = e.currentTarget.value)}
                />
              </Field.Root>
            {/each}
            <Field.Root>
              <Field.Label>{m.catalog_variants_price()}</Field.Label>
              <MoneyInput
                bind:value={rows[index]!.price}
                currency={catalog.currency}
                disabled={readOnly}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.catalog_variants_mrp()}</Field.Label>
              <MoneyInput
                bind:value={rows[index]!.mrp}
                currency={catalog.currency}
                disabled={readOnly}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.catalog_variants_sku()}</Field.Label>
              <Input bind:value={rows[index]!.sku} maxlength={64} disabled={readOnly} />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.catalog_variants_barcode()}</Field.Label>
              <Input
                bind:value={rows[index]!.barcode}
                maxlength={64}
                disabled={readOnly}
              />
            </Field.Root>
          </div>
          <div class="flex items-center justify-between gap-3">
            <Field.Root orientation="horizontal">
              <Switch bind:checked={rows[index]!.isAvailable} disabled={readOnly} />
              <Field.Label>{m.catalog_variants_available()}</Field.Label>
            </Field.Root>
            {#if !readOnly}
              <IconButton
                icon="trash"
                label={m.catalog_variants_remove()}
                variant="ghost"
                onclick={() => removeRow(row.key)}
              />
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if failure}
    <p class="text-sm font-medium text-destructive" role="alert">{failure}</p>
  {/if}

  {#if !readOnly}
    <div class="flex flex-wrap gap-3">
      <Button type="button" variant="outline" onclick={addRow}>{m.catalog_variants_add()}</Button>
      <Button type="button" onclick={save} loading={saving}>{m.catalog_variants_save()}</Button>
    </div>
  {/if}
</SettingsSection>
