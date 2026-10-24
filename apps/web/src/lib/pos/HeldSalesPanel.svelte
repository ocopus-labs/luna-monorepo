<script lang="ts">
  import { lineView, type ParkedSale, type PosMenu } from '@ocopus/client-core';
  import { Button, EmptyState, IconButton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * Held sales (QA P2-2): sales parked on this till with Hold, newest first.
   * Plain rows: what is on it, the type and how long ago, with Recall (the
   * sale comes back on the ticket) and Discard. Recall waits while the open
   * sale has lines: hold or clear that one first.
   */
  interface Props {
    sales: readonly ParkedSale[];
    menu: PosMenu | null;
    now: number;
    /** The open sale has lines: Recall is off and says why. */
    busy: boolean;
    onRecall: (id: string) => void;
    onDiscard: (id: string) => void;
    onClose: () => void;
  }

  let { sales, menu, now, busy, onRecall, onDiscard, onClose }: Props = $props();
  const vertical = $derived(businessVertical());

  function age(at: number): string {
    const n = Math.max(0, Math.floor((now - at) / 60_000));
    return n >= 60
      ? m.pos_elapsed_hm({ hours: Math.floor(n / 60), minutes: n % 60 })
      : m.pos_elapsed_m({ minutes: n });
  }

  /** "2 × Masala Chai, Samosa" from the menu's names; the menu may be loading. */
  function summary(sale: ParkedSale): string {
    return sale.cart.lines
      .map((l) => {
        const name = (menu ? lineView(l, menu).item?.name : null) ?? l.name;
        return l.quantity > 1 ? `${l.quantity} × ${name}` : name;
      })
      .filter(Boolean)
      .join(', ');
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  role="region"
  aria-label={m.pos_held_title()}
  data-held-panel
>
  <header class="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
    <div class="flex min-w-0 flex-col">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">{m.pos_held_title()}</h2>
      <p class="text-[0.8125rem] text-muted-foreground">{m.pos_held_subtitle()}</p>
    </div>
    <IconButton label={m.pos_back_to_menu({ vertical })} icon="close" onclick={onClose} />
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    {#if sales.length === 0}
      <div class="p-6">
        <EmptyState
          align="start"
          icon="hold"
          level={3}
          title={m.pos_held_empty_title()}
          description={m.pos_held_empty_body()}
        />
      </div>
    {:else}
      {#if busy}
        <p class="border-b px-4 py-3 text-[0.8125rem] text-muted-foreground sm:px-6" role="status">
          {m.pos_held_busy()}
        </p>
      {/if}
      <ul class="flex flex-col divide-y" aria-label={m.pos_held_list()}>
        {#each sales as sale (sale.id)}
          {@const count = sale.cart.lines.reduce((n, l) => n + l.quantity, 0)}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6" data-held-sale>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="line-clamp-2 text-[0.9375rem] text-foreground">
                {sale.label || summary(sale)}
              </span>
              <span class="text-[0.8125rem] text-muted-foreground">
                {orderTypeLabel(sale.cart.orderType)} · {m.pos_items_age({
                  count,
                  age: age(sale.heldAt),
                })}
              </span>
            </span>
            <span class="flex items-center gap-1">
              <Button class="h-12" disabled={busy} onclick={() => onRecall(sale.id)}
                >{m.pos_held_recall()}</Button
              >
              <IconButton
                label={m.pos_held_discard_for({ items: sale.label || summary(sale) })}
                icon="trash"
                onclick={() => onDiscard(sale.id)}
              />
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>
