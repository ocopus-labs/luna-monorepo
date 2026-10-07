<script lang="ts" module>
  export interface BoardNumber {
    id: string;
    /** The callable number (the last 4 characters, as on the receipt). */
    label: string;
    /** Just moved here: pulses twice. */
    fresh?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';

  /**
   * The hall board's two columns (HALL01, orders-kds-brief §10): Preparing in
   * muted numbers, Ready large on a brand-tinted plane with the title in the
   * brand colour. Emphasis comes from size and position as well as colour.
   * Numbers only: the hall gets no names (ORD-FR-63).
   */
  interface Props {
    preparing: readonly BoardNumber[];
    ready: readonly BoardNumber[];
    /**
     * Orders collected in the last half hour (BE-ORD-07): a narrow, quiet
     * third column so a customer who looks late sees theirs went. Omit for
     * two columns.
     */
    pickedUp?: readonly BoardNumber[];
    /** `tv` for ≥ 1600 px screens. */
    scale?: 'screen' | 'tv';
    class?: string;
  }

  let { preparing, ready, pickedUp, scale = 'screen', class: className }: Props = $props();
  const big = $derived(scale === 'tv');
</script>

<div
  class={cn(
    'grid min-h-0 flex-1',
    pickedUp !== undefined ? 'grid-cols-[2fr_3fr_minmax(11rem,1.1fr)]' : 'grid-cols-[2fr_3fr]',
    className,
  )}
>
  <section aria-labelledby="board-preparing" class="flex min-h-0 flex-col gap-6 px-8 py-6 lg:px-12">
    <h2
      id="board-preparing"
      class={cn(
        'font-semibold tracking-tight text-muted-foreground',
        big ? 'text-5xl' : 'text-[2rem] leading-10',
      )}
    >
      Preparing
    </h2>
    <ul
      class={cn(
        'grid content-start gap-x-8 gap-y-4',
        big
          ? 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]'
          : 'grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]',
      )}
    >
      {#each preparing as n (n.id)}
        <li
          class={cn(
            'font-bold tracking-tight text-muted-foreground tabular-nums',
            big ? 'text-7xl' : 'text-[3.5rem] leading-[4rem]',
          )}
        >
          {n.label}
        </li>
      {/each}
    </ul>
  </section>
  <section
    aria-labelledby="board-ready"
    aria-live="polite"
    class="flex min-h-0 flex-col gap-6 bg-primary/10 px-8 py-6 lg:px-12"
  >
    <h2
      id="board-ready"
      class={cn(
        'flex items-center gap-3 font-semibold tracking-tight text-primary',
        big ? 'text-5xl' : 'text-[2rem] leading-10',
      )}
    >
      Ready
    </h2>
    <ul
      class={cn(
        'grid content-start gap-x-10 gap-y-6',
        big
          ? 'grid-cols-[repeat(auto-fill,minmax(18rem,1fr))]'
          : 'grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]',
      )}
    >
      {#each ready as n (n.id)}
        <li
          class={cn(
            'w-fit rounded-2xl font-bold tracking-tight text-foreground tabular-nums',
            big ? 'text-8xl' : 'text-[4.5rem] leading-[5rem]',
            n.fresh && 'animate-ticket-in',
          )}
        >
          {n.label}
        </li>
      {/each}
    </ul>
  </section>
  {#if pickedUp !== undefined}
    <section aria-labelledby="board-picked-up" class="flex min-h-0 flex-col gap-5 border-l px-6 py-6 lg:px-8">
      <h2
        id="board-picked-up"
        class={cn('font-semibold tracking-tight text-muted-foreground', big ? 'text-4xl' : 'text-2xl leading-8')}
      >
        Picked up
      </h2>
      <ul class="flex flex-col gap-3">
        {#each pickedUp as n (n.id)}
          <li
            class={cn(
              'font-semibold tracking-tight text-muted-foreground tabular-nums',
              big ? 'text-5xl' : 'text-[2.25rem] leading-[2.75rem]',
            )}
          >
            {n.label}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>
