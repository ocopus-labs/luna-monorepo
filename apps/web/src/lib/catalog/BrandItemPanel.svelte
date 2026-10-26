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
  import { Badge, Button, Field, IconButton, MoneyInput, Switch, Table, toast } from '@ocopus/ui';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';

  /**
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

  const hasOverride = (t: { price: string | null; isAvailable: boolean | null; hidden: boolean }) =>
    t.price !== null || t.isAvailable !== null || t.hidden;
</script>

<div class="flex flex-col" data-brand-item>
  <SettingsSection
    id="brand-item"
    title={m.catalog_brand_section()}
    description={m.catalog_brand_from({ brand: brandName })}
  >
    {#snippet aside()}<Badge tone="info" data-brand-chip>{m.catalog_brand_item()}</Badge>{/snippet}
    <dl class="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      <div class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground">{m.catalog_brand_price()}</dt>
        <dd class="font-medium text-foreground tabular-nums">{money(item.brandPrice)}</dd>
      </div>
      <div class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground">{m.catalog_variants_mrp()}</dt>
        <dd class="font-medium text-foreground tabular-nums">{money(item.mrp)}</dd>
      </div>
      <div class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground">{m.catalog_item_sku()}</dt>
        <dd class="font-mono text-foreground">{item.sku ?? '—'}</dd>
      </div>
      <div class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground">{m.catalog_barcode()}</dt>
        <dd class="font-mono text-foreground tabular-nums">{item.barcode ?? '—'}</dd>
      </div>
    </dl>
    <p class="text-sm text-muted-foreground">{m.catalog_brand_locked_fields()}</p>
  </SettingsSection>

  <form
    novalidate
    class="flex flex-col"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <fieldset disabled={!canEdit || busy} class="contents">
      <SettingsSection
        id="brand-here"
        title={m.catalog_brand_here()}
        description={m.catalog_brand_here_desc()}
      >
        <div class="mb-1 empty:hidden"><FormAlert message={failure} /></div>
        <Field.Root invalid={outside(item, head)} class="max-w-xs">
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
        <Field.Root orientation="horizontal">
          <Switch bind:checked={head.available} />
          <Field.Label>{m.catalog_brand_available_here()}</Field.Label>
        </Field.Root>
        <Field.Root orientation="horizontal">
          <Switch bind:checked={head.hidden} disabled={!canEdit || hideLocked} />
          <Field.Label>{m.catalog_brand_hide_here()}</Field.Label>
          {#if hideLocked}<Field.Description>{m.catalog_brand_hide_locked()}</Field.Description
            >{/if}
        </Field.Root>
      </SettingsSection>

      {#if item.variants.length > 0}
        <SettingsSection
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
                  <Table.Head>{m.catalog_brand_size()}</Table.Head>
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
                    <Table.Head scope="row" class="font-medium">{label}</Table.Head>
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
                      <Switch
                        bind:checked={sizes[v.id]!.available}
                        aria-label={m.catalog_grid_available_of({ variant: label })}
                      />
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
        </SettingsSection>
      {/if}
    </fieldset>

    {#if canEdit}
      <div
        class="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-4 mt-4 flex flex-wrap items-center justify-end gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-8 sm:px-8 md:bottom-0 lg:-mx-12 lg:px-12"
      >
        {#if anyOutside}<p class="mr-auto text-sm text-destructive">
            {m.catalog_brand_outside()}
          </p>{/if}
        {#if hasOverride(item)}
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onclick={() => reset('item', item.id, item.name)}>{m.catalog_brand_reset()}</Button
          >
        {/if}
        <Button type="submit" loading={busy} data-testid="brand-save"
          >{m.catalog_save_changes()}</Button
        >
      </div>
    {/if}
  </form>
</div>
