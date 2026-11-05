<script lang="ts">
  import { Button, MoneyInput } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { StarterEntry } from '@ocopus/domain/starter-library';
  import { groupEntries, starterPreview } from './starter-picker';
  import { starterLabel, starterTaxLine } from './starter-labels';

  /**
   * RX-71: the quick price grid for the picked items, grouped by category,
   * with the preview of what Add creates. A blank price is allowed: that
   * item is created hidden ("needs a price").
   */
  interface Props {
    entries: readonly StarterEntry[];
    prices: Record<string, string>;
    currency: string;
    locale: string;
    busy?: boolean;
    disabled?: boolean;
    onBack: () => void;
    onSubmit: () => void;
  }

  let {
    entries,
    prices = $bindable(),
    currency,
    locale,
    busy = false,
    disabled = false,
    onBack,
    onSubmit,
  }: Props = $props();

  const groups = $derived(groupEntries(entries));
  const preview = $derived(starterPreview(entries, prices));
</script>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-1">
    <h2 class="text-base font-semibold text-foreground">{m.catalog_starter_prices_title()}</h2>
    <p class="text-sm text-muted-foreground">{m.catalog_starter_prices_hint()}</p>
  </div>

  <div class="flex flex-col gap-6">
    {#each groups as g (g.key)}
      <section class="flex flex-col" aria-labelledby="starter-price-{g.key}">
        <h3 id="starter-price-{g.key}" class="border-b pb-2 text-sm font-semibold text-foreground">
          {starterLabel(g.category, locale)}
        </h3>
        <ul class="flex flex-col divide-y">
          {#each g.entries as e (e.item.id)}
            {@const name = starterLabel(e.item, locale)}
            <li
              class="grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-3 py-2 sm:grid-cols-[minmax(0,1fr)_11rem]"
            >
              <span class="flex min-w-0 flex-col gap-0.5">
                <span class="truncate text-sm font-medium text-foreground">{name}</span>
                <span class="truncate text-xs text-muted-foreground">{starterTaxLine(e.item)}</span>
              </span>
              <MoneyInput
                bind:value={prices[e.item.id]}
                {currency}
                {disabled}
                aria-label={m.catalog_starter_price_label({ name })}
                class="tabular-nums"
              />
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>

  <div class="flex flex-col gap-3 border-t pt-4">
    <p class="text-sm font-medium text-foreground" aria-live="polite">
      {m.catalog_starter_preview({
        items: m.onboarding_cat_items({ count: preview.items }),
        categories: m.onboarding_cat_categories({ count: preview.categories }),
      })}
    </p>
    <ul class="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground tabular-nums">
      <li>{m.catalog_starter_preview_priced({ count: preview.priced })}</li>
      <li class={preview.unpriced ? 'text-warning-ink' : ''}>
        {m.catalog_starter_preview_unpriced({ count: preview.unpriced })}
      </li>
      {#if preview.variants}
        <li>{m.catalog_starter_preview_variants({ count: preview.variants })}</li>
      {/if}
    </ul>
    <div class="flex flex-wrap items-center gap-2">
      <Button variant="outline" onclick={onBack} disabled={busy}>
        {m.catalog_starter_back()}
      </Button>
      <Button loading={busy} disabled={disabled || entries.length === 0} onclick={onSubmit}>
        {m.catalog_starter_add({ count: entries.length })}
      </Button>
    </div>
  </div>
</div>
