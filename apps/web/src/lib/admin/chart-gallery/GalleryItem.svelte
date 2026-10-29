<script lang="ts">
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import { useLine, type GalleryView } from './families';

  /**
   * One component in the chart gallery: its name, the GUIDE's "when to use"
   * line, and the chart itself in the page theme, or light beside dark
   * (`view="both"`: the page is light while the gallery is open, and the
   * second panel is a `.dark` scope, which the chart engine reads its tokens
   * from). `wide` gives a chart the whole row in the side-by-side view.
   * `?chart=<Name>` on the page shows only that component (a link to one
   * chart, and the one-chart-per-family tap → chart runs).
   */
  interface Props {
    name: string;
    view: GalleryView;
    /** What this sample shows, when a component has more than one. */
    variant?: string;
    wide?: boolean;
    chart: Snippet;
  }

  let { name, view, variant, wide = false, chart }: Props = $props();
  const use = $derived(useLine(name));
  const only = $derived(page.url.searchParams.get('chart'));
</script>

{#if !only || only === name}
  <article class="flex min-w-0 flex-col gap-3 border-t border-border pt-5" data-gallery-item={name}>
    <header class="flex flex-col gap-0.5">
      <h3 class="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-foreground">
        <code class="font-mono">{name}</code>
        {#if variant}<span class="font-normal text-muted-foreground">{variant}</span>{/if}
      </h3>
      {#if use}<p class="text-[0.8125rem] leading-5 text-muted-foreground">{use}</p>{/if}
    </header>
    <div
      class={view === 'both' && !wide ? 'grid min-w-0 gap-4 lg:grid-cols-2' : 'grid min-w-0 gap-4'}
    >
      <div class="min-w-0 rounded-lg border border-border bg-background p-4 text-foreground">
        {#if view === 'both'}<p class="mb-3 text-xs text-muted-foreground">Light</p>{/if}
        {@render chart()}
      </div>
      {#if view === 'both'}
        <div class="dark min-w-0 rounded-lg border border-border bg-background p-4 text-foreground">
          <p class="mb-3 text-xs text-muted-foreground">Dark</p>
          {@render chart()}
        </div>
      {/if}
    </div>
  </article>
{/if}
