<script lang="ts">
  import {
    toPresentedError,
    type CatalogItem,
    type GenerateVariantsRequest,
    type GenerateVariantsResult,
  } from '@ocopus/client-core';
  import { Button, Checkbox, Field, IconButton, Input, MoneyInput, RadioGroup } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { businessCatalogHost, type CatalogHost } from './host';
  import { axisKey, comboCount, previewSku, splitValues } from './variant-matrix';

  /**
   * RX-13: the variant matrix generator. Each axis takes a label and its
   * values; every combination the item lacks becomes a variant, with a SKU
   * from the pattern, an in-store EAN-13 and (with Inventory on) its own
   * stock item. The server checks every code against the whole catalog
   * (`catalog_codes`); a clash comes back as a 409 shown here. An item that
   * already has variants keeps its axes: only values can be added.
   */
  interface Props {
    catalog: CatalogPage;
    item: CatalogItem;
    ongenerated: (result: GenerateVariantsResult) => void;
    oncancel?: () => void;
    /** RX-40: absent = this business. A brand host never links stock (each outlet does on publish). */
    host?: CatalogHost;
  }

  let { catalog, item, ongenerated, oncancel, host }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const h = $derived(host ?? businessCatalogHost(client, queryClient, catalog));
  const canLink = $derived(h.kind === 'business' && !!catalog.stock);

  interface AxisDraft {
    /** Row identity for the list (not sent). */
    id: number;
    key: string;
    label: string;
    values: string;
    fixed: boolean;
  }

  const MAX_AXES = 3;
  const MAX_VARIANTS = 200;

  let axisSeq = 0;
  const initialAxes = (i: CatalogItem): AxisDraft[] =>
    i.variantAxes.length
      ? i.variantAxes.map((a) => ({
          key: a.key,
          label: a.label,
          values: [...new Set(i.variants.map((v) => v.values[a.key] ?? '').filter(Boolean))].join(
            ', ',
          ),
          fixed: true,
          id: ++axisSeq,
        }))
      : [
          {
            key: 'colour',
            label: m.catalog_gen_axis_colour(),
            values: '',
            fixed: false,
            id: ++axisSeq,
          },
          {
            key: 'size',
            label: m.catalog_gen_axis_size(),
            values: '',
            fixed: false,
            id: ++axisSeq,
          },
        ];

  // svelte-ignore state_referenced_locally
  let axes = $state<AxisDraft[]>(initialAxes(item));
  // svelte-ignore state_referenced_locally
  let styleCode = $state(item.styleCode ?? '');
  let pattern = $state('');
  let patternTouched = $state(false);
  let barcode = $state<'internal' | 'none'>('internal');
  let price = $state('');
  let mrp = $state('');
  // svelte-ignore state_referenced_locally
  let stockLink = $state(
    (host?.kind ?? 'business') === 'business' &&
      !!catalog.stock &&
      catalog.businessType === 'retail',
  );
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const fixedAxes = $derived(axes.some((a) => a.fixed));
  /** Axes with a key and at least one value, in order. */
  const ready = $derived(
    axes
      .map((a) => ({
        key: a.fixed ? a.key : axisKey(a.label),
        label: a.label.trim(),
        values: splitValues(a.values),
      }))
      .filter((a) => a.key && a.label && a.values.length),
  );
  const defaultPattern = $derived(['{style}', ...ready.map((a) => `{${a.key}}`)].join('-'));
  const effectivePattern = $derived(patternTouched ? pattern : defaultPattern);
  const toMake = $derived(comboCount(ready, item));
  const total = $derived(item.variants.length + toMake);
  const example = $derived(previewSku(effectivePattern, styleCode, ready));
  const tokens = $derived(['{style}', ...ready.map((a) => `{${a.key}}`)].join(', '));

  function addAxis() {
    if (axes.length >= MAX_AXES) return;
    axes = [...axes, { key: '', label: '', values: '', fixed: false, id: ++axisSeq }];
  }

  function removeAxis(index: number) {
    axes = axes.filter((_, i) => i !== index);
  }

  const amount = (v: string): number | undefined => {
    const t = v.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  };

  async function submit() {
    failure = null;
    if (total > MAX_VARIANTS) {
      failure = m.catalog_gen_too_many({ count: total });
      return;
    }
    const p = amount(price);
    const r = amount(mrp);
    if (p !== undefined && r !== undefined && r > 0 && p > r) {
      failure = m.err_variant_gen_price_above_mrp();
      return;
    }
    busy = true;
    const style = styleCode.trim();
    const body: GenerateVariantsRequest = {
      expectedVersion: item.version,
      axes: ready,
      barcode,
      skuPattern: effectivePattern.trim() === '' ? null : effectivePattern.trim(),
      // A blank style code clears the item's ('' clears, absent keeps).
      ...(style !== (item.styleCode ?? '') && { styleCode: style }),
      ...(p !== undefined && { price: p }),
      ...(r !== undefined && { mrp: r }),
      ...(stockLink && canLink && { stockLink: true }),
    };
    try {
      ongenerated(await h.generateVariants(item.id, body));
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-5" data-variant-generator>
  <div class="flex flex-col gap-1">
    <h3 class="text-sm font-semibold text-foreground">{m.catalog_gen_title()}</h3>
    <p class="text-sm text-muted-foreground">{m.catalog_gen_hint()}</p>
  </div>

  <Field.Root>
    <Field.Label>{m.catalog_gen_style()}</Field.Label>
    <Input bind:value={styleCode} maxlength={40} autocomplete="off" class="max-w-xs" />
    <Field.Description>{m.catalog_gen_style_hint()}</Field.Description>
  </Field.Root>

  {#if fixedAxes}
    <p class="text-sm text-muted-foreground">
      {m.catalog_gen_axes_fixed({ axes: axes.map((a) => a.label).join(' × ') })}
    </p>
  {/if}

  <div class="flex flex-col gap-4">
    {#each axes as axis, index (axis.id)}
      <div class="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-start" data-axis-row>
        <Field.Root>
          <Field.Label>{m.catalog_gen_axis_name({ n: index + 1 })}</Field.Label>
          <Input bind:value={axes[index]!.label} maxlength={40} disabled={axis.fixed} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.catalog_gen_axis_values({ axis: axis.label || index + 1 })}</Field.Label>
          <Input bind:value={axes[index]!.values} maxlength={2000} autocomplete="off" />
          <Field.Description>{m.catalog_gen_axis_values_hint()}</Field.Description>
        </Field.Root>
        {#if !fixedAxes && axes.length > 1}
          <IconButton
            class="sm:mt-6"
            icon="trash"
            variant="ghost"
            label={m.catalog_gen_axis_remove({ axis: axis.label || index + 1 })}
            onclick={() => removeAxis(index)}
          />
        {/if}
      </div>
    {/each}
    {#if !fixedAxes && axes.length < MAX_AXES}
      <div>
        <Button type="button" variant="outline" size="sm" onclick={addAxis}
          >{m.catalog_gen_axis_add()}</Button
        >
      </div>
    {/if}
  </div>

  <Field.Root>
    <Field.Label>{m.catalog_gen_sku_pattern()}</Field.Label>
    <Input
      value={effectivePattern}
      maxlength={80}
      autocomplete="off"
      class="max-w-md font-mono"
      oninput={(e) => {
        patternTouched = true;
        pattern = e.currentTarget.value;
      }}
    />
    <Field.Description>
      {m.catalog_gen_sku_pattern_hint({ tokens })}
      {#if example}<span class="font-mono">
          {m.catalog_gen_sku_example({ sku: example })}</span
        >{/if}
    </Field.Description>
  </Field.Root>

  <Field.Root>
    <Field.Label>{m.catalog_gen_barcodes()}</Field.Label>
    <RadioGroup
      value={barcode}
      onValueChange={(v) => (barcode = v === 'none' ? 'none' : 'internal')}
      options={[
        { value: 'internal', label: m.catalog_gen_barcodes_internal() },
        { value: 'none', label: m.catalog_gen_barcodes_none() },
      ]}
    />
  </Field.Root>

  <div class="grid gap-4 sm:grid-cols-2">
    <Field.Root>
      <Field.Label>{m.catalog_gen_price()}</Field.Label>
      <MoneyInput bind:value={price} currency={catalog.currency} />
      <Field.Description>{m.catalog_gen_price_hint()}</Field.Description>
    </Field.Root>
    <Field.Root>
      <Field.Label>{m.catalog_gen_mrp()}</Field.Label>
      <MoneyInput bind:value={mrp} currency={catalog.currency} />
      <Field.Description>{m.catalog_gen_price_hint()}</Field.Description>
    </Field.Root>
  </div>

  {#if canLink}
    <Field.Root orientation="horizontal">
      <Checkbox bind:checked={stockLink} />
      <Field.Label>{m.catalog_gen_stock()}</Field.Label>
      <Field.Description>{m.catalog_gen_stock_hint()}</Field.Description>
    </Field.Root>
  {/if}

  {#if failure}
    <p class="text-sm font-medium text-destructive" role="alert">{failure}</p>
  {/if}

  {#if toMake === 0 && ready.length > 0}
    <p class="text-sm text-muted-foreground">{m.catalog_gen_nothing()}</p>
  {/if}

  <div class="flex flex-wrap gap-3">
    <Button type="button" onclick={submit} loading={busy} disabled={toMake === 0 && !stockLink}>
      {toMake === 0 ? m.catalog_gen_link_stock() : m.catalog_gen_submit({ count: toMake })}
    </Button>
    {#if oncancel}
      <Button type="button" variant="ghost" onclick={oncancel}>{m.common_cancel()}</Button>
    {/if}
  </div>
</div>
