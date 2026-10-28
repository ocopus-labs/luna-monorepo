<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * The page summary (UI-1 draft, archetypes.md §3): one raised surface, the
   * only one a page has. A `lead` figure on the left carries the page's
   * answer; up to five secondary `Kpi`s sit in a grid on the right with
   * hairlines between them. Four to six figures in all; more belong in a
   * table.
   *
   * The grid reflows by its own width (container queries), never by
   * shrinking a number: at 1280 px with the sidebar, four secondaries go
   * 2 × 2 beside the lead; under ~44 rem the lead stacks above them.
   *
   * `aside` takes the right-hand column instead of secondaries (an action
   * list on an overview).
   */
  interface Props {
    /** Accessible name of the figure list ("Purchasing summary"). */
    label: string;
    lead?: Snippet;
    children?: Snippet;
    /** Minimum width of one secondary cell. */
    cellMin?: string;
    /** No surface: figures straight on the page (a compact detail page). */
    plain?: boolean;
    class?: string;
  }

  let {
    label,
    lead,
    children,
    cellMin = '10.5rem',
    plain = false,
    class: className,
  }: Props = $props();
</script>

<section
  aria-label={label}
  data-slot="kpi-grid"
  class={cn(
    '@container',
    !plain && 'overflow-hidden rounded-[1.125rem] border bg-card shadow-xs',
    className,
  )}
>
  <dl
    class={cn(
      'grid',
      lead && children && '@[44rem]:grid-cols-[minmax(17rem,0.9fr)_1.6fr]',
    )}
  >
    {#if lead}
      <div
        class={cn(
          'flex flex-col justify-between',
          plain ? 'pb-6' : 'p-6',
          children && 'border-b @[44rem]:border-r @[44rem]:border-b-0',
        )}
      >
        {@render lead()}
      </div>
    {/if}
    {#if children}
      <!-- Hairlines between cells: each cell draws its right and bottom edge;
           the 1 px overhang clips the ones on the outside. -->
      <div class="min-w-0 overflow-hidden">
        <div
          class={cn(
            '-mr-px -mb-px grid h-[calc(100%+1px)] content-stretch',
            '[&>[data-slot=kpi]]:px-6 [&>[data-slot=kpi]]:py-5',
            '[&>[data-slot=kpi]]:shadow-[inset_-1px_-1px_0_var(--color-border)]',
          )}
          style:grid-template-columns={`repeat(auto-fit, minmax(${cellMin}, 1fr))`}
        >
          {@render children()}
        </div>
      </div>
    {/if}
  </dl>
</section>
