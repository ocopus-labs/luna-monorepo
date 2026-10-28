<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import ErrorState from '../error-state/ErrorState.svelte';
  import { cn } from '../utils';

  /**
   * A titled part of a page (archetypes.md §2). No box: the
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
   *
   * States: `loading` marks the section busy and announces it (render a
   * skeleton of the same shape as `children`); `error` replaces the content
   * with an `ErrorState` and Retry while the rest of the page renders
   * (partial error). Empty and locked content are `PageEmpty` children.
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
    loading?: boolean;
    /** This section's own load failed. */
    error?: { message: string; onRetry?: () => void; retrying?: boolean } | null;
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
    loading = false,
    error = null,
    children,
    class: className,
  }: Props = $props();

  const uid = $props.id();
  const headingId = $derived(`${id ?? uid}-title`);
</script>

<section
  {id}
  data-slot="section"
  aria-labelledby={title ? headingId : undefined}
  aria-busy={loading || undefined}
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
  {#if loading}<span class="sr-only">{m.ui_section_loading({ label: title ?? '' })}</span>{/if}
  <div class="min-w-0">
    {#if error}
      <ErrorState
        level={level === 2 ? 3 : 4}
        title={title ? m.ui_section_error_title({ label: title }) : undefined}
        message={error.message}
        onRetry={error.onRetry}
        retrying={error.retrying ?? false}
        class="items-start text-left"
      />
    {:else}
      {@render children()}
    {/if}
  </div>
  {#if footnote && !error}
    <div class="-mt-1 text-xs leading-[1.125rem] text-pretty text-muted-foreground">
      {@render footnote()}
    </div>
  {/if}
</section>
