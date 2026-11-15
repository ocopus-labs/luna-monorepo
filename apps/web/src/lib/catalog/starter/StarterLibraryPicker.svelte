<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { addStarterItems, toPresentedError, type StarterAddResult } from '@ocopus/client-core';
  import { Alert, Button, Icon, ListSkeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { getLocale } from '@ocopus/i18n/runtime';
  import type { StarterEntry, StarterPack } from '@ocopus/domain/starter-library';
  import { browserStaffClient } from '$lib/session/staff';
  import StarterPickList from './StarterPickList.svelte';
  import StarterPriceGrid from './StarterPriceGrid.svelte';
  import { starterPicks } from './starter-picker';

  /**
   * RX-71 (K6): pick common items from the starter library, price them in a
   * quick grid (or leave them for later) and add them through the catalog's
   * bulk create. Used by onboarding's catalog step and by Products › Add
   * from starter library. The library data loads in its own chunk when this
   * opens. Only ids and prices are sent; HSN and GST come from the API's copy
   * of the same library.
   */
  interface Props {
    businessId: string;
    businessType: string | null | undefined;
    subType?: string | null;
    currency: string;
    canWrite: boolean;
    busy?: boolean;
    /** After items were added (counts for onboarding's summary). */
    onAdded?: (result: StarterAddResult) => void;
    /** The result's links (Products: the list and its hidden view). */
    links?: { items: string; needsPrice: string } | null;
  }

  let {
    businessId,
    businessType,
    subType = null,
    currency,
    canWrite,
    busy = $bindable(false),
    onAdded,
    links = null,
  }: Props = $props();

  type Library = typeof import('@ocopus/domain/starter-library');
  let lib = $state<Library | null>(null);
  let loadFailed = $state(false);
  const locale = getLocale();

  async function load() {
    loadFailed = false;
    try {
      lib = await import('@ocopus/domain/starter-library');
    } catch {
      loadFailed = true;
    }
  }
  onMount(() => void load());

  const packs = $derived<StarterPack[]>(
    lib
      ? lib
          .starterPacksFor(businessType, subType)
          .flatMap((id) => (lib!.starterPack(id) ? [lib!.starterPack(id)!] : []))
      : [],
  );
  let packId = $state('');
  const picked = new SvelteSet<string>();
  let prices = $state<Record<string, string>>({});
  let step = $state<'pick' | 'price' | 'done'>('pick');
  let failure = $state<string | null>(null);
  let result = $state<StarterAddResult | null>(null);

  // Picks in library order, whichever pack they came from.
  const entries = $derived<StarterEntry[]>(
    lib
      ? packs
          .flatMap((p) => p.items.filter((i) => picked.has(i.id)))
          .map((i) => lib!.starterEntry(i.id)!)
      : [],
  );

  async function submit() {
    failure = null;
    busy = true;
    try {
      const out = await addStarterItems(
        browserStaffClient(),
        businessId,
        starterPicks(
          entries.map((e) => e.item.id),
          prices,
        ),
      );
      result = out;
      step = 'done';
      onAdded?.(out);
    } catch (error) {
      failure = `${m.catalog_starter_failed()}: ${toPresentedError(error).message}`;
    } finally {
      busy = false;
    }
  }

  /** The grid binds each price field, so every picked item starts with ''. */
  function toPrices() {
    prices = Object.fromEntries(entries.map((e) => [e.item.id, prices[e.item.id] ?? '']));
    step = 'price';
  }

  function again() {
    picked.clear();
    prices = {};
    result = null;
    step = 'pick';
  }
</script>

<div class="flex flex-col gap-5" data-starter-step={step}>
  {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

  {#if loadFailed}
    <Alert tone="destructive">
      <span class="flex flex-wrap items-center gap-3">
        {m.catalog_starter_load_failed()}
        <Button variant="outline" size="sm" onclick={() => void load()}>{m.common_retry()}</Button>
      </span>
    </Alert>
  {:else if !lib}
    <ListSkeleton rows={8} plain />
  {:else if step === 'done' && result}
    <div
      class="flex items-start gap-3 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-success-soft-foreground"
      role="status"
    >
      <Icon name="check-circle" class="mt-0.5 size-5 shrink-0" />
      <div class="flex flex-col gap-1 text-sm">
        <p class="font-medium">{m.catalog_starter_done_title()}</p>
        <ul class="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
          <li>{m.catalog_starter_done_items({ count: result.itemsCreated })}</li>
          <li>{m.catalog_starter_preview_unpriced({ count: result.needsPrice })}</li>
          {#if result.variantsCreated}
            <li>{m.catalog_starter_preview_variants({ count: result.variantsCreated })}</li>
          {/if}
          {#if result.skipped}
            <li>{m.catalog_starter_done_skipped({ count: result.skipped })}</li>
          {/if}
        </ul>
      </div>
    </div>
    <div class="flex flex-wrap gap-2">
      {#if links && result.needsPrice > 0}
        <Button href={links.needsPrice}>{m.catalog_starter_view_needs_price()}</Button>
      {/if}
      {#if links}
        <Button variant="outline" href={links.items}>{m.catalog_starter_view_items()}</Button>
      {/if}
      <Button variant="ghost" onclick={again}>
        <Icon name="plus" size={16} />{m.catalog_starter_add_more()}
      </Button>
    </div>
  {:else if step === 'price'}
    <StarterPriceGrid
      {entries}
      bind:prices
      {currency}
      {locale}
      {busy}
      disabled={!canWrite}
      onBack={() => (step = 'pick')}
      onSubmit={() => void submit()}
    />
  {:else}
    <p class="text-sm text-muted-foreground">
      {m.catalog_starter_intro()}
      {m.catalog_starter_rates_note()}
    </p>
    <StarterPickList {packs} bind:packId {picked} {locale} disabled={!canWrite} />
    <div
      class="sticky bottom-[var(--shell-bottom-inset,0px)] z-10 -mx-1 flex flex-wrap items-center gap-3 border-t bg-background px-1 py-3"
    >
      <p class="text-sm font-medium text-foreground tabular-nums" aria-live="polite">
        {m.catalog_starter_selected({ count: picked.size })}
      </p>
      {#if picked.size}
        <Button variant="ghost" size="sm" onclick={() => picked.clear()}>
          {m.catalog_starter_clear()}
        </Button>
      {/if}
      <Button class="ml-auto" disabled={!canWrite || picked.size === 0} onclick={toPrices}>
        {m.catalog_starter_next()}
        <Icon name="arrow-right" size={16} />
      </Button>
    </div>
  {/if}
</div>
