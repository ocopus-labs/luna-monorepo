<script lang="ts">
  import {
    defaultChoices,
    inlineGroups,
    unitMenuPriceMinor,
    type LineChoices,
    type PosItem,
  } from '@ocopus/client-core';
  import { Button, Img, OptionGroup, QuantityStepper } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { cloudImage } from '$lib/media/image';
  import { onMount } from 'svelte';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { money } from './money';

  /**
   * A simple item chosen on the tile itself (pos-redesign-brief §5.3, U01):
   * its short single-pick choices as round buttons, a quantity and Add.
   * Required choices start on the menu's default (else the first option);
   * optional ones start empty. Enter adds; Esc or a tap outside closes it
   * without adding.
   */
  interface Props {
    item: PosItem;
    currency: string;
    image: string | null;
    onAdd: (choices: LineChoices, quantity: number) => void;
    onClose: () => void;
  }

  let { item, currency, image, onAdd, onClose }: Props = $props();
  const groups = $derived(inlineGroups(item) ?? []);

  function initial(): LineChoices {
    const base = defaultChoices(item);
    const first = (opts: readonly { id: string; isAvailable: boolean }[]) =>
      opts.find((o) => o.isAvailable)?.id ?? null;
    let c = base;
    for (const g of groups) {
      if (!g.required) continue;
      if (g.key === 'size' && !c.sizeId) c = { ...c, sizeId: first(g.options) };
      if (g.key.startsWith('group:')) {
        const id = g.key.slice(6);
        if (!(c.groups[id] ?? []).length) {
          const pick = first(g.options);
          c = { ...c, groups: { ...c.groups, [id]: pick ? [pick] : [] } };
        }
      }
    }
    return c;
  }

  let choices = $state(initial());
  let quantity = $state(1);
  let root = $state<HTMLElement | null>(null);
  const unit = $derived(unitMenuPriceMinor(item, choices));

  function valueOf(key: string): string {
    if (key === 'size') return choices.sizeId ?? '';
    if (key === 'spice') return choices.spiceLevelId ?? '';
    return choices.groups[key.slice(6)]?.[0] ?? '';
  }

  function set(key: string, v: string) {
    if (key === 'size') choices = { ...choices, sizeId: v };
    else if (key === 'spice') choices = { ...choices, spiceLevelId: v };
    else choices = { ...choices, groups: { ...choices.groups, [key.slice(6)]: [v] } };
  }

  const complete = $derived(groups.every((g) => !g.required || valueOf(g.key) !== ''));

  onMount(() => {
    root?.querySelector<HTMLElement>('[role="radio"]')?.focus();
    const outside = (e: PointerEvent) => {
      if (root && !root.contains(e.target as Node)) onClose();
    };
    // Next tick, so the tap that opened the tile doesn't close it.
    const t = setTimeout(() => document.addEventListener('pointerdown', outside), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', outside);
    };
  });

  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Enter' && complete) {
      event.preventDefault();
      event.stopPropagation();
      onAdd(choices, quantity);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={root}
  role="group"
  aria-label={m.pos_tile_choose_add({ item: item.name })}
  tabindex="-1"
  onkeydown={keys}
  class="flex h-full animate-rise flex-col gap-3 rounded-2xl border border-primary bg-card p-3 shadow-sm ring-1 ring-primary"
>
  <div class="flex items-start gap-3">
    <Img
      image={cloudImage(image, 'tile')}
      loading="eager"
      class="h-16 w-20 shrink-0 rounded-lg object-cover"
    />
    <div class="flex min-w-0 flex-col gap-0.5">
      <p class="flex items-center gap-1.5 text-[0.9375rem] leading-5 font-semibold text-foreground">
        <VegMark veg={item.isVegetarian} />
        <span class="truncate">{item.name}</span>
      </p>
      <p class="text-sm text-muted-foreground tabular-nums">
        {m.pos_tile_each_price({ price: money(unit, currency) })}
      </p>
    </div>
  </div>
  <div class="flex flex-wrap gap-x-5 gap-y-3">
    {#each groups as g (g.key)}
      <div class="flex flex-col gap-1.5">
        <span class="text-xs text-muted-foreground" id="inline-{item.id}-{g.key}"
          >{g.key === 'size'
            ? m.pos_mod_size()
            : g.key === 'spice'
              ? m.pos_tile_spice()
              : g.label}</span
        >
        <OptionGroup
          mode="single"
          size="round"
          aria-labelledby="inline-{item.id}-{g.key}"
          value={valueOf(g.key)}
          onChange={(v) => set(g.key, v)}
          options={g.options.map((o) => ({
            value: o.id,
            label: o.name,
            disabled: !o.isAvailable,
          }))}
        />
      </div>
    {/each}
  </div>
  <div class="mt-auto flex items-center justify-between gap-2">
    <QuantityStepper
      value={quantity}
      label={item.name}
      size="compact"
      onValueChange={(v) => (quantity = v)}
    />
    <Button
      disabled={!complete}
      onclick={() => onAdd(choices, quantity)}
      class="h-12 flex-1 tabular-nums"
    >
      {m.pos_tile_add({ amount: money(unit * BigInt(quantity), currency) })}
    </Button>
  </div>
</div>
