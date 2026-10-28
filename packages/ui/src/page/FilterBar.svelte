<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * The row above a list (UI-1 draft): search first, then at most three
   * filters, the result count, and the end slot (Columns, Export). One line
   * at 1280 px; it wraps whole controls, and the search shrinks first. The
   * page's primary action lives in the page header, not here, so it is
   * never on screen twice.
   */
  interface Props {
    search?: Snippet;
    filters?: Snippet;
    /** "350 products" / "12 of 350". */
    count?: string | null;
    end?: Snippet;
    class?: string;
  }

  let { search, filters, count = null, end, class: className }: Props = $props();
</script>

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
