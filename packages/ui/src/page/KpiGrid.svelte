<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import ErrorState from '../error-state/ErrorState.svelte';
  import { cn } from '../utils';

  /**
   * The page summary (archetypes.md §3): one raised surface, the
   * only one a page has. A `lead` figure on the left carries the page's
   * answer; up to five secondary `Kpi`s sit in a grid on the right with
   * hairlines between them. Four to six figures in all; more belong in a
   * table.
   *
   * The grid reflows by its own width (container queries), never by
   * shrinking a number or wrapping a label: a secondary tile is never
   * narrower than `cellMin` (15 rem, 240 px). The lead sits beside the
   * tiles only when it has a breakdown and the tiles pair up (four go
   * 2 × 2); otherwise, and under ~44 rem, it is a band above them and the
   * tiles flow in one even row. Tiles in a row stretch to the same height, their visual and
   * action sit at the bottom. In a two-column grid an odd last tile spans
   * the row instead of leaving a hole, and a quiet tile (`Kpi quietLine`)
   * is one line across the whole grid. The rules are stated (and tested)
   * in `kpi-layout.ts`; keep the style block below in step with it.
   *
   * States: `loading` marks the surface busy (pass `Kpi loading` tiles of
   * the same shape inside); `error` replaces the figures with one
   * `ErrorState` when the whole summary failed (a single failed figure is
   * `Kpi value={null} onRetry` instead).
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
    /** First load: the surface is busy and announces it. */
    loading?: boolean;
    /** The whole summary failed. */
    error?: { message: string; onRetry?: () => void; retrying?: boolean } | null;
    class?: string;
  }

  let {
    label,
    lead,
    children,
    cellMin = '15rem',
    plain = false,
    stack = false,
    loading = false,
    error = null,
    class: className,
  }: Props = $props();
</script>

<section
  aria-label={label}
  data-slot="kpi-grid"
  aria-busy={loading || undefined}
  class={cn(
    '@container',
    !plain && 'overflow-hidden rounded-[1.125rem] border bg-card shadow-xs',
    className,
  )}
>
  {#if loading}<span class="sr-only">{m.ui_kpi_loading({ label })}</span>{/if}
  {#if error}
    <ErrorState
      level={3}
      title={m.ui_kpi_error_title({ label })}
      message={error.message}
      onRetry={error.onRetry}
      retrying={error.retrying ?? false}
      class={cn('items-start text-left', !plain && 'p-6')}
    />
  {:else}
    <div class={cn('kpi-dl grid', stack && 'kpi-stacked')}>
      {#if lead}
        <div
          data-lead=""
          class={cn(
            'flex flex-col justify-between',
            plain ? 'pb-6' : 'p-6',
            children && 'border-b',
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
    </div>
  {/if}
</section>

<style>
  .kpi-cells-box {
    container: kpi-cells / inline-size;
  }

  /*
   * Lead beside the tiles only when that column earns its height: the lead
   * has a breakdown (a legend, `data-breakdown`) and the tiles pair up (an
   * even count, quiet lines not counted). Otherwise the lead is a band
   * across the top and the tiles flow in one even row under it, so a short
   * lead never leaves an empty column and no tile is left alone.
   */
  @container (min-width: 44rem) {
    .kpi-dl:not(.kpi-stacked):has(> [data-lead] :global([data-breakdown])):has(
        > .kpi-cells-box
          > .kpi-cells
          > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(even of :not([data-quiet])))
      ) {
      grid-template-columns: minmax(17rem, 0.9fr) 1.6fr;
    }
    .kpi-dl:not(.kpi-stacked):has(> [data-lead] :global([data-breakdown])):has(
        > .kpi-cells-box
          > .kpi-cells
          > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(even of :not([data-quiet])))
      )
      > [data-lead] {
      border-bottom-width: 0;
      border-right-width: 1px;
    }
  }

  /* Two columns (2 × 240 px up to 3 × 240 px, a narrow screen): an odd last
     figure spans the row rather than leave an empty cell. */
  @container kpi-cells (min-width: 30rem) and (max-width: 44.99rem) {
    .kpi-cells
      > :global(:nth-child(odd of :not([data-quiet])):nth-last-child(1 of :not([data-quiet]))) {
      grid-column: 1 / -1;
    }
  }

  /*
   * Exactly as many columns as there are tiles when they all fit at 240 px,
   * so three tiles share a row evenly (auto-fit can't collapse the spare
   * track while a quiet line spans the row). Overrides the inline auto-fit.
   */
  @container kpi-cells (min-width: 30rem) {
    .kpi-cells:has(
      > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(2 of :not([data-quiet])))
    ) {
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    }
  }
  @container kpi-cells (min-width: 45rem) {
    .kpi-cells:has(
      > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(3 of :not([data-quiet])))
    ) {
      grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
    }
  }
  @container kpi-cells (min-width: 30rem) and (max-width: 59.99rem) {
    .kpi-cells:has(
      > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(4 of :not([data-quiet])))
    ) {
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    }
  }
  @container kpi-cells (min-width: 60rem) {
    .kpi-cells:has(
      > :global(:nth-last-child(1 of :not([data-quiet])):nth-child(4 of :not([data-quiet])))
    ) {
      grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
    }
  }
</style>
