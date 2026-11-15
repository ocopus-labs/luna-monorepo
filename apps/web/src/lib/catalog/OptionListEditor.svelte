<script lang="ts">
  import type { OptionDraft } from '@ocopus/validation';
  import { Button, Checkbox, Field, IconButton, Input, MoneyInput, ReorderList } from '@ocopus/ui';
  import { rowKey } from './row-key';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One list of options (sizes, add-ons, a modifier group's choices): name,
   * price and, for pick-one lists, a default. Rows reorder by drag or
   * keyboard; an existing option keeps its id through every edit and a new
   * one is sent without an id, so the server assigns it (CAT-FR-15/16). The
   * client never makes up option ids.
   */
  interface Props {
    /** Accessible name of the list ("Sizes"). */
    label: string;
    options: OptionDraft[];
    currency: string;
    /** Pick-one lists (sizes, spice levels) may mark one default. */
    pickOne?: boolean;
    /** Field errors keyed by `index.field` (`'0.price'`) and `''` for the list. */
    errors?: Record<string, string>;
    disabled?: boolean;
    addLabel?: string;
    /** Placeholder for a new row's name. */
    example?: string;
    /** The price column's heading; the extra over the item's price by default. */
    priceLabel?: string;
    /**
     * CQ-1 "Price for each size": show and take a price other than the
     * option's stored extra (`SizesEditor`). Absent = the field is `price`.
     */
    priceField?: {
      get: (option: OptionDraft) => string;
      set: (option: OptionDraft, value: string) => void;
    };
  }

  let {
    label,
    options = $bindable(),
    currency,
    pickOne = false,
    errors = {},
    disabled = false,
    addLabel,
    example,
    priceLabel,
    priceField,
  }: Props = $props();

  const priceOf = (option: OptionDraft) => (priceField ? priceField.get(option) : option.price);
  function setPrice(option: OptionDraft, value: string) {
    if (priceField) priceField.set(option, value);
    else option.price = value;
  }

  function add() {
    options = [...options, { name: '', price: '0', isDefault: false }];
  }

  function remove(index: number) {
    options = options.filter((_, i) => i !== index);
  }

  function setDefault(index: number, on: boolean) {
    options.forEach((o, i) => {
      if (i === index) o.isDefault = on;
      else if (pickOne && on) o.isDefault = false;
    });
  }
</script>

<!-- CQ-19 (A-10): a container query, not the viewport: below 28rem of its
     own width (a phone, a narrow sheet) a row breaks in two (handle + name,
     then price, default and remove) so the name isn't squeezed to ~46 px. -->
<div class="@container flex flex-col gap-2">
  {#if options.length > 0}
    <div
      class="flex gap-2 text-xs font-medium text-muted-foreground @max-md:hidden"
      aria-hidden="true"
    >
      <span class="w-11 shrink-0"></span>
      <span class="min-w-0 flex-1">{m.common_name()}</span>
      <span class="w-32 shrink-0 sm:w-36">{priceLabel ?? m.catalog_opt_extra_price()}</span>
      {#if pickOne}<span class="w-16 shrink-0 text-center">{m.catalog_opt_default()}</span>{/if}
      <span class="w-11 shrink-0"></span>
    </div>
    <ReorderList
      items={options}
      key={rowKey}
      label={(o) => o.name || m.catalog_opt_new_option()}
      onReorder={(next) => (options = next)}
      listLabel={label}
      {disabled}
    >
      {#snippet row({ item, index, handle })}
        {@const nameError = errors[`${index}.name`]}
        {@const priceError = errors[`${index}.price`]}
        <div class="flex flex-wrap items-start gap-2 py-1.5 @md:flex-nowrap">
          <div class="w-11 shrink-0">{@render handle()}</div>
          <Field.Root
            invalid={!!nameError}
            class="min-w-0 flex-1 gap-1 @max-md:basis-[calc(100%-3.25rem)]"
          >
            <Field.Label class="sr-only"
              >{m.catalog_opt_row_name({ list: label, n: index + 1 })}</Field.Label
            >
            <Input
              bind:value={item.name}
              placeholder={example ?? m.common_name()}
              maxlength={100}
              {disabled}
            />
            {#if nameError}<Field.Error>{nameError}</Field.Error>{/if}
          </Field.Root>
          <Field.Root
            invalid={!!priceError}
            class="w-32 shrink-0 gap-1 sm:w-36 @max-md:ml-13 @max-md:flex-1"
          >
            <span class="text-xs font-medium text-muted-foreground @md:hidden" aria-hidden="true"
              >{priceLabel ?? m.catalog_opt_extra_price()}</span
            >
            <Field.Label class="sr-only"
              >{priceField
                ? m.catalog_opt_row_full_price({ list: label, n: index + 1 })
                : m.catalog_opt_row_price({ list: label, n: index + 1 })}</Field.Label
            >
            <MoneyInput
              bind:value={() => priceOf(item), (v) => setPrice(item, v)}
              {currency}
              {disabled}
            />
            {#if priceError}<Field.Error>{priceError}</Field.Error>{/if}
          </Field.Root>
          {#if pickOne}
            <Field.Root
              orientation="horizontal"
              class="h-11 w-16 shrink-0 justify-center @max-md:mt-5 @max-md:w-auto @max-md:items-center"
            >
              <Checkbox
                checked={item.isDefault}
                onCheckedChange={(on) => setDefault(index, on)}
                {disabled}
              />
              <span class="text-sm @md:hidden" aria-hidden="true">{m.catalog_opt_default()}</span>
              <Field.Label class="sr-only"
                >{m.catalog_opt_default_for({
                  name: item.name || m.catalog_opt_option_n({ n: index + 1 }),
                })}</Field.Label
              >
            </Field.Root>
          {/if}
          <IconButton
            icon="trash"
            label={m.catalog_remove_named({
              name: item.name || m.catalog_opt_option_n({ n: index + 1 }),
            })}
            onclick={() => remove(index)}
            class="shrink-0 @max-md:mt-5"
            {disabled}
          />
        </div>
      {/snippet}
    </ReorderList>
  {/if}
  {#if errors['']}<p class="text-sm text-destructive" role="alert">{errors['']}</p>{/if}
  {#if !disabled}
    <div>
      <Button variant="ghost" size="sm" class="-ml-2" onclick={add}>
        {addLabel ?? m.catalog_add_option()}
      </Button>
    </div>
  {/if}
</div>
