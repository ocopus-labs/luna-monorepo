<script lang="ts" module>
  export interface BoardNumber {
    id: string;
    /** The callable number (daily number, else the last 4, as on the receipt). */
    label: string;
    /** Just moved here: pulses twice (a static ring under reduced motion). */
    fresh?: boolean;
  }

  /**
   * `screen` ≈ 1280, `tv` = the staff hall board on a ≥ 1600 px screen,
   * `kiosk` = the public board on a TV (read from 5 m), `phone` = 375.
   */
  export type BoardScale = 'screen' | 'tv' | 'kiosk' | 'phone';
  /** Side by side, Ready on top (counter-top portrait TVs), or stacked sections (phones). */
  export type BoardOrientation = 'landscape' | 'portrait' | 'stacked';
</script>

<script lang="ts">
  import type { Action } from 'svelte/action';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * The order board's columns (HALL01, orders-kds-brief §10,
   * public-display-tracking-brief §4.1): Preparing in muted numbers, Ready
   * large on a brand-tinted plane with the title in the brand colour.
   * Emphasis comes from size and position as well as colour. Numbers only:
   * a board never gets names (ORD-FR-63).
   */
  interface Props {
    preparing: readonly BoardNumber[];
    ready: readonly BoardNumber[];
    /**
     * Orders collected in the last half hour (BE-ORD-07): a narrow, quiet
     * third column on the staff hall board. Omit for two columns.
     */
    pickedUp?: readonly BoardNumber[];
    scale?: BoardScale;
    orientation?: BoardOrientation;
    /** The data is stale: numbers drop to 75 % on light and 60 % on dark (both ≥ 3:1) so they don’t read as current. */
    dimmed?: boolean;
    /** A number that just became ready, shown large across the Ready column. */
    callout?: string | null;
    /** Shown under a column title when that column is empty. */
    emptyPreparing?: string;
    emptyReady?: string;
    /** Page an overflowing column every 8 s, paused 10 s after any touch. */
    autoScroll?: boolean;
    /**
     * Below 768 px, render the `stacked` / `phone` board with CSS alone, so a
     * server-rendered `landscape` / `screen` first paint is already right on a
     * phone (no layout jump at hydration).
     */
    responsive?: boolean;
    class?: string;
  }

  let {
    preparing,
    ready,
    pickedUp,
    scale = 'screen',
    orientation = 'landscape',
    dimmed = false,
    callout = null,
    emptyPreparing,
    emptyReady,
    autoScroll = false,
    responsive = false,
    class: className,
  }: Props = $props();

  const SIZES: Record<
    BoardScale,
    { title: string; preparing: string; ready: string; empty: string; picked: string }
  > = {
    screen: {
      title: 'text-[2rem] leading-10',
      preparing: 'text-[3.5rem] leading-[4rem] font-bold',
      ready: 'text-[4.5rem] leading-[5rem]',
      empty: 'text-xl',
      picked: 'text-[2.25rem] leading-[2.75rem]',
    },
    tv: {
      title: 'text-5xl',
      preparing: 'text-7xl font-bold',
      ready: 'text-8xl',
      empty: 'text-2xl',
      picked: 'text-5xl',
    },
    kiosk: {
      title: 'text-[3.5rem] leading-[4rem]',
      preparing: 'text-[5rem] leading-[5.5rem] font-semibold',
      ready: 'text-[7rem] leading-[7.5rem]',
      empty: 'text-[2rem] leading-10',
      picked: 'text-5xl',
    },
    phone: {
      title: 'text-[2rem] leading-10',
      preparing: 'text-[2.5rem] leading-[3rem] font-semibold',
      ready: 'text-[3.5rem] leading-[4rem]',
      empty: 'text-xl',
      picked: 'text-[2.25rem] leading-[2.75rem]',
    },
  };
  const size = $derived(SIZES[scale]);
  const stacked = $derived(orientation === 'stacked');
  const portrait = $derived(orientation === 'portrait');
  const showPicked = $derived(pickedUp !== undefined && orientation === 'landscape');
  // The CSS phone board only applies where the JS one would (landscape / screen).
  const css = $derived(responsive && orientation === 'landscape' && scale === 'screen');

  const minPreparing: Record<BoardScale, string> = {
    screen: 'grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]',
    tv: 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]',
    kiosk: 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]',
    phone: 'grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]',
  };
  const minReady: Record<BoardScale, string> = {
    screen: 'grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]',
    tv: 'grid-cols-[repeat(auto-fill,minmax(18rem,1fr))]',
    kiosk: 'grid-cols-[repeat(auto-fill,minmax(19rem,1fr))]',
    phone: 'grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]',
  };

  /**
   * Pages a column that holds more numbers than fit: one screenful every
   * 8 s, back to the top after the last, paused 10 s after a touch
   * (ORD-FR-65). A no-op when everything fits.
   */
  const pager: Action<HTMLElement, boolean> = (node, enabled) => {
    let on = enabled;
    let pausedUntil = 0;
    const pause = () => (pausedUntil = Date.now() + 10_000);
    const tick = () => {
      if (!on || Date.now() < pausedUntil) return;
      const max = node.scrollHeight - node.clientHeight;
      if (max <= 4) {
        node.scrollTop = 0;
        return;
      }
      node.scrollTop = node.scrollTop >= max - 4 ? 0 : node.scrollTop + node.clientHeight;
    };
    const timer = setInterval(tick, 8_000);
    window.addEventListener('pointerdown', pause, { passive: true });
    return {
      update(next) {
        on = next;
      },
      destroy() {
        clearInterval(timer);
        window.removeEventListener('pointerdown', pause);
      },
    };
  };
</script>

<div
  class={cn(
    'min-h-0 flex-1',
    stacked ? 'flex flex-col' : 'grid',
    orientation === 'landscape' &&
      (showPicked ? 'grid-cols-[2fr_3fr_minmax(11rem,1.1fr)]' : 'grid-cols-[2fr_3fr]'),
    // Ready (order-1) takes the first, larger row (brief §4.1.3: 58 %).
    portrait && 'grid-rows-[58fr_42fr]',
    css && 'max-md:flex max-md:flex-col',
    className,
  )}
  data-board-orientation={orientation}
  data-private
>
  <section
    aria-labelledby="board-preparing"
    class={cn(
      'flex min-h-0 flex-col',
      stacked ? 'order-2 gap-4 px-5 py-6' : 'gap-6 px-8 py-6 lg:px-12',
      portrait && 'order-2',
      css && 'max-md:order-2 max-md:gap-4 max-md:px-5',
    )}
  >
    <h2
      id="board-preparing"
      class={cn('font-semibold tracking-tight text-muted-foreground', size.title)}
    >
      {m.ui_board_preparing()}
    </h2>
    {#if preparing.length === 0 && emptyPreparing}
      <p class={cn('font-medium text-muted-foreground', size.empty)}>{emptyPreparing}</p>
    {:else}
      <ul
        use:pager={autoScroll && !stacked}
        class={cn(
          'grid content-start gap-x-8 gap-y-4',
          !stacked && 'min-h-0 flex-1 overflow-hidden',
          minPreparing[scale],
          css &&
            'max-md:flex-none max-md:grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] max-md:overflow-visible',
          dimmed && 'opacity-75 dark:opacity-60',
        )}
      >
        {#each preparing as n (n.id)}
          <li
            class={cn(
              'tracking-tight text-muted-foreground tabular-nums',
              size.preparing,
              css && 'max-md:text-[2.5rem] max-md:leading-[3rem] max-md:font-semibold',
            )}
          >
            {n.label}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
  <section
    aria-labelledby="board-ready"
    aria-live="polite"
    class={cn(
      'relative flex min-h-0 flex-col bg-primary/10 dark:bg-primary/15',
      stacked ? 'order-1 gap-4 px-5 py-6' : 'gap-6 px-8 py-6 lg:px-12',
      portrait && 'order-1',
      css && 'max-md:order-1 max-md:gap-4 max-md:px-5',
    )}
  >
    <h2
      id="board-ready"
      class={cn('flex items-center gap-3 font-semibold tracking-tight text-primary', size.title)}
    >
      {m.ui_board_ready()}
    </h2>
    {#if ready.length === 0 && emptyReady}
      <p class={cn('font-medium text-muted-foreground', size.empty)}>{emptyReady}</p>
    {:else}
      <ul
        use:pager={autoScroll && !stacked}
        class={cn(
          // -m-2 p-2: room for the fresh ring inside the clipped (paged) list.
          '-m-2 grid content-start gap-x-10 gap-y-6 p-2',
          !stacked && 'min-h-0 flex-1 overflow-hidden',
          minReady[scale],
          css &&
            'max-md:flex-none max-md:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] max-md:overflow-visible',
          // A callout fades the list fully, stale or not (tailwind-merge keeps
          // a `dark:` opacity next to a plain one, so pick one here).
          callout ? 'opacity-15' : dimmed && 'opacity-75 dark:opacity-60',
        )}
      >
        {#each ready as n (n.id)}
          <li
            class={cn(
              '-mx-3 w-fit rounded-2xl px-3 font-bold tracking-tight text-foreground tabular-nums',
              size.ready,
              css && 'max-md:text-[3.5rem] max-md:leading-[4rem]',
              n.fresh && 'animate-ticket-in motion-reduce:ring-[3px] motion-reduce:ring-primary',
            )}
          >
            {n.label}
          </li>
        {/each}
      </ul>
    {/if}
    {#if callout}
      <!-- The ready moment (D8): a band across the Ready column. -->
      <div
        class="absolute inset-x-0 top-1/2 flex -translate-y-1/2 items-baseline justify-center gap-8 bg-primary px-8 py-10 text-primary-foreground motion-safe:animate-rise"
        aria-hidden="true"
        data-board-callout
      >
        <span class="text-[3.5rem] leading-[4rem] font-semibold tracking-tight"
          >{m.ui_board_ready()}</span
        >
        <span class="text-[12.5rem] leading-[13rem] font-bold tracking-tight tabular-nums"
          >{callout}</span
        >
      </div>
    {/if}
  </section>
  {#if showPicked && pickedUp}
    <section
      aria-labelledby="board-picked-up"
      class="flex min-h-0 flex-col gap-5 border-l px-6 py-6 lg:px-8"
    >
      <h2
        id="board-picked-up"
        class={cn(
          'font-semibold tracking-tight text-muted-foreground',
          scale === 'screen' ? 'text-2xl leading-8' : 'text-4xl',
        )}
      >
        {m.ui_board_picked_up()}
      </h2>
      <ul class={cn('flex flex-col gap-3', dimmed && 'opacity-75 dark:opacity-60')}>
        {#each pickedUp as n (n.id)}
          <li
            class={cn(
              'font-semibold tracking-tight text-muted-foreground tabular-nums',
              size.picked,
            )}
          >
            {n.label}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>
