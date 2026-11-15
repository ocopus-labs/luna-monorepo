<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * The page header (archetypes.md §2). One per page, the first
   * thing in the content column:
   *
   *   [back link]
   *   [leading]  Title  [status]                 [secondary] [primary]
   *              description
   *              meta (scope, as-of, counts: one quiet line)
   *   [tabs]
   *
   * The title is the largest text on the page except a hero figure. Actions
   * sit on the title's line, at most one primary. `meta` replaces chips: it
   * is one line of plain words ("9 outlets · updated 10:42"), never a pill
   * row.
   */
  interface Props {
    title: string;
    description?: string;
    /** A back link above the title (detail pages): where it goes and its words. */
    back?: { href: string; label: string } | null;
    /** A mark before the title (the business tile on an overview). */
    leading?: Snippet;
    /** A status next to the title (a detail page's state badge). */
    status?: Snippet;
    /** One quiet line under the description. */
    meta?: Snippet;
    /** Buttons on the title line: secondary first, the one primary last. */
    actions?: Snippet;
    /** Page tabs under the header. */
    tabs?: Snippet;
    class?: string;
  }

  let {
    title,
    description,
    back = null,
    leading,
    status,
    meta,
    actions,
    tabs,
    class: className,
  }: Props = $props();
</script>

<header data-slot="page-header" class={cn('flex flex-col gap-6', className)}>
  <div class="flex flex-col gap-3">
    {#if back}
      <a
        href={back.href}
        class="-ml-1 inline-flex h-10 w-fit items-center gap-1.5 rounded-md px-1 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon name="arrow-left" size={16} />{back.label}
      </a>
    {/if}
    <div class="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
      <div class="flex min-w-0 items-start gap-4">
        {#if leading}<div class="shrink-0">{@render leading()}</div>{/if}
        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1
              class="text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-balance text-foreground"
            >
              {title}
            </h1>
            {#if status}{@render status()}{/if}
          </div>
          {#if description}
            <p class="max-w-[62ch] text-sm leading-5 text-pretty text-muted-foreground">
              {description}
            </p>
          {/if}
          {#if meta}
            <div
              class="flex flex-wrap items-center gap-x-2 text-[0.8125rem] leading-5 text-muted-foreground tabular-nums"
            >
              {@render meta()}
            </div>
          {/if}
        </div>
      </div>
      {#if actions}
        <!-- max-w-full: on a phone the actions take their own line and wrap
             there; shrink-0 alone kept them on one row wider than the screen
             (CQ-19: Menu, Expenses). -->
        <div class="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          {@render actions()}
        </div>
      {/if}
    </div>
  </div>
  {#if tabs}{@render tabs()}{/if}
</header>
