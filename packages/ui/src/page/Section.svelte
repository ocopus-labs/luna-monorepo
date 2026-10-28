<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * A titled part of a page (UI-1 draft, archetypes.md §2). No box: the
   * section sits on the page surface, its title row above the content and
   * its footnote directly under it, so a note is never detached from what it
   * explains.
   *
   *   Title  count                         [actions]
   *   description
   *   ─────────── content ───────────
   *   footnote
   *
   * Sections are separated by the page's own gap (40 px), not by rules.
   */
  interface Props {
    title?: string;
    /** A true count shown after the title ("Outlets 9"). */
    count?: number | string | null;
    description?: string;
    /** Right side of the title row (a filter, "View all", Export). */
    actions?: Snippet;
    /** Under the content, in small muted text. */
    footnote?: Snippet;
    /** Heading level in the page outline. */
    level?: 2 | 3;
    id?: string;
    children: Snippet;
    class?: string;
  }

  let {
    title,
    count = null,
    description,
    actions,
    footnote,
    level = 2,
    id,
    children,
    class: className,
  }: Props = $props();

  const headingId = $derived(id ? `${id}-title` : undefined);
</script>

<section
  {id}
  data-slot="section"
  aria-labelledby={title ? headingId : undefined}
  class={cn('flex min-w-0 flex-col gap-4', className)}
>
  {#if title || actions}
    <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div class="flex min-w-0 flex-col gap-1">
        {#if title}
          <svelte:element
            this={`h${level}`}
            id={headingId}
            class="flex items-baseline gap-2 text-[0.9375rem] leading-6 font-semibold text-foreground"
          >
            {title}
            {#if count !== null && count !== ''}
              <span class="text-sm font-normal text-muted-foreground tabular-nums">{count}</span>
            {/if}
          </svelte:element>
        {/if}
        {#if description}
          <p class="max-w-[68ch] text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
            {description}
          </p>
        {/if}
      </div>
      {#if actions}<div class="flex shrink-0 flex-wrap items-center gap-2">
          {@render actions()}
        </div>{/if}
    </div>
  {/if}
  <div class="min-w-0">{@render children()}</div>
  {#if footnote}
    <div class="-mt-1 text-xs leading-[1.125rem] text-pretty text-muted-foreground">
      {@render footnote()}
    </div>
  {/if}
</section>
