<script lang="ts">
  import {
    brandPriceLocked,
    clearBrandOverride,
    formatMoney,
    invalidateCatalog,
    outsideBand,
    refusedBand,
    setBrandOverride,
    toPresentedError,
    type BrandOverridePatch,
    type OutletBrandItem,
    type OutletBrandVariant,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    FactList,
    Field,
    FormFooter,
    Icon,
    IconButton,
    MoneyInput,
    SettingRow,
    SettingsGroup,
    Switch,
    Table,
    toast,
  } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';

  /**
   * UI-4b: the edit page of a brand item (renamed from `BrandItemPanel`),
   * on the shared `FactList`, `SettingsGroup`/`SettingRow` and `FormFooter`.
   *
   * RX-40 (franchise-plan F8): a brand item at an outlet. Everything that
   * identifies it (name, photo, tax, SKU, barcode) is the brand's and shown
   * read-only; the outlet sets its own price (within the brand's band, or
   * not at all when the brand locks it), availability and, unless the brand
   * locks it, whether it's hidden here, for the item and each size. The
   * server checks every price (band, MRP); its refusal is shown with the
   * allowed range.
   */
  interface Props {
    catalog: CatalogPage;
    item: OutletBrandItem;
    brandName: string;
    /** MANAGER+ here (the server checks again). */
    canEdit: boolean;
  }
  let { catalog, item, brandName, canEdit }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const currency = $derived(catalog.currency);
  const priceLocked = $derived(brandPriceLocked(item.policy));
  const hideLocked = $derived(item.policy.lockedFields.includes('hidden'));
  const money = (v: string | null | undefined) => (v ? formatMoney(v, currency) : '—');

  interface Row {
    price: string;
    available: boolean;
    hidden: boolean;
  }
  const rowOf = (t: {
    price: string | null;
    isAvailable: boolean | null;
    hidden: boolean;
  }): Row => ({
    price: t.price ?? '',
    available: t.isAvailable ?? true,
    hidden: t.hidden,
  });
  // svelte-ignore state_referenced_locally
  let head = $state<Row>(rowOf(item));
  // svelte-ignore state_referenced_locally
  let sizes = $state<Record<string, Row>>(
    Object.fromEntries(item.variants.map((v) => [v.id, rowOf(v)])),
  );
  let busy = $state(false);
  let failure = $state<string | null>(null);
  // New stored values came back (after a save or a reset, or a refetch):
  // a row the user hadn't changed shows them; a row still being edited (a
  // size refused or not sent yet) keeps what was typed. A refusal on screen
  // stays: the panel is not re-created, so an answer that lands after the
  // refetch is still shown (the next save or reset clears it). The page
  // re-creates the panel for another item.
  // svelte-ignore state_referenced_locally
  let shown = item;
  $effect.pre(() => {
    if (item === shown) return;
    const was = shown;
    shown = item;
    const keep = (prev: Parameters<typeof rowOf>[0] | undefined, r: Row | undefined) =>
      prev !== undefined && r !== undefined && patchOf(prev, r) !== null;
    head = keep(was, head) ? head : rowOf(item);
    const before = new Map(was.variants.map((v) => [v.id, v]));
    sizes = Object.fromEntries(
      item.variants.map((v) => {
        const r = sizes[v.id];
        return [v.id, keep(before.get(v.id), r) ? r! : rowOf(v)];
      }),
    );
  });

  const labelOf = (v: OutletBrandVariant) =>
    Object.values(v.values).filter(Boolean).join(' / ') || v.sku || v.id;

  function bandHint(t: { band?: { min: string; max: string } | null; brandPrice: string }) {
    if (priceLocked) return m.catalog_brand_price_locked();
    if (t.band) return m.catalog_brand_band({ min: money(t.band.min), max: money(t.band.max) });
    return m.catalog_brand_price_free({ price: money(t.brandPrice) });
  }

  /** What changed against what's stored, or null when nothing did. */
  function patchOf(
    t: { price: string | null; isAvailable: boolean | null; hidden: boolean },
    r: Row,
  ): BrandOverridePatch | null {
    const price = r.price.trim() === '' ? null : r.price.trim();
    const same = (a: string | null, b: string | null) =>
      a === b || (a !== null && b !== null && Number(a) === Number(b));
    const patch: { price?: string | null; isAvailable?: boolean | null; hidden?: boolean } = {};
    if (!priceLocked && !same(price, t.price)) patch.price = price;
    if (r.available !== (t.isAvailable ?? true)) patch.isAvailable = r.available ? null : false;
    if (!hideLocked && r.hidden !== t.hidden) patch.hidden = r.hidden;
    return Object.keys(patch).length ? patch : null;
  }

  const outside = (t: { band?: { min: string; max: string } | null }, r: Row) =>
    outsideBand(r.price, t.band);
  const anyOutside = $derived(
    outside(item, head) || item.variants.some((v) => sizes[v.id] && outside(v, sizes[v.id]!)),
  );

  async function refresh() {
    await invalidateCatalog(queryClient, catalog.businessId);
  }

  function refusal(e: unknown, subject: string): string {
    const band = refusedBand(e);
    return band
      ? m.catalog_brand_refused_band({
          subject,
          min: money(band.min),
          max: money(band.max),
        })
      : `${subject}: ${toPresentedError(e).message}`;
  }

  async function save() {
    failure = null;
    const writes: Array<{
      kind: 'item' | 'variant';
      id: string;
      label: string;
      patch: BrandOverridePatch;
    }> = [];
    const top = patchOf(item, head);
    if (top) writes.push({ kind: 'item', id: item.id, label: item.name, patch: top });
    for (const v of item.variants) {
      const r = sizes[v.id];
      const p = r ? patchOf(v, r) : null;
      if (p) writes.push({ kind: 'variant', id: v.id, label: labelOf(v), patch: p });
    }
    if (!writes.length) return;
    busy = true;
    let saved = 0;
    let refused = false;
    try {
      for (const w of writes) {
        try {
          await setBrandOverride(client, catalog.businessId, w.kind, w.id, w.patch);
          saved += 1;
        } catch (e) {
          failure = refusal(e, w.label);
          refused = true;
          break;
        }
      }
      // The stored values are read back before the form is usable again, so
      // the next save starts from them and nothing lands mid-refresh.
      if (saved) await refresh();
    } finally {
      busy = false;
    }
    if (!refused) toast.success(m.catalog_brand_saved());
  }

  async function reset(kind: 'item' | 'variant', id: string, label: string) {
    failure = null;
    busy = true;
    try {
      try {
        await clearBrandOverride(client, catalog.businessId, kind, id);
      } catch (e) {
        failure = refusal(e, label);
        return;
      }
      await refresh();
      // The reset row shows the brand's values again, even if it had an
      // unsaved edit (which the refetch keeps on other rows).
      if (kind === 'item') head = rowOf(item);
      else {
        const v = item.variants.find((x) => x.id === id);
        if (v) sizes = { ...sizes, [id]: rowOf(v) };
      }
      toast.success(m.catalog_brand_reset_done({ name: label }));
    } finally {
      busy = false;
    }
  }

  /** How many rows differ from what's stored (the footer says it in words). */
  const changes = $derived(
    (patchOf(item, head) ? 1 : 0) +
      item.variants.filter((v) => sizes[v.id] && patchOf(v, sizes[v.id]!)).length,
  );

  function discard() {
    failure = null;
    head = rowOf(item);
    sizes = Object.fromEntries(item.variants.map((v) => [v.id, rowOf(v)]));
  }

  const facts = $derived([
    { id: 'price', label: m.catalog_brand_price(), value: money(item.brandPrice) },
    { id: 'mrp', label: m.catalog_variants_mrp(), value: money(item.mrp) },
    { id: 'sku', label: m.catalog_item_sku(), value: item.sku ?? '—' },
    { id: 'barcode', label: m.catalog_barcode(), value: item.barcode ?? '—' },
  ]);

  const hasOverride = (t: { price: string | null; isAvailable: boolean | null; hidden: boolean }) =>
    t.price !== null || t.isAvailable !== null || t.hidden;
</script>

<div class="flex flex-col gap-8" data-brand-item>
  <SettingsGroup
    id="brand-item"
    title={m.catalog_brand_section()}
    description={m.catalog_brand_from({ brand: brandName })}
  >
    <div class="flex flex-col gap-4">
      <p><Badge tone="info" data-brand-chip>{m.catalog_brand_item()}</Badge></p>
      <FactList label={m.catalog_brand_section()} {facts} />
      <p class="text-sm text-muted-foreground">{m.catalog_brand_locked_fields()}</p>
    </div>
  </SettingsGroup>

  <form
    novalidate
    class="flex flex-col gap-8"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <fieldset disabled={!canEdit || busy} class="contents">
      <SettingsGroup
        id="brand-here"
        title={m.catalog_brand_here()}
        description={m.catalog_brand_here_desc()}
      >
        {#snippet footnote()}
          {#if canEdit && hasOverride(item)}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onclick={() => reset('item', item.id, item.name)}>{m.catalog_brand_reset()}</Button
            >
          {/if}
        {/snippet}
        {#if failure}<div class="pb-4"><FormAlert message={failure} /></div>{/if}
        <Field.Root invalid={outside(item, head)} class="max-w-xs py-4 first:pt-0">
          <Field.Label>{m.catalog_brand_your_price()}</Field.Label>
          <MoneyInput
            bind:value={head.price}
            {currency}
            disabled={!canEdit || priceLocked}
            data-testid="brand-price"
          />
          {#if outside(item, head)}<Field.Error>{bandHint(item)}</Field.Error
            >{:else}<Field.Description>{bandHint(item)}</Field.Description>{/if}
        </Field.Root>
        <SettingRow label={m.catalog_brand_available_here()}>
          {#snippet control()}<Switch bind:checked={head.available} />{/snippet}
        </SettingRow>
        <SettingRow
          label={m.catalog_brand_hide_here()}
          description={hideLocked ? m.catalog_brand_hide_locked() : undefined}
          disabled={!canEdit || hideLocked}
        >
          {#snippet control()}<Switch
              bind:checked={head.hidden}
              disabled={!canEdit || hideLocked}
            />{/snippet}
        </SettingRow>
      </SettingsGroup>

      {#if item.variants.length > 0}
        <SettingsGroup
          id="brand-sizes"
          title={m.catalog_variants_title()}
          description={m.catalog_brand_sizes_desc()}
        >
          <div class="relative -mx-1 overflow-x-auto px-1">
            <Table.Root
              class="relative"
              label={m.catalog_brand_sizes_caption({ item: item.name })}
              tableClass="min-w-max"
            >
              <Table.Header>
                <Table.Row>
                  <Table.Head class="sticky left-0 z-10 bg-background"
                    >{m.catalog_brand_size()}</Table.Head
                  >
                  <Table.Head>{m.catalog_variants_sku()}</Table.Head>
                  <Table.Head class="text-right">{m.catalog_brand_price()}</Table.Head>
                  <Table.Head class="text-right">{m.catalog_variants_mrp()}</Table.Head>
                  <Table.Head class="min-w-40">{m.catalog_brand_your_price()}</Table.Head>
                  <Table.Head>{m.catalog_variants_available()}</Table.Head>
                  <Table.Head><span class="sr-only">{m.catalog_brand_reset()}</span></Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each item.variants as v (v.id)}
                  {@const r = sizes[v.id]!}
                  {@const label = labelOf(v)}
                  <Table.Row data-brand-size={label}>
                    <Table.Head scope="row" class="sticky left-0 z-10 bg-background font-medium"
                      >{label}</Table.Head
                    >
                    <Table.Cell class="font-mono text-xs">{v.sku ?? '—'}</Table.Cell>
                    <Table.Cell class="text-right tabular-nums">{money(v.brandPrice)}</Table.Cell>
                    <Table.Cell class="text-right tabular-nums">{money(v.mrp)}</Table.Cell>
                    <Table.Cell class="align-top">
                      <Field.Root invalid={outside(v, r)} class="gap-1">
                        <Field.Label class="sr-only"
                          >{m.catalog_brand_price_of({ size: label })}</Field.Label
                        >
                        <MoneyInput
                          bind:value={sizes[v.id]!.price}
                          {currency}
                          disabled={!canEdit || priceLocked}
                        />
                        {#if outside(v, r)}<Field.Error>{bandHint(v)}</Field.Error>{/if}
                      </Field.Root>
                    </Table.Cell>
                    <Table.Cell>
                      <Button
                        type="button"
                        variant="ghost"
                        class="-ml-2 min-h-10 px-2 {r.available
                          ? 'text-foreground'
                          : 'text-muted-foreground'}"
                        aria-pressed={r.available}
                        aria-label={m.catalog_grid_available_of({ variant: label })}
                        onclick={() => (sizes[v.id]!.available = !sizes[v.id]!.available)}
                        ><Icon name={r.available ? 'eye' : 'eye-off'} size={16} />{r.available
                          ? m.catalog_ed_variant_on_sale()
                          : m.catalog_ed_variant_hidden()}</Button
                      >
                    </Table.Cell>
                    <Table.Cell>
                      {#if canEdit && hasOverride(v)}
                        <IconButton
                          icon="undo"
                          variant="ghost"
                          label={m.catalog_brand_reset_named({ name: label })}
                          onclick={() => reset('variant', v.id, label)}
                        />
                      {/if}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        </SettingsGroup>
      {/if}
    </fieldset>

    {#if canEdit}
      <FormFooter
        {changes}
        saving={busy}
        error={anyOutside ? m.catalog_brand_outside() : null}
        onSave={() => void save()}
        onDiscard={discard}
        class="max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))]"
      />
    {/if}
  </form>
</div>
