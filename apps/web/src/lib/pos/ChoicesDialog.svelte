<script lang="ts">
  import {
    choiceErrors,
    defaultChoices,
    formatMoney,
    fromMinorUnits,
    groupRuleText,
    toggleAddOn,
    toggleGroupOption,
    toggleRemoval,
    unitMenuPriceMinor,
    MAX_NOTES_LENGTH,
    type LineChoices,
    type PosItem,
    type PosOption,
  } from '@ocopus/client-core';
  import {
    Button,
    Dialog,
    Field,
    Icon,
    QuantityStepper,
    RadioGroup,
    Textarea,
    cn,
  } from '@ocopus/ui';
  import VegMark from '$lib/catalog/VegMark.svelte';

  /**
   * The modifier picker (PRD 03 §5.3, POS-FR-10): sizes, spice level, the
   * item's own add-ons, every linked group with its rule stated in words
   * ("Pick 1–2"), "No …" removals and a kitchen note. The same rules the
   * server enforces are checked here, so Add stays disabled until a required
   * group has its picks, and a full group refuses an extra option rather
   * than silently swapping one out. Prices are the menu's, labelled as such;
   * the bill total comes from the quote.
   */
  interface Props {
    item: PosItem | null;
    currency: string;
    /** Editing an existing line: start from its picks and say "Update". */
    initial?: LineChoices | null;
    initialQuantity?: number;
    onSubmit: (choices: LineChoices, quantity: number) => void;
    onClose: () => void;
  }

  let { item, currency, initial = null, initialQuantity = 1, onSubmit, onClose }: Props = $props();

  // Seeded from props when the dialog opens for an item; edits are local
  // until Add (a writable $derived, never an $effect copying state).
  let choices = $derived<LineChoices | null>(item ? (initial ?? defaultChoices(item)) : null);
  let quantity = $derived(item ? initialQuantity : 1);
  let tried = $state(false);

  const errors = $derived(item && choices ? choiceErrors(item, choices) : {});
  const valid = $derived(Object.keys(errors).length === 0);
  const unit = $derived(item && choices ? unitMenuPriceMinor(item, choices) : 0n);
  const money = (minor: bigint) => formatMoney(fromMinorUnits(minor, currency), currency);
  const plus = (o: PosOption) =>
    !o.isAvailable
      ? 'Not available today'
      : o.priceMinor > 0n
        ? `+${money(o.priceMinor)}`
        : 'No extra charge';

  function submit() {
    tried = true;
    if (!choices || !valid) {
      // Move to the first section that needs attention.
      queueMicrotask(() =>
        document
          .querySelector<HTMLElement>('[data-choice-error]')
          ?.scrollIntoView({ block: 'center' }),
      );
      return;
    }
    onSubmit(choices, quantity);
    tried = false;
  }

  function close(open: boolean) {
    if (!open) {
      tried = false;
      onClose();
    }
  }
</script>

{#snippet section(title: string, key: string, rule: string | null, body: import('svelte').Snippet)}
  {@const error = tried ? errors[key] : undefined}
  <fieldset
    class="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0"
    aria-describedby={error ? `${key}-error` : undefined}
  >
    <legend class="flex w-full items-baseline justify-between gap-3">
      <span class="text-sm font-semibold text-foreground">{title}</span>
      {#if rule}
        <span
          class={cn('text-xs', error ? 'font-medium text-destructive' : 'text-muted-foreground')}
          >{rule}</span
        >
      {/if}
    </legend>
    {@render body()}
    {#if error}
      <p id="{key}-error" class="text-sm text-destructive" data-choice-error>{error}</p>
    {/if}
  </fieldset>
{/snippet}

{#snippet toggles(
  options: readonly PosOption[],
  selected: readonly string[],
  onToggle: (id: string) => void,
  full: boolean,
)}
  <div class="flex flex-wrap gap-2">
    {#each options as o (o.id)}
      {@const on = selected.includes(o.id)}
      <Button
        variant="outline"
        size="touch"
        aria-pressed={on}
        disabled={!on && (full || !o.isAvailable)}
        class={cn(
          'h-auto min-h-12 flex-col items-start gap-0 px-3.5 py-2 text-left',
          on && 'border-primary bg-accent text-accent-foreground hover:bg-accent',
        )}
        onclick={() => onToggle(o.id)}
      >
        <span class="flex items-center gap-1.5 text-sm font-medium">
          {#if on}<Icon name="check" class="size-4" />{/if}{o.name}
        </span>
        <span class="text-xs font-normal text-muted-foreground tabular-nums">{plus(o)}</span>
      </Button>
    {/each}
  </div>
{/snippet}

<Dialog.Root open={item !== null} onOpenChange={close}>
  <Dialog.Content class="max-w-xl gap-0 p-0" closeLabel="Close without adding">
    {#if item && choices}
      <Dialog.Header class="gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Dialog.Title class="flex items-center gap-2">
          <VegMark veg={item.isVegetarian} />
          {item.name}
        </Dialog.Title>
        <Dialog.Description>
          {money(item.priceMinor)}{item.description ? ` · ${item.description}` : ''}
        </Dialog.Description>
      </Dialog.Header>

      <form
        class="flex max-h-[min(36rem,calc(100dvh-14rem))] flex-col gap-4 overflow-y-auto px-6 py-5"
        onsubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        id="pos-choices"
      >
        {#if item.sizes.length > 0}
          {#snippet sizes()}
            <RadioGroup
              aria-label="Size"
              variant="card"
              columns={2}
              value={choices!.sizeId ?? ''}
              onValueChange={(v) => (choices = { ...choices!, sizeId: v })}
              options={item!.sizes.map((o) => ({
                value: o.id,
                label: o.name,
                description: plus(o),
                disabled: !o.isAvailable,
              }))}
            />
          {/snippet}
          {@render section('Size', 'size', 'Pick 1', sizes)}
        {/if}

        {#if item.spiceLevels.length > 0}
          {#snippet spice()}
            <RadioGroup
              aria-label="Spice level"
              variant="card"
              columns={2}
              value={choices!.spiceLevelId ?? ''}
              onValueChange={(v) => (choices = { ...choices!, spiceLevelId: v })}
              options={item!.spiceLevels.map((o) => ({
                value: o.id,
                label: o.name,
                description: plus(o),
                disabled: !o.isAvailable,
              }))}
            />
          {/snippet}
          {@render section('Spice level', 'spice', 'Optional', spice)}
        {/if}

        {#each item.groups as group (group.id)}
          {@const picked = choices.groups[group.id] ?? []}
          {#snippet groupBody()}
            {#if group.max === 1}
              <RadioGroup
                aria-label={group.name}
                variant="card"
                columns={2}
                value={picked[0] ?? ''}
                onValueChange={(v) =>
                  (choices = toggleGroupOption(
                    { ...choices!, groups: { ...choices!.groups, [group.id]: [] } },
                    group,
                    v,
                  ))}
                options={group.options.map((o) => ({
                  value: o.id,
                  label: o.name,
                  description: plus(o),
                  disabled: !o.isAvailable,
                disabled: !o.isAvailable,
                }))}
              />
            {:else}
              {@render toggles(
                group.options,
                picked,
                (id) => (choices = toggleGroupOption(choices!, group, id)),
                picked.length >= group.max,
              )}
            {/if}
          {/snippet}
          {@render section(
            group.name,
            `group:${group.id}`,
            `${groupRuleText(group)}${group.min > 0 ? ' · Required' : ''}`,
            groupBody,
          )}
        {/each}

        {#if item.addOns.length > 0}
          {#snippet addOns()}
            {@render toggles(
              item!.addOns,
              choices!.addOnIds,
              (id) => (choices = toggleAddOn(choices!, item!, id)),
              false,
            )}
          {/snippet}
          {@render section('Add-ons', 'addons', 'Optional', addOns)}
        {/if}

        {#if item.removals.length > 0}
          {#snippet removals()}
            <div class="flex flex-wrap gap-2">
              {#each item!.removals as r (r)}
                {@const on = choices!.removals.includes(r)}
                <Button
                  variant="outline"
                  size="touch"
                  aria-pressed={on}
                  class={cn(
                    on && 'border-primary bg-accent text-accent-foreground hover:bg-accent',
                  )}
                  onclick={() => (choices = toggleRemoval(choices!, item!, r))}
                >
                  {#if on}<Icon name="check" class="size-4" />{/if}No {r}
                </Button>
              {/each}
            </div>
          {/snippet}
          {@render section('Leave out', 'removals', null, removals)}
        {/if}

        <div class="border-t pt-4 first:border-t-0 first:pt-0">
          <Field.Root invalid={tried && !!errors.notes}>
            <Field.Label>Note for the kitchen</Field.Label>
            <Textarea
              rows={2}
              maxlength={MAX_NOTES_LENGTH}
              placeholder="Less oil, extra crisp…"
              value={choices.notes}
              oninput={(e) => (choices = { ...choices!, notes: e.currentTarget.value })}
            />
            {#if tried && errors.notes}<Field.Error message={errors.notes} />{/if}
          </Field.Root>
        </div>
      </form>

      <div class="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4">
        <QuantityStepper
          value={quantity}
          label={item.name}
          size="touch"
          onValueChange={(v) => (quantity = v)}
        />
        <Button
          type="submit"
          form="pos-choices"
          size="touch"
          class="min-w-44"
          aria-disabled={tried && !valid ? true : undefined}
        >
          {initial ? 'Update' : 'Add'} · {money(unit * BigInt(quantity))}
        </Button>
      </div>
      {#if !valid && tried}
        <p class="sr-only" role="alert">{Object.values(errors)[0]}</p>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
