<script lang="ts">
  import { Button, QuantityStepper, cn } from '@ocopus/ui';
  import { displayUnitPrice } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cartLineName, cartLineOptions } from './menu-text';
  import type { CartState } from './cart-state.svelte';
  import { money } from './customer.svelte';

  /**
   * Cart lines (brief §3.1): name, options under it, stepper, line amount.
   * Amounts come from the quote's per-line echo; before it lands the line
   * shows the menu price in muted text. Flagged lines (sold out, removed,
   * price changed, a quote line error) say why and what to do (ONL-FR-04, -15).
   */
  interface Props {
    cart: CartState;
    currency: string;
    compact?: boolean;
  }

  let { cart, currency, compact = false }: Props = $props();

  function issueText(key: string): string | null {
    const err = cart.lineErrors[key];
    if (err) return err;
    const issue = cart.issues[key];
    if (!issue) return null;
    switch (issue.kind) {
      case 'removed':
        return m.store_line_removed();
      case 'sold-out':
        return m.store_line_sold_out();
      case 'options-changed':
        return m.store_line_options_changed();
      case 'price-changed':
        return m.store_line_price_changed({ price: money(issue.price, currency) });
    }
  }
</script>

<ul class="divide-y divide-border">
  {#each cart.cart.lines as line, index (line.key)}
    {@const issue = issueText(line.key)}
    {@const quoted = cart.quote?.lines.find((l) => l.index === index)}
    {@const name = cartLineName(line, cart.index, i18n.locale)}
    {@const options = cartLineOptions(line, cart.index, i18n.locale)}
    {@const priceChanged =
      cart.issues[line.key]?.kind === 'price-changed' && !cart.lineErrors[line.key]}
    <li class={cn('flex flex-col gap-2', compact ? 'py-3' : 'py-4')}>
      <div class="flex items-start gap-3">
        <VegMark veg={line.veg} class="mt-1" />
        <div class="min-w-0 flex-1">
          <p class="text-[0.9375rem] leading-snug font-medium text-pretty">{name}</p>
          {#if options}
            <p class="mt-0.5 text-sm leading-5 text-muted-foreground">{options}</p>
          {/if}
          {#if line.specialInstructions}
            <p class="mt-0.5 text-sm text-muted-foreground italic">“{line.specialInstructions}”</p>
          {/if}
        </div>
        <p
          class={cn(
            'shrink-0 text-[0.9375rem] font-medium tabular-nums',
            !quoted && 'text-muted-foreground',
          )}
        >
          {money(quoted ? quoted.totalPrice : displayUnitPrice(line) * line.quantity, currency)}
        </p>
      </div>
      <div class="flex items-center justify-between gap-3 pl-6">
        <QuantityStepper
          value={line.quantity}
          label={m.store_line_quantity({ name })}
          min={0}
          max={50}
          size="compact"
          onValueChange={(v) => cart.setQuantity(line.key, v)}
          onRemove={() => cart.remove(line.key)}
        />
      </div>
      {#if issue}
        <div
          class={cn(
            'ml-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 text-sm',
            priceChanged
              ? 'bg-warning-soft text-warning-soft-foreground'
              : 'bg-destructive-soft text-destructive-soft-foreground',
          )}
          role="status"
        >
          <span class="flex-1">{issue}</span>
          {#if priceChanged}
            <Button
              variant="link"
              size="sm"
              class="px-0"
              onclick={() => cart.acknowledge(line.key)}
            >
              {m.store_line_ok()}
            </Button>
          {:else}
            <Button variant="link" size="sm" class="px-0" onclick={() => cart.remove(line.key)}>
              {m.store_line_remove()}
            </Button>
          {/if}
        </div>
      {/if}
    </li>
  {/each}
</ul>
