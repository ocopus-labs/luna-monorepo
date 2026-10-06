<script lang="ts">
  import type { OptionDraft } from '@ocopus/validation';
  import { Button, Checkbox, Field, IconButton, Input, MoneyInput, ReorderList } from '@ocopus/ui';
  import { rowKey } from './row-key';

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
  }

  let {
    label,
    options = $bindable(),
    currency,
    pickOne = false,
    errors = {},
    disabled = false,
    addLabel = 'Add option',
    example = 'Name',
  }: Props = $props();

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

<div class="flex flex-col gap-2">
  {#if options.length > 0}
    <div class="flex gap-2 text-xs font-medium text-muted-foreground" aria-hidden="true">
      <span class="w-11 shrink-0"></span>
      <span class="min-w-0 flex-1">Name</span>
      <span class="w-32 shrink-0 sm:w-36">Extra price</span>
      {#if pickOne}<span class="w-16 shrink-0 text-center">Default</span>{/if}
      <span class="w-11 shrink-0"></span>
    </div>
    <ReorderList
      items={options}
      key={rowKey}
      label={(o) => o.name || 'new option'}
      onReorder={(next) => (options = next)}
      listLabel={label}
      {disabled}
    >
      {#snippet row({ item, index, handle })}
        {@const nameError = errors[`${index}.name`]}
        {@const priceError = errors[`${index}.price`]}
        <div class="flex items-start gap-2 py-1.5">
          <div class="w-11 shrink-0">{@render handle()}</div>
          <Field.Root invalid={!!nameError} class="min-w-0 flex-1 gap-1">
            <Field.Label class="sr-only">{label} {index + 1} name</Field.Label>
            <Input bind:value={item.name} placeholder={example} maxlength={100} {disabled} />
            {#if nameError}<Field.Error>{nameError}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={!!priceError} class="w-32 shrink-0 gap-1 sm:w-36">
            <Field.Label class="sr-only">{label} {index + 1} extra price</Field.Label>
            <MoneyInput bind:value={item.price} {currency} {disabled} />
            {#if priceError}<Field.Error>{priceError}</Field.Error>{/if}
          </Field.Root>
          {#if pickOne}
            <Field.Root orientation="horizontal" class="h-11 w-16 shrink-0 justify-center">
              <Checkbox
                checked={item.isDefault}
                onCheckedChange={(on) => setDefault(index, on)}
                {disabled}
              />
              <Field.Label class="sr-only"
                >Default: {item.name || `option ${index + 1}`}</Field.Label
              >
            </Field.Root>
          {/if}
          <IconButton
            icon="trash"
            label="Remove {item.name || `option ${index + 1}`}"
            onclick={() => remove(index)}
            class="shrink-0"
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
        {addLabel}
      </Button>
    </div>
  {/if}
</div>
