<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { Snippet } from 'svelte';
  import { cn } from '@ocopus/ui';

  /**
   * The two planes every signed-in shell sits on (design brief §5b,
   * account-area §3): a tinted canvas, the nav rail as one rounded plane and
   * the page as another, both inset 12 px from `sm` up. Below `md` the rail
   * is gone (the bottom nav and More sheet take over) and the page goes edge
   * to edge on phones.
   *
   * Shared by the account shell and the tenant shell so they can't drift:
   * the rail is sticky inside the one document scroller (the scrollbar gutter
   * reserved in app.css keeps the frame still between long and short pages),
   * and the page column is `min-w-0` so a wide table scrolls inside its own
   * region instead of pushing the page sideways.
   */
  interface Props {
    /** Wordmark and anything beside it, at the top of the rail. */
    railHeader: Snippet;
    /** The nav; it scrolls on its own when it is taller than the rail. */
    railNav: Snippet;
    /** Plan card, user menu: pinned to the rail's foot. */
    railFooter: Snippet;
    /** The top bar below `md`. */
    mobileHeader: Snippet;
    /** A full-width strip at the top of the page plane (pending deletion). */
    banner?: Snippet;
    /** Width of the one content column every page of this shell shares. */
    contentClass?: string;
    /**
     * `compact`: below 1280 px the rail folds to icons (labels stay for screen
     * readers). Styled in app.css through `data-rail-*` hooks on the rail's parts.
     */
    rail?: 'full' | 'compact';
    /**
     * A workspace page (the assistant) that owns its own scrolling: the plane
     * is exactly one screen tall, the main area has no padding or content
     * column, and the page pins its own composer above the bottom nav.
     */
    flush?: boolean;
    /**
     * A third plane beside the page (the docked assistant, ≥ 1440 px). It
     * positions itself; narrower widths overlay or use a sheet.
     */
    aside?: Snippet;
    /**
     * Kept mounted but out of sight (the tenant shell under the till, perf
     * PR 5): no skip link and no `#main`, which the till's own main owns.
     */
    parked?: boolean;
    /**
     * The shell floats a bottom nav below `md` (account, tenant, HQ). The
     * admin shell has none, so nothing has to clear it there.
     */
    bottomNav?: boolean;
    children: Snippet;
  }

  let {
    railHeader,
    railNav,
    railFooter,
    mobileHeader,
    banner,
    contentClass = 'max-w-4xl',
    rail = 'full',
    flush = false,
    aside,
    parked = false,
    bottomNav = true,
    children,
  }: Props = $props();
</script>

{#if !parked}
  <a
    href="#main"
    class="sr-only z-50 rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
  >
    {m.shell_skip_to_content()}
  </a>
{/if}

<!-- CQ-19: `--shell-bottom-inset` is how much of the screen's foot the
     floating bottom nav covers (safe area included), 0 from `md` up or with no
     bottom nav. Anything pinned to the bottom of the page (a form's save bar, a
     bulk-action bar, a sticky "Create" bar) sits above it with
     `bottom-[var(--shell-bottom-inset,0px)]`, instead of guessing the nav's
     height with `bottom-16`/`bottom-24`. -->
<div
  class={cn(
    'min-h-dvh bg-canvas [--shell-bottom-inset:0px] sm:p-3 md:flex md:items-start md:gap-3',
    bottomNav && 'max-md:[--shell-bottom-inset:calc(5.5rem+env(safe-area-inset-bottom))]',
  )}
>
  <aside
    data-rail={rail}
    class="sticky top-3 hidden h-[calc(100dvh-1.5rem)] w-60 shrink-0 flex-col gap-5 rounded-[1.25rem] bg-sidebar p-3 text-sidebar-foreground md:flex lg:w-64"
  >
    {@render railHeader()}
    <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">{@render railNav()}</div>
    <div class="flex flex-col gap-3">{@render railFooter()}</div>
  </aside>

  <div
    class={cn(
      'flex min-w-0 flex-1 flex-col bg-background sm:rounded-[1.25rem] sm:shadow-xs',
      flush
        ? 'h-dvh overflow-hidden pb-(--shell-bottom-inset) sm:h-[calc(100dvh-1.5rem)]'
        : 'min-h-dvh sm:min-h-[calc(100dvh-1.5rem)]',
    )}
  >
    <header
      class="flex h-16 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-6 md:hidden"
    >
      {@render mobileHeader()}
    </header>
    {#if banner}
      <div class="overflow-hidden sm:rounded-t-[1.25rem] md:rounded-t-[1.25rem]">
        {@render banner()}
      </div>
    {/if}
    <!-- QA-F2 (POS-9): parked under the till, the shell is no landmark: the
         till's own <main> is the page's only one. -->
    {#if flush}
      <svelte:element
        this={parked ? 'div' : 'main'}
        id={parked ? undefined : 'main'}
        tabindex="-1"
        class="flex min-h-0 w-full min-w-0 flex-1 flex-col outline-none [--shell-bottom-inset:0px]"
      >
        <!-- The plane above already stops short of the nav, so its own
             scrollers' sticky footers need no further inset. -->
        {@render children()}
      </svelte:element>
    {:else}
      <svelte:element
        this={parked ? 'div' : 'main'}
        id={parked ? undefined : 'main'}
        tabindex="-1"
        class="flex w-full min-w-0 flex-1 flex-col px-4 pt-8 pb-[calc(var(--shell-bottom-inset)+3.5rem)] outline-none sm:px-8 lg:px-12 lg:pt-12"
      >
        <!-- The one content column: titles and content line up across tabs
             (pages never set their own width). -->
        <div class={cn('mx-auto flex w-full min-w-0 flex-1 flex-col', contentClass)}>
          {@render children()}
        </div>
      </svelte:element>
    {/if}
  </div>
  {#if aside}{@render aside()}{/if}
</div>
