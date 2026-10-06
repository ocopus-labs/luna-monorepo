<script lang="ts">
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
     * A work surface that needs the whole plane (the POS): no page padding or
     * content column, and the rail only from `xl` up, so a tablet keeps its
     * width for the grid and the bill. Below `xl` the top bar stays; its
     * `mobileHeader` carries the way to the nav.
     */
    focus?: boolean;
    children: Snippet;
  }

  let {
    railHeader,
    railNav,
    railFooter,
    mobileHeader,
    banner,
    contentClass = 'max-w-4xl',
    focus = false,
    children,
  }: Props = $props();
</script>

<a
  href="#main"
  class="sr-only z-50 rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
>
  Skip to content
</a>

<div
  class={cn(
    'min-h-dvh bg-canvas sm:p-3',
    focus ? 'xl:flex xl:items-start xl:gap-3' : 'md:flex md:items-start md:gap-3',
  )}
>
  <aside
    class={cn(
      'sticky top-3 hidden h-[calc(100dvh-1.5rem)] w-60 shrink-0 flex-col gap-5 rounded-[1.25rem] bg-sidebar p-3 text-sidebar-foreground lg:w-64',
      focus ? 'xl:flex' : 'md:flex',
    )}
  >
    {@render railHeader()}
    <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">{@render railNav()}</div>
    <div class="flex flex-col gap-3">{@render railFooter()}</div>
  </aside>

  <div
    class="flex min-h-dvh min-w-0 flex-1 flex-col bg-background sm:min-h-[calc(100dvh-1.5rem)] sm:rounded-[1.25rem] sm:shadow-xs"
  >
    <header
      class={cn(
        'flex h-16 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-6',
        focus ? 'xl:hidden' : 'md:hidden',
      )}
    >
      {@render mobileHeader()}
    </header>
    {#if banner}
      <div class="overflow-hidden sm:rounded-t-[1.25rem] md:rounded-t-[1.25rem]">
        {@render banner()}
      </div>
    {/if}
    {#if focus}
      <main id="main" tabindex="-1" class="flex w-full min-w-0 flex-1 flex-col outline-none">
        {@render children()}
      </main>
    {:else}
      <main
        id="main"
        tabindex="-1"
        class="flex w-full min-w-0 flex-1 flex-col px-4 pt-8 pb-32 outline-none sm:px-8 md:pb-14 lg:px-12 lg:pt-12"
      >
        <!-- The one content column: titles and content line up across tabs
             (pages never set their own width). -->
        <div class={cn('mx-auto flex w-full min-w-0 flex-1 flex-col', contentClass)}>
          {@render children()}
        </div>
      </main>
    {/if}
  </div>
</div>
