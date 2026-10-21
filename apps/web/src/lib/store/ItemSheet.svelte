<script lang="ts">
  import { Badge, Button, Icon, Img, QuantityStepper, Sheet, cn } from '@ocopus/ui';
  import {
    defaultSelection,
    displayUnitPrice,
    lineFromSelection,
    selectionProblems,
    type MenuItem,
    type Selection,
    type StoreCartLine,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cloudImage } from '$lib/media/image';
  import { menuMoney as money } from './customer.svelte';
  import ItemChoices from './ItemChoices.svelte';
  import { itemDescription, itemName } from './menu-text';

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
    /** The dish's own page (CX2): "Open full page" to share or read it in full. */
    fullHref?: (item: MenuItem) => string;
  }

  let { item, open = $bindable(false), currency, onAdd, fullHref }: Props = $props();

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
          {#if fullHref}
            <Button
              href={fullHref(item)}
              variant="link"
              size="sm"
              class="mt-1 -ml-0.5 h-11 gap-1 px-0 text-muted-foreground hover:text-foreground"
              data-testid="item-full-page"
            >
              {m.store_item_open_page()}
              <Icon name="arrow-right" size={16} />
            </Button>
          {/if}
        </div>

        <ItemChoices
          {item}
          {currency}
          {problems}
          {showProblems}
          bind:selection
          bind:removals
          bind:note
        />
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
