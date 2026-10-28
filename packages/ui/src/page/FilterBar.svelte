<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import { cn } from '../utils';

  /**
   * The row above a list (archetypes.md §4): search first, then at most three
   * filters, the result count, and the end slot (Columns, Export). One line
   * at 1280 px; it wraps whole controls, and the search shrinks first. The
   * page's primary action lives in the page header, not here, so it is
   * never on screen twice.
   *
   * While rows are selected (`selected` > 0) the same row becomes the bulk
   * bar: "3 selected", the `bulk` actions and Clear, on an accent fill, so
   * the bar stays where the eye already is.
   */
  interface Props {
    search?: Snippet;
    filters?: Snippet;
    /** "350 products" / "12 of 350". */
    count?: string | null;
    end?: Snippet;
    /** Rows selected in the list below. */
    selected?: number;
    /** Bulk actions for the selected rows. */
    bulk?: Snippet;
    onClearSelection?: () => void;
    class?: string;
  }

  let {
    search,
    filters,
    count = null,
    end,
    selected = 0,
    bulk,
    onClearSelection,
    class: className,
  }: Props = $props();
</script>

{#if selected > 0}
  <div
    data-slot="filter-bar"
    data-selection=""
    role="region"
    aria-label={m.ui_datatable_selected_rows()}
    class={cn(
      'flex min-h-11 flex-wrap items-center gap-2 rounded-xl bg-accent px-3 py-1 text-accent-foreground',
      className,
    )}
  >
    <p class="mr-2 text-sm font-medium tabular-nums" aria-live="polite">
      {m.ui_datatable_selected_count({ count: selected })}
    </p>
    {#if bulk}<div class="flex flex-wrap items-center gap-1">{@render bulk()}</div>{/if}
    {#if onClearSelection}
      <Button variant="ghost" size="sm" class="ml-auto" onclick={onClearSelection}
        >{m.common_clear()}</Button
      >
    {/if}
  </div>
{:else}
  <div data-slot="filter-bar" class={cn('flex flex-wrap items-center gap-2', className)}>
    {#if search}<div class="min-w-48 flex-1 basis-56 sm:max-w-80">{@render search()}</div>{/if}
    {#if filters}<div class="flex flex-wrap items-center gap-2">{@render filters()}</div>{/if}
    <div class="ml-auto flex items-center gap-3">
      {#if count}
        <span class="text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums"
          >{count}</span
        >
      {/if}
      {#if end}{@render end()}{/if}
    </div>
  </div>
{/if}
