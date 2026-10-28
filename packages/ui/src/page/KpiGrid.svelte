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
   * shrinking a number or wrapping a label: a secondary tile is never
   * narrower than `cellMin` (15 rem, 240 px), so four of them go 2 × 2
   * beside the lead at 1280 and 1440 px; under ~44 rem the lead stacks
   * above them. Tiles in a row stretch to the same height, their visual and
   * action sit at the bottom. In a two-column grid an odd last tile spans
   * the row instead of leaving a hole, and a quiet tile (`Kpi quietLine`)
   * is one line across the whole grid.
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
    /** Always put the lead above the tiles (a summary in a narrow column). */
    stack?: boolean;
    class?: string;
  }

  let {
    label,
    lead,
    children,
    cellMin = '15rem',
    plain = false,
    stack = false,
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
      lead && children && !stack && '@[44rem]:grid-cols-[minmax(17rem,0.9fr)_1.6fr]',
    )}
  >
    {#if lead}
      <div
        class={cn(
          'flex flex-col justify-between',
          plain ? 'pb-6' : 'p-6',
          children && 'border-b',
          children && !stack && '@[44rem]:border-r @[44rem]:border-b-0',
        )}
      >
        {@render lead()}
      </div>
    {/if}
    {#if children}
      <!-- Hairlines between cells: each cell draws its right and bottom edge;
           the 1 px overhang clips the ones on the outside. -->
      <div class="kpi-cells-box min-w-0 overflow-hidden">
        <div
          class={cn(
            'kpi-cells -mr-px -mb-px grid h-[calc(100%+1px)] content-stretch',
            '[&>[data-slot=kpi]]:px-6 [&>[data-slot=kpi]]:py-5',
            '[&>[data-quiet]]:col-span-full [&>[data-quiet]]:py-3.5',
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

<style>
  .kpi-cells-box {
    container: kpi-cells / inline-size;
  }
  /* Two columns (2 × 240 px up to 3 × 240 px): an odd last figure spans
     the row, so the grid never shows an empty cell. */
  @container kpi-cells (min-width: 30rem) and (max-width: 44.99rem) {
    .kpi-cells
      > :global(:nth-child(odd of :not([data-quiet])):nth-last-child(1 of :not([data-quiet]))) {
      grid-column: 1 / -1;
    }
  }
</style>
