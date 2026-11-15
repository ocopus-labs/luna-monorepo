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
  import {
    axisKey,
    codesOf,
    comboCount,
    previewSku,
    skuClashes,
    splitValues,
    type SkuClash,
  } from './variant-matrix';
  import { catalogVertical } from './vertical';

  /**
   * RX-13: the variant matrix generator. Each axis takes a label and its
   * values; every combination the item lacks becomes a variant, with a SKU
   * from the pattern, an in-store EAN-13 and (with Inventory on) its own
   * stock item. The server checks every code against the whole catalog
   * (`catalog_codes`); a clash comes back as a 409 shown here. An item that
   * already has variants keeps its axes: only values can be added.
   *
   * QA CAT-1: `item = null` is the new-item form's matrix (deferred): no
   * style code (the form has it), no price (variants take the item's), no
   * buttons; the editor calls {@link request} once the item is created and
   * generates with it. `count` is how many variants that would make.
   */
  interface Props {
    catalog: CatalogPage;
    item: CatalogItem | null;
    ongenerated?: (result: GenerateVariantsResult) => void;
    oncancel?: () => void;
    /** RX-40: absent = this business. A brand host never links stock (each outlet does on publish). */
    host?: CatalogHost;
    /** Deferred mode: the form's style code (the SKU preview reads it). */
    styleCode?: string;
    /** Deferred mode: told how many variants the matrix would make. */
    oncount?: (count: number) => void;
  }

  let {
    catalog,
    item,
    ongenerated,
    oncancel,
    host,
    styleCode: formStyleCode = '',
    oncount,
  }: Props = $props();
  const NO_ITEM = { variants: [], variantAxes: [], styleCode: null } as const;
  const deferred = $derived(item === null);
  const base = $derived(item ?? NO_ITEM);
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
  const initialAxes = (i: Pick<CatalogItem, 'variants' | 'variantAxes'>): AxisDraft[] =>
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
  let axes = $state<AxisDraft[]>(initialAxes(item ?? NO_ITEM));
  // svelte-ignore state_referenced_locally
  let ownStyleCode = $state(item?.styleCode ?? '');
  const styleCode = $derived(deferred ? formStyleCode : ownStyleCode);
  let pattern = $state('');
  let patternTouched = $state(false);
  // CQ-17b: in-store EAN-13s by default for a shop (or a brand's shops);
  // a kitchen's sizes have no barcodes unless asked for.
  // svelte-ignore state_referenced_locally
  let barcode = $state<'internal' | 'none'>(
    catalogVertical(catalog, host?.kind === 'brand') === 'retail' ? 'internal' : 'none',
  );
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
  const toMake = $derived(comboCount(ready, base));
  const total = $derived(base.variants.length + toMake);
  $effect(() => {
    oncount?.(deferred ? toMake : 0);
  });
  const example = $derived(previewSku(effectivePattern, styleCode, ready));
  /**
   * CQ-29: every axis with a name gives a token, values typed or not, so the
   * hint lists `{colour}` and `{size}` before any value is in (it used to
   * list only `{style}` until then).
   */
  const labelled = $derived(
    axes
      .map((a) => ({ key: a.fixed ? a.key : axisKey(a.label), label: a.label.trim() }))
      .filter((a) => a.key && a.label),
  );
  const tokens = $derived(['{style}', ...labelled.map((a) => `{${a.key}}`)].join(', '));
  const examplePattern = $derived(['{style}', ...labelled.map((a) => `{${a.key}}`)].join('-'));
  const exampleAxes = $derived(labelled.map((a) => a.label).join(' × '));
  /** CQ-29: codes the preview checks against: this item's, and the catalog's when the host holds it. */
  const taken = $derived.by(() => {
    const others = (h.knownItems?.() ?? []).filter((i) => i.id !== item?.id);
    const codes = codesOf(others);
    if (item)
      for (const [code, name] of codesOf([item])) if (!codes.has(code)) codes.set(code, name);
    return codes;
  });
  const clashes = $derived(skuClashes(effectivePattern, styleCode, ready, base, taken));
  const clashText = (c: SkuClash): string =>
    c.kind === 'twins'
      ? m.catalog_gen_sku_clash_twins({ sku: c.sku, first: c.first, second: c.second })
      : m.catalog_gen_sku_clash_taken({ sku: c.sku, item: c.item });

  /** QA CAT-3: the example under an axis's values fits the axis. */
  function valuesHint(axis: AxisDraft): string {
    const key = axis.fixed ? axis.key : axisKey(axis.label);
    if (key === 'size') return m.catalog_gen_axis_values_hint();
    if (key === 'colour' || key === 'color') return m.catalog_gen_axis_values_hint_colour();
    return m.catalog_gen_axis_values_hint_other();
  }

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

  /** The generate body, or a problem to show; `null` when there is nothing to make. */
  function build(): { body: GenerateVariantsRequest } | { problem: string } | null {
    if (total > MAX_VARIANTS) return { problem: m.catalog_gen_too_many({ count: total }) };
    const p = deferred ? undefined : amount(price);
    const r = amount(mrp);
    if (p !== undefined && r !== undefined && r > 0 && p > r)
      return { problem: m.err_variant_gen_price_above_mrp() };
    if (deferred && toMake === 0) return null;
    const style = styleCode.trim();
    return {
      body: {
        ...(item?.version !== undefined && { expectedVersion: item.version }),
        axes: ready,
        barcode,
        skuPattern: effectivePattern.trim() === '' ? null : effectivePattern.trim(),
        // A blank style code clears the item's ('' clears, absent keeps).
        ...(!deferred && style !== (base.styleCode ?? '') && { styleCode: style }),
        ...(p !== undefined && { price: p }),
        ...(r !== undefined && { mrp: r }),
        ...(stockLink && canLink && { stockLink: true }),
      },
    };
  }

  /**
   * Deferred mode: the body to generate with once the item exists (it has
   * the form's style code already); `null` when the matrix is empty. A
   * problem is shown here and thrown, so the editor doesn't save.
   */
  export function request(): GenerateVariantsRequest | null {
    failure = null;
    const built = build();
    if (built && 'problem' in built) {
      failure = built.problem;
      throw new Error(built.problem);
    }
    return built?.body ?? null;
  }

  async function submit() {
    failure = null;
    if (!item) return;
    const built = build();
    if (!built) return;
    if ('problem' in built) {
      failure = built.problem;
      return;
    }
    busy = true;
    try {
      ongenerated?.(await h.generateVariants(item.id, built.body));
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-5" data-variant-generator>
  {#if deferred}
    <p class="text-sm text-muted-foreground">{m.catalog_variants_create_hint()}</p>
  {:else}
    <div class="flex flex-col gap-1">
      <h3 class="text-sm font-semibold text-foreground">{m.catalog_gen_title()}</h3>
      <p class="text-sm text-muted-foreground">{m.catalog_gen_hint()}</p>
    </div>

    <Field.Root>
      <Field.Label>{m.catalog_gen_style()}</Field.Label>
      <Input bind:value={ownStyleCode} maxlength={40} autocomplete="off" class="max-w-xs" />
      <Field.Description>{m.catalog_gen_style_hint()}</Field.Description>
    </Field.Root>
  {/if}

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
          <Field.Description>{valuesHint(axis)}</Field.Description>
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
        <Button type="button" variant="outline" onclick={addAxis}>{m.catalog_gen_axis_add()}</Button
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
    {#if labelled.length}
      <Field.Description>
        <span data-sku-pattern-example
          >{m.catalog_gen_sku_pattern_example({ pattern: examplePattern, axes: exampleAxes })}</span
        >
      </Field.Description>
    {/if}
    {#if clashes.length}
      <ul class="flex flex-col gap-1 text-sm text-warning-soft-foreground" data-sku-clashes>
        {#each clashes.slice(0, 3) as clash (clash.sku)}
          <li>{clashText(clash)}</li>
        {/each}
      </ul>
    {/if}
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
    {#if !deferred}
      <Field.Root>
        <Field.Label>{m.catalog_gen_price()}</Field.Label>
        <MoneyInput bind:value={price} currency={catalog.currency} />
        <Field.Description>{m.catalog_gen_price_hint()}</Field.Description>
      </Field.Root>
    {/if}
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

  {#if toMake === 0 && ready.length > 0 && !deferred}
    <p class="text-sm text-muted-foreground">{m.catalog_gen_nothing()}</p>
  {/if}

  {#if !deferred}<div class="flex flex-wrap gap-3">
      <Button type="button" onclick={submit} loading={busy} disabled={toMake === 0 && !stockLink}>
        {toMake === 0 ? m.catalog_gen_link_stock() : m.catalog_gen_submit({ count: toMake })}
      </Button>
      {#if oncancel}
        <Button type="button" variant="ghost" onclick={oncancel}>{m.common_cancel()}</Button>
      {/if}
    </div>{/if}
</div>
