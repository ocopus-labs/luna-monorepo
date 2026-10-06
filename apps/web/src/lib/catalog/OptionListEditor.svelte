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
    <div
      class="hidden grid-cols-[2.75rem_minmax(0,1fr)_8.5rem_5.5rem_2.75rem] gap-2 text-xs font-medium text-muted-foreground sm:grid"
      aria-hidden="true"
    >
      <span></span><span>Name</span><span>Extra price</span><span
        >{pickOne ? 'Default' : ''}</span
      ><span></span>
    </div>
    <ReorderList
      items={options}
      key={rowKey}
      label={(o) => o.name || 'new option'}
      onReorder={(next) => (options = next)}
      listLabel={label}
      {disabled}
      class="divide-y-0"
    >
      {#snippet row({ item, index, handle })}
        {@const nameError = errors[`${index}.name`]}
        {@const priceError = errors[`${index}.price`]}
        <div
          class="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-start gap-x-2 gap-y-2 py-1.5 sm:grid-cols-[2.75rem_minmax(0,1fr)_8.5rem_5.5rem_2.75rem]"
        >
          <div class="pt-0">{@render handle()}</div>
          <Field.Root invalid={!!nameError} class="min-w-0 gap-1">
            <Field.Label class="sr-only">{label} {index + 1} name</Field.Label>
            <Input bind:value={item.name} placeholder={example} maxlength={100} {disabled} />
            {#if nameError}<Field.Error>{nameError}</Field.Error>{/if}
          </Field.Root>
          <div class="row-start-2 col-start-2 sm:col-start-auto sm:row-start-auto">
            <Field.Root invalid={!!priceError} class="gap-1">
              <Field.Label class="sr-only">{label} {index + 1} extra price</Field.Label>
              <MoneyInput bind:value={item.price} {currency} {disabled} />
              {#if priceError}<Field.Error>{priceError}</Field.Error>{/if}
            </Field.Root>
          </div>
          <div
            class="row-start-3 col-start-2 flex h-11 items-center sm:col-start-auto sm:row-start-auto"
          >
            {#if pickOne}
              <Field.Root orientation="horizontal" class="items-center gap-2">
                <Checkbox
                  checked={item.isDefault}
                  onCheckedChange={(on) => setDefault(index, on)}
                  {disabled}
                />
                <Field.Label class="text-sm font-normal text-muted-foreground sm:sr-only"
                  >Default {label.toLowerCase()}<span class="sr-only">: {item.name}</span
                  ></Field.Label
                >
              </Field.Root>
            {/if}
          </div>
          <div class="col-start-3 row-start-1 sm:col-start-auto">
            <IconButton
              icon="trash"
              label="Remove {item.name || `option ${index + 1}`}"
              onclick={() => remove(index)}
              {disabled}
            />
          </div>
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
