<script lang="ts">
  import { Button, ErrorState, Icon, Skeleton, Spinner } from '@ocopus/ui';
  import { formatDate, type AccountOrder } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { money } from './customer.svelte';

  /**
   * "Order again" on the ordering page (consumer-pages-plan v2 §4.4, CX4):
   * a signed-in guest's last few orders here as one swipeable row, each a
   * card (a discrete thing to pick): what was in it, when, and its total as
   * charged. A tap starts the reorder; what changed since is shown before
   * anything goes in the cart (`ReorderDialog`).
   */
  interface Props {
    /** Null while loading; `error` when the read failed (with Retry). */
    orders: readonly AccountOrder[] | null | 'error';
    /** The order being re-read now. */
    busyId: string | null;
    onReorder: (order: AccountOrder) => void;
    onRetry: () => void;
  }

  let { orders, busyId, onReorder, onRetry }: Props = $props();

  /** "2 × Paneer tikka, Masala chai +1". */
  function summary(o: AccountOrder): string {
    const lines = o.lines.filter((l) => !l.cancelled);
    const first = lines[0];
    if (!first) return m.store_track_order_number({ number: o.dailyNumber ?? o.orderNumber });
    const head = `${first.quantity > 1 ? `${first.quantity} × ` : ''}${first.name}`;
    const second = lines[1]?.name;
    const more = lines.length - 2;
    return [head, second].filter(Boolean).join(', ') + (more > 0 ? ` +${more}` : '');
  }
</script>

{#if orders === null}
  <section class="mb-8" aria-hidden="true">
    <Skeleton class="h-5 w-32" />
    <div class="mt-3 flex gap-3 overflow-hidden">
      {#each [0, 1] as i (i)}
        <Skeleton class="h-[5.5rem] w-[15rem] shrink-0 rounded-[1.25rem]" />
      {/each}
    </div>
  </section>
{:else if orders === 'error'}
  <section class="mb-8" aria-labelledby="order-again-title">
    <h2 id="order-again-title" class="font-heading text-[1.0625rem] font-semibold">
      {m.store_account_order_again()}
    </h2>
    <ErrorState level={3} title={m.store_account_failed()} message={m.store_check_connection()} {onRetry} class="mt-3" />
  </section>
{:else if orders.length > 0}
  <section class="mb-8" aria-labelledby="order-again-title" data-testid="order-again-row">
    <h2 id="order-again-title" class="font-heading text-[1.0625rem] font-semibold">
      {m.store_account_order_again()}
    </h2>
    <ul
      class="-mx-5 mt-3 flex snap-x snap-mandatory scroll-px-5 [scrollbar-width:none] gap-3 overflow-x-auto overscroll-x-contain px-5 pb-1 [&::-webkit-scrollbar]:hidden"
    >
      {#each orders as o (o.id)}
        {@const text = summary(o)}
        <li class="w-[15rem] shrink-0 snap-start">
          <Button
            variant="outline"
            class="h-auto min-h-[5.5rem] w-full flex-col items-stretch justify-between gap-2 rounded-[1.25rem] px-4 py-3 text-left font-normal whitespace-normal"
            aria-label={m.store_order_again_card({
              items: text,
              date: formatDate(o.createdAt),
              total: money(o.total, o.currency),
            })}
            disabled={busyId !== null}
            aria-busy={busyId === o.id}
            onclick={() => onReorder(o)}
          >
            <span class="line-clamp-2 text-[0.9375rem] leading-5 font-medium">{text}</span>
            <span class="flex items-center justify-between gap-3 text-sm text-muted-foreground">
              <span class="tabular-nums">{formatDate(o.createdAt)} · {money(o.total, o.currency)}</span>
              {#if busyId === o.id}
                <Spinner class="text-base" />
              {:else}
                <Icon name="history" size={16} />
              {/if}
            </span>
          </Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}
