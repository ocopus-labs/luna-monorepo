<script lang="ts">
  import type { OptionDraft } from '@ocopus/validation';
  import { absoluteFromSizes, sizesFromAbsolute } from '@ocopus/client-core';
  import { Field, Switch } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { SvelteMap } from 'svelte/reactivity';
  import { untrack } from 'svelte';
  import OptionListEditor from './OptionListEditor.svelte';
  import { rowKey } from './row-key';

  /**
   * An item's sizes (CQ-1). The API stores each size as an extra on top of
   * the item's price, one of them at 0. With "Price for each size" on (the
   * default for food businesses) the owner types what each size costs
   * (Half 230, Full 380) and the draft is rewritten as it would be stored:
   * the item's price = the cheapest size, each extra = the difference
   * (`sizesFromAbsolute`). Off, the list takes extras as before.
   *
   * The draft stays in the stored shape either way, so the save path, the
   * edit diff and validation don't change, and opening an item shows each
   * size's full price (`absoluteFromSizes`) without touching the draft.
   */
  interface Props {
    /** The item's price (the base the extras add to). */
    price: string;
    sizes: OptionDraft[];
    currency: string;
    /** On: a full price per size. Off: an extra per size. */
    eachSize: boolean;
    onEachSizeChange: (on: boolean) => void;
    errors?: Record<string, string>;
    disabled?: boolean;
  }

  let {
    price = $bindable(),
    sizes = $bindable(),
    currency,
    eachSize,
    onEachSizeChange,
    errors = {},
    disabled = false,
  }: Props = $props();

  /** What the owner typed per row (kept as typed: "230", "12."), by row key. */
  const typed = new SvelteMap<string, string>();

  function fullPrice(option: OptionDraft): string {
    const typedText = typed.get(rowKey(option));
    if (typedText !== undefined) return typedText;
    return absoluteFromSizes(price, [option.price], currency)?.[0] ?? '';
  }

  /** Rewrite the draft from the full prices shown; a price not valid yet is kept for its error. */
  function store() {
    const shown = sizes.map(fullPrice);
    const split = sizesFromAbsolute(shown, currency);
    if (split) {
      price = split.base;
      sizes.forEach((option, i) => (option.price = split.extras[i]!));
      return;
    }
    sizes.forEach((option, i) => {
      if (!sizesFromAbsolute([shown[i]!], currency)) option.price = shown[i]!;
    });
  }

  const priceField = {
    get: fullPrice,
    set(option: OptionDraft, value: string) {
      typed.set(rowKey(option), value);
      store();
    },
  };

  // Removing the size at the base leaves every other size an extra: the
  // cheapest left becomes the base. Only on a removal, so opening an item
  // never rewrites (or dirties) its draft.
  let count = untrack(() => sizes.length);
  $effect(() => {
    const now = sizes.length;
    if (eachSize && now < count) untrack(store);
    count = now;
  });

  function setEachSize(on: boolean) {
    typed.clear();
    onEachSizeChange(on);
  }
</script>

<div class="flex flex-col gap-3">
  <Field.Root orientation="horizontal" class="items-start">
    <Switch bind:checked={() => eachSize, setEachSize} {disabled} />
    <div class="flex flex-col gap-1">
      <Field.Label>{m.catalog_size_price_each()}</Field.Label>
      <Field.Description>{m.catalog_size_price_each_desc()}</Field.Description>
    </div>
  </Field.Root>
  <OptionListEditor
    label={m.catalog_sizes()}
    bind:options={sizes}
    {currency}
    pickOne
    {errors}
    {disabled}
    addLabel={m.catalog_add_size()}
    example={m.catalog_example_full()}
    priceLabel={eachSize ? m.catalog_price() : undefined}
    priceField={eachSize ? priceField : undefined}
  />
</div>
