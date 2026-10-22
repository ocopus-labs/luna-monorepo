<script lang="ts">
  import { Button, Dialog } from '@ocopus/ui';
  import type { MenuItem, ReorderDiff } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { itemName } from './menu-text';
  import { menuMoney } from './customer.svelte';

  /**
   * "Order again" when something changed (CX4, plan §4.15): before anything
   * goes in the cart, the guest sees the dishes whose price changed (was →
   * now, both from the server), the ones that come back without their old
   * options, and what can't be ordered now. "Add to cart" puts in what can
   * be; the cart's quote prices it. A drawer on phones (Dialog).
   */
  interface Props {
    open: boolean;
    diff: ReorderDiff | null;
    businessName: string;
    currency: string;
    onConfirm: () => void;
  }

  let { open = $bindable(false), diff, businessName, currency, onConfirm }: Props = $props();

  const items = $derived(new Map((diff?.add ?? []).map((a) => [a.item.id, a.item] as const)));
  const nameOf = (id: string, fallback: string) => {
    const item: MenuItem | undefined = items.get(id);
    return item ? itemName(item, i18n.locale) : fallback;
  };
  const count = $derived(diff?.add.length ?? 0);
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md" data-testid="reorder-diff">
    <Dialog.Header>
      <Dialog.Title>{m.store_reorder_changed_title()}</Dialog.Title>
      <Dialog.Description>{m.store_reorder_changed_body({ name: businessName })}</Dialog.Description>
    </Dialog.Header>

    {#if diff}
      <div class="flex max-h-[55dvh] flex-col gap-5 overflow-y-auto text-[0.9375rem]">
        {#if diff.priceChanges.length > 0}
          <section aria-labelledby="reorder-prices">
            <h3 id="reorder-prices" class="text-sm font-semibold">{m.store_reorder_prices_heading()}</h3>
            <ul class="mt-1 divide-y divide-border" data-testid="reorder-price-changes">
              {#each diff.priceChanges as c (c.menuItemId)}
                {@const name = nameOf(c.menuItemId, c.name)}
                <li class="flex items-baseline justify-between gap-4 py-2.5">
                  <span class="min-w-0">
                    <span class="tabular-nums">{c.quantity} ×</span>
                    {name}
                  </span>
                  <span class="shrink-0 tabular-nums">
                    <span class="sr-only">
                      {m.store_reorder_price_was_now({
                        from: menuMoney(c.from, currency),
                        to: menuMoney(c.to, currency),
                      })}
                    </span>
                    <span aria-hidden="true">
                      <s class="text-muted-foreground">{menuMoney(c.from, currency)}</s>
                      <span class="ml-1.5 font-medium">{menuMoney(c.to, currency)}</span>
                    </span>
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if diff.optionsChanged.length > 0}
          <section aria-labelledby="reorder-options">
            <h3 id="reorder-options" class="text-sm font-semibold">{m.store_reorder_options_heading()}</h3>
            <p class="mt-0.5 text-sm text-muted-foreground">{m.store_reorder_options_body()}</p>
            <ul class="mt-1 divide-y divide-border">
              {#each diff.optionsChanged as o (o.menuItemId)}
                <li class="py-2.5">{nameOf(o.menuItemId, o.name)}</li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if diff.unavailable.length > 0}
          <section aria-labelledby="reorder-unavailable">
            <h3 id="reorder-unavailable" class="text-sm font-semibold">{m.store_reorder_unavailable_heading()}</h3>
            <ul class="mt-1 divide-y divide-border" data-testid="reorder-unavailable">
              {#each diff.unavailable as u, i (i)}
                <li class="flex items-baseline justify-between gap-4 py-2.5">
                  <span class="min-w-0 text-muted-foreground line-through">{u.name}</span>
                  <span class="shrink-0 text-sm text-muted-foreground">
                    {u.reason === 'unavailable' ? m.store_reorder_reason_unavailable() : m.store_reorder_reason_removed()}
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <p class="text-sm text-muted-foreground">{m.store_reorder_prices_note()}</p>
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>
        {count > 0 ? m.store_reorder_not_now() : m.common_close()}
      </Button>
      {#if count > 0}
        <Button onclick={onConfirm} data-testid="reorder-confirm">{m.store_reorder_add({ count })}</Button>
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
