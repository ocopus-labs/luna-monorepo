<script lang="ts">
  import { tick } from 'svelte';
  import { formatMoney, type CatalogItem } from '@ocopus/client-core';
  import { Combobox, Field, IconButton, Img, ReorderList } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { cloudImage } from '$lib/media/image';

  /**
   * The owner's featured dishes (GC3, plan §4.13): picked from this
   * business's own menu, up to eight, in the order guests see them. The API
   * checks every id against the menu again on Save.
   */
  interface Props {
    ids: string[];
    items: readonly CatalogItem[];
    max: number;
    currency: string;
    loading?: boolean;
    disabled?: boolean;
    error?: string;
    /** Server-side search for menus bigger than one page. */
    onSearch?: (query: string) => void;
  }

  let {
    ids = $bindable(),
    items,
    max,
    currency,
    loading = false,
    disabled = false,
    error,
    onSearch,
  }: Props = $props();

  // UI-4f: a shop features products, a restaurant dishes.
  const vertical = $derived(businessVertical());
  const byId = $derived(new Map(items.map((i) => [i.id, i])));
  // With server search the list holds more than the matches: filter here too,
  // on what the server's `q` matches (name, description, barcode).
  const matches = (i: CatalogItem, q: string) =>
    [i.name, i.description ?? '', i.barcode ?? ''].some((t) => t.toLowerCase().includes(q));
  let query = $state('');
  const options = $derived(
    items
      .filter((i) => !ids.includes(i.id))
      .filter((i) => !onSearch || !query.trim() || matches(i, query.trim().toLowerCase()))
      .map((i) => ({
        value: i.id,
        label: i.name,
        hint: i.isAvailable ? formatMoney(i.price, currency) : m.settings_guest_featured_sold_out(),
      })),
  );
  let pick = $state('');
  let wrap = $state<HTMLDivElement | null>(null);
  function add(id: string) {
    if (!id || ids.includes(id) || ids.length >= max) return;
    ids = [...ids, id];
    pick = '';
    query = '';
    // The field is re-created empty; keep the keyboard where it was.
    void tick().then(() => wrap?.querySelector('input')?.focus());
  }
</script>

<div class="flex flex-col gap-3">
  {#if ids.length > 0}
    <ReorderList
      items={ids}
      key={(id) => id}
      label={(id) => byId.get(id)?.name ?? m.settings_u4o_guest_featured_missing({ vertical })}
      onReorder={(next) => (ids = next)}
      listLabel={m.settings_u4o_guest_featured_list({ vertical })}
      {disabled}
    >
      {#snippet row({ item: id, index, handle })}
        {@const item = byId.get(id)}
        <div class="flex min-h-14 items-center gap-3 py-1.5">
          {@render handle()}
          <span class="w-5 text-sm text-muted-foreground tabular-nums">{index + 1}</span>
          <Img
            image={cloudImage(item?.image, 'thumb')}
            class="size-10 shrink-0 rounded-lg bg-muted object-cover"
          >
            {#snippet fallback()}
              <span class="size-10 shrink-0 rounded-lg bg-muted" aria-hidden="true"></span>
            {/snippet}
          </Img>
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-sm font-medium"
              >{item?.name ?? m.settings_u4o_guest_featured_missing({ vertical })}</span
            >
            <span class="text-xs text-muted-foreground">
              {item
                ? item.isAvailable
                  ? formatMoney(item.price, currency)
                  : m.settings_guest_featured_sold_out_hint()
                : loading
                  ? ''
                  : m.settings_guest_featured_missing_hint()}
            </span>
          </div>
          {#if !disabled}
            <IconButton
              icon="close"
              variant="ghost"
              label={m.settings_guest_featured_remove({ name: item?.name ?? '' })}
              onclick={() => (ids = ids.filter((x) => x !== id))}
            />
          {/if}
        </div>
      {/snippet}
    </ReorderList>
  {/if}

  {#if !disabled}
    <Field.Root invalid={!!error} disabled={ids.length >= max}>
      <Field.Label>{m.settings_u4o_guest_featured_add({ vertical })}</Field.Label>
      <!-- Re-created after each pick so the field is empty for the next one. -->
      <div bind:this={wrap} class="contents">
        {#key ids.length}
          <Combobox
            {options}
            bind:value={pick}
            placeholder={m.settings_u4o_guest_featured_search({ vertical })}
            emptyText={loading
              ? m.settings_u4o_guest_featured_loading({ vertical })
              : m.settings_u4o_guest_featured_none({ vertical })}
            disabled={ids.length >= max}
            onSearch={onSearch
              ? (q) => {
                  query = q;
                  onSearch(q);
                }
              : undefined}
            onValueChange={(v) => add(v)}
          />
        {/key}
      </div>
      <Field.Description>
        {ids.length >= max
          ? m.settings_guest_featured_full({ max: String(max) })
          : m.settings_guest_featured_hint({ max: String(max) })}
      </Field.Description>
      <Field.Error message={error} />
    </Field.Root>
  {:else if error}
    <p class="text-sm font-medium text-destructive" role="alert">{error}</p>
  {/if}
</div>
