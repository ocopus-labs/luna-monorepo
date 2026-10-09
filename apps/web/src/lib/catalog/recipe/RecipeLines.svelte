<script lang="ts">
  import { browser } from '$app/environment';
  import {
    entryUnitsFor,
    fetchInventoryList,
    formatMoney,
    formatQuantity,
    inventoryKeys,
    lineDraftFor,
    lineProblem,
    type RecipeLineDraft,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { kindLabel } from '$lib/inventory/format';
  import { Button, Combobox, Field, IconButton, Input, Select } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Recipe rows, Kitchen-Stories style (inventory-brief §5.2): `[qty] [unit]
   * ingredient` with its line cost and a remove button, and one search box
   * to add an ingredient (server-searched, no cap). The unit picker offers
   * the ingredient's family and its own units only. Yield shows as words
   * ("90 % usable · 111 g from stock"), the gross from the server.
   */
  interface Props {
    lines: RecipeLineDraft[];
    businessId: string;
    currency: string;
    /** Shown on the add control and as the list's name. */
    label: string;
    readOnly: boolean;
    seeCost: boolean;
    /** Errors by row index (server 422 or local checks). */
    errors?: Record<number, string>;
    /** Shown when there are no rows. */
    emptyText?: string;
    onChange?: () => void;
  }

  let {
    lines = $bindable(),
    businessId,
    currency,
    label,
    readOnly,
    seeCost,
    errors = {},
    emptyText,
    onChange,
  }: Props = $props();

  const client = browserStaffClient();
  let query = $state('');
  let pick = $state('');
  const candidates = createQuery(() => ({
    queryKey: inventoryKeys.list(businessId, { q: query || undefined, limit: 25, offset: 0 }),
    queryFn: () =>
      fetchInventoryList(client, businessId, { q: query || undefined, limit: 25, offset: 0 }),
    enabled: browser && !readOnly,
    staleTime: 15_000,
  }));
  const options = $derived(
    (candidates.data?.items ?? [])
      .filter((i) => !lines.some((l) => l.inventoryItemId === i.id))
      .map((i) => ({
        value: i.id,
        label: i.name,
        hint: `${kindLabel(i.kind)} · ${i.trackStock ? `${formatQuantity(i.stockBase, i.baseUnit, i.displayUnit)} on hand` : 'not tracked'}`,
      })),
  );

  function add(id: string) {
    const item = candidates.data?.items.find((i) => i.id === id);
    if (!item) return;
    lines.push(lineDraftFor(item));
    pick = '';
    onChange?.();
  }

  const unitOptions = (l: RecipeLineDraft) => {
    const units = entryUnitsFor(l.baseUnit, l.units);
    if (!units.some((u) => u.value.toLowerCase() === l.unit.toLowerCase())) {
      units.push({ value: l.unit, label: l.unit });
    }
    return units;
  };
  const partial = (l: RecipeLineDraft) => l.yieldPct !== '100.00' && l.yieldPct !== '100';
  const pct = (v: string) => v.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
</script>

<div class="flex flex-col gap-3">
  {#if lines.length > 0}
    <ul class="divide-y border-y" aria-label={label}>
      {#each lines as line, i (line.key)}
        {@const err = errors[i] ?? (line.qty !== '' ? lineProblem(line) : null)}
        <li class="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 max-sm:gap-x-2">
          <Field.Root invalid={!!err} class="w-24 gap-1 max-sm:w-20">
            <Field.Label class="sr-only">Quantity of {line.name}</Field.Label>
            <Input
              bind:value={line.qty}
              inputmode="decimal"
              placeholder="0"
              class="text-right tabular-nums"
              disabled={readOnly}
              aria-describedby={err ? `recipe-err-${line.key}` : undefined}
              oninput={() => onChange?.()}
            />
          </Field.Root>
          <Field.Root class="w-28 gap-1 max-sm:w-24">
            <Field.Label class="sr-only">Unit for {line.name}</Field.Label>
            <Select
              options={unitOptions(line)}
              bind:value={line.unit}
              disabled={readOnly}
              onValueChange={() => onChange?.()}
            />
          </Field.Root>
          <div
            class="flex min-h-11 min-w-0 flex-1 basis-40 flex-col justify-center max-sm:order-first max-sm:min-h-0 max-sm:basis-full"
          >
            <span class="truncate text-sm font-medium text-foreground">
              {line.name}
              {#if line.kind === 'prep' || line.kind === 'retail'}<span
                  class="ml-1.5 text-xs font-normal text-muted-foreground"
                  >{kindLabel(line.kind)}</span
                >{/if}
            </span>
            {#if line.archived}
              <span class="text-xs text-warning-soft-foreground">Archived: still used here</span>
            {:else if partial(line)}
              <span class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {#if line.fullYield}
                  Uses 100 % here
                {:else}
                  <span
                    >{`${pct(line.yieldPct)} % usable${line.grossBase ? ` · ${formatQuantity(line.grossBase, line.baseUnit, line.unit)} from stock` : ''}`}</span
                  >
                {/if}
                {#if !readOnly}
                  <Button
                    variant="link"
                    size="sm"
                    class="h-auto min-h-6 px-0 text-xs after:-inset-x-1 after:-inset-y-2.5"
                    onclick={() => {
                      line.fullYield = !line.fullYield;
                      onChange?.();
                    }}>{line.fullYield ? 'Use the item’s yield' : 'Use 100 % here'}</Button
                  >
                {/if}
              </span>
            {/if}
            {#if err}<span id="recipe-err-{line.key}" class="text-xs text-destructive" role="alert"
                >{err}</span
              >{/if}
          </div>
          {#if seeCost}
            <span
              class="flex min-h-11 w-20 items-center justify-end text-sm text-muted-foreground tabular-nums max-sm:ml-auto max-sm:w-auto"
            >
              {line.lineCost ? formatMoney(line.lineCost, currency) : '—'}
            </span>
          {/if}
          {#if !readOnly}
            <IconButton
              icon="trash"
              label="Remove {line.name}"
              onclick={() => {
                lines.splice(i, 1);
                onChange?.();
              }}
            />
          {/if}
        </li>
      {/each}
    </ul>
  {:else if emptyText}
    <p class="text-sm text-muted-foreground">{emptyText}</p>
  {/if}
  {#if !readOnly}
    <Field.Root class="max-w-sm">
      <Field.Label class="sr-only">Add an ingredient to {label}</Field.Label>
      <Combobox
        {options}
        bind:value={pick}
        placeholder="Add ingredient"
        emptyText={candidates.isError
          ? 'Couldn’t search ingredients. Type again to retry.'
          : candidates.isPending
            ? 'Searching…'
            : 'No ingredients match'}
        onSearch={(q) => (query = q.trim())}
        onValueChange={(v) => v && add(v)}
      />
    </Field.Root>
  {/if}
</div>
