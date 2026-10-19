<script lang="ts">
  import {
    Badge,
    Button,
    Icon,
    Checkbox,
    Field,
    Img,
    QuantityStepper,
    RadioGroup,
    Sheet,
    Textarea,
    cn,
  } from '@ocopus/ui';
  import {
    defaultSelection,
    displayUnitPrice,
    groupRule,
    lineFromSelection,
    selectionProblems,
    toggleChoice,
    type MenuItem,
    type Selection,
    type StoreCartLine,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cloudImage } from '$lib/media/image';
  import { menuMoney as money } from './customer.svelte';
  import { groupName, itemDescription, itemName, optionName } from './menu-text';

  /**
   * The item sheet (brief §3.1): options by group with their rule, removals,
   * a note, quantity, and "Add · ₹420". The price on the button is display
   * only; the cart total comes from the server quote. A required group left
   * empty doesn't disable the button: tapping it scrolls to the group.
   */
  interface Props {
    item: MenuItem | null;
    open: boolean;
    currency: string;
    onAdd: (line: Omit<StoreCartLine, 'key'>) => void;
  }

  let { item, open = $bindable(false), currency, onAdd }: Props = $props();

  let selection = $state<Selection>({});
  let removals = $state<string[]>([]);
  let note = $state('');
  let quantity = $state(1);
  let showProblems = $state(false);
  let body = $state<HTMLElement | null>(null);

  $effect(() => {
    if (open && item) {
      selection = defaultSelection(item);
      removals = [];
      note = '';
      quantity = 1;
      showProblems = false;
    }
  });

  const problems = $derived(item ? selectionProblems(item, selection) : {});
  const line = $derived(
    item ? lineFromSelection(item, selection, { quantity, removals, note }) : null,
  );
  const unit = $derived(line ? displayUnitPrice(line) : 0);
  // The guest's language (i18n PR 4); the line keeps the stored names.
  const name = $derived(item ? itemName(item, i18n.locale) : '');
  const description = $derived(item ? itemDescription(item, i18n.locale) : '');

  function add() {
    if (!item || !line) return;
    const first = Object.keys(problems)[0];
    if (first) {
      showProblems = true;
      body?.querySelector(`[data-group="${CSS.escape(first)}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      return;
    }
    onAdd(line);
    open = false;
  }

  const priceDelta = (p: number) => (p > 0 ? `+${money(p, currency)}` : '');
</script>

<Sheet.Root bind:open>
  <Sheet.Content
    side="bottom"
    class="flex h-[94dvh] max-h-[94dvh] flex-col gap-0 rounded-t-[1.75rem] p-0 md:inset-x-auto md:bottom-6 md:left-1/2 md:h-auto md:max-h-[88dvh] md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-2xl md:border"
  >
    {#if item}
      <div class="absolute inset-x-0 top-2 z-10 flex justify-center" aria-hidden="true">
        <span class="h-1.5 w-10 rounded-full bg-foreground/15"></span>
      </div>
      <div bind:this={body} class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {#if item.image}
          <div class="flex justify-center rounded-t-[inherit] bg-muted px-6 pt-8 pb-6">
            <Img
              image={cloudImage(item.image, 'hero')}
              loading="eager"
              class="aspect-square w-[min(17rem,68vw)] rounded-full bg-background object-cover shadow-md"
            />
          </div>
        {/if}
        <div class={cn('px-5 pb-2', item.image ? 'pt-5' : 'pt-9')}>
          <Sheet.Title
            class="font-heading text-[1.375rem] leading-7 font-semibold tracking-[-0.01em] text-pretty"
          >
            {name}
          </Sheet.Title>
          <p class="mt-1 text-base font-medium text-muted-foreground tabular-nums">
            {money(item.price, currency)}
          </p>
          <ul class="mt-3 flex flex-wrap gap-2" aria-label={m.store_item_about()}>
            {#if item.veg !== null}
              <li>
                <Badge tone="neutral" class="h-8 gap-1.5 rounded-full px-3 text-sm">
                  <VegMark veg={item.veg} />{item.veg ? m.store_item_veg() : m.store_item_non_veg()}
                </Badge>
              </li>
            {/if}
            {#each item.tags.slice(0, 3) as tag (tag)}
              <li>
                <Badge tone="neutral" class="h-8 gap-1.5 rounded-full px-3 text-sm capitalize">
                  <Icon
                    name={/spic|hot/i.test(tag)
                      ? 'warning'
                      : /best|popular|chef/i.test(tag)
                        ? 'favourite'
                        : 'tag'}
                    variant="duotone"
                    size={16}
                    class="text-primary"
                  />{tag}
                </Badge>
              </li>
            {/each}
          </ul>
          {#if description}
            <Sheet.Description class="mt-2 text-sm leading-6 text-muted-foreground">
              {description}
            </Sheet.Description>
          {:else}
            <Sheet.Description class="sr-only">{m.store_item_choose_options({ name })}</Sheet.Description>
          {/if}
        </div>

        {#each item.groups as group (group.id)}
          {@const picked = selection[group.id] ?? []}
          {@const problem = showProblems ? problems[group.id] : undefined}
          <section
            class="border-t border-border px-5 py-4"
            data-group={group.id}
            aria-labelledby={`g-${group.id}`}
          >
            <div class="flex items-baseline justify-between gap-3">
              <h3 id={`g-${group.id}`} class="text-base font-semibold">
                {groupName(group, i18n.locale)}
              </h3>
              <Badge
                tone={problem
                  ? 'destructive'
                  : group.min > 0 && !problems[group.id]
                    ? 'success'
                    : 'neutral'}
              >
                {problem ?? groupRule(group)}
              </Badge>
            </div>
            {#if group.max === 1}
              <RadioGroup
                class="mt-2"
                aria-labelledby={`g-${group.id}`}
                value={picked[0] ?? ''}
                options={group.options.map((o) => ({
                  value: o.id,
                  label: optionName(o, i18n.locale),
                  disabled: !o.isAvailable,
                  description: o.isAvailable ? undefined : m.store_item_sold_out(),
                }))}
                onValueChange={(v) => (selection = { ...selection, [group.id]: [v] })}
              >
                {#snippet trailing(option)}
                  {@const o = group.options.find((x) => x.id === option.value)}
                  <span class="text-sm text-muted-foreground tabular-nums">
                    {o ? priceDelta(o.price) : ''}
                  </span>
                {/snippet}
              </RadioGroup>
            {:else}
              <ul class="mt-2 flex flex-col">
                {#each group.options as o (o.id)}
                  {@const on = picked.includes(o.id)}
                  <li>
                    <Field.Root
                      class={cn(
                        'flex min-h-12 flex-row items-center gap-3 py-1',
                        !o.isAvailable && 'opacity-60',
                      )}
                      disabled={!o.isAvailable || (!on && picked.length >= group.max)}
                    >
                      <Checkbox
                        checked={on}
                        onCheckedChange={() => (selection = toggleChoice(group, selection, o.id))}
                      />
                      <Field.Label class="flex-1 cursor-pointer text-sm font-medium">
                        {optionName(o, i18n.locale)}{#if !o.isAvailable}<span
                            class="ml-1 text-muted-foreground">{m.store_item_option_sold_out()}</span
                          >{/if}
                      </Field.Label>
                      <span class="text-sm text-muted-foreground tabular-nums"
                        >{priceDelta(o.price)}</span
                      >
                    </Field.Root>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/each}

        {#if item.removals.length > 0}
          <section class="border-t border-border px-5 py-4" aria-labelledby="g-removals">
            <h3 id="g-removals" class="text-base font-semibold">{m.store_item_leave_out()}</h3>
            <ul class="mt-2 flex flex-col">
              {#each item.removals as r (r)}
                <li>
                  <Field.Root class="flex min-h-12 flex-row items-center gap-3 py-1">
                    <Checkbox
                      checked={removals.includes(r)}
                      onCheckedChange={(c) =>
                        (removals = c ? [...removals, r] : removals.filter((x) => x !== r))}
                    />
                    <Field.Label class="flex-1 cursor-pointer text-sm font-medium">
                      {m.store_line_without({ item: r })}
                    </Field.Label>
                  </Field.Root>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <section class="border-t border-border px-5 py-4">
          <Field.Root>
            <Field.Label class="text-base font-semibold">{m.store_item_note_label()}</Field.Label>
            <Textarea
              bind:value={note}
              rows={2}
              maxlength={200}
              placeholder={m.store_item_note_placeholder()}
              class="mt-2 text-base"
            />
          </Field.Root>
        </section>
      </div>

      <div
        class="flex items-center gap-3 border-t border-border bg-background px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <QuantityStepper
          value={quantity}
          label={m.store_line_quantity({ name })}
          min={1}
          max={50}
          size="touch"
          class="rounded-full bg-muted"
          onValueChange={(v) => (quantity = v)}
        />
        <Button
          size="touch"
          class="h-14 flex-1 justify-between rounded-full bg-foreground px-6 font-semibold text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
          onclick={add}
        >
          <span>{m.store_item_add_to_cart()}</span>
          <span class="tabular-nums">{money(unit * quantity, currency)}</span>
        </Button>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
