<script lang="ts" module>
  import type { SceneFill } from './options/scene';

  /** One row of a map's ranked list. */
  export interface MapRankRow {
    id: string;
    name: string;
    display: string;
    /** A second line ("Bhiwandi DC → Andheri"). */
    detail?: string;
    swatch?: SceneFill;
    /** A CSS colour instead of a fill (a flow's tone). */
    colour?: string;
    mark?: 'swatch' | 'dot' | 'line' | 'dashed';
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import { cn } from '../utils';
  import { sceneFillCss } from './options/scene';

  /**
   * The ranked list beside (or under) a VIZ-6 map: every place with a
   * figure, highest first, so a place too small to see on the map (or one
   * whose name didn't fit) is still named and still reachable. Each row is a
   * real button when the map can select (`onSelect`), pressed for the
   * selected place. Past `max` rows a "Show all" button opens the rest.
   */
  interface Props {
    title: string;
    rows: readonly MapRankRow[];
    selected?: string | null;
    onSelect?: (id: string) => void;
    max?: number;
    class?: string;
  }

  let { title, rows, selected = null, onSelect, max = 10, class: className }: Props = $props();

  let open = $state(false);
  const shown = $derived(open || rows.length <= max ? rows : rows.slice(0, max));
</script>

{#snippet swatch(row: MapRankRow)}
  {@const css = row.swatch ? sceneFillCss(row.swatch) : { background: row.colour }}
  {#if row.mark === 'line' || row.mark === 'dashed'}
    <span
      class={cn(
        'inline-block w-3 shrink-0 border-t-2 border-current',
        row.mark === 'dashed' && 'border-dashed',
      )}
      style:color={row.colour}
    ></span>
  {:else}
    <span
      class={cn(
        'inline-block size-2.5 shrink-0',
        row.mark === 'dot' ? 'rounded-full' : 'rounded-[3px]',
        css.hatch && 'border border-current hatch',
      )}
      style:background={css.background}
      style:color={css.hatch}
    ></span>
  {/if}
{/snippet}

{#snippet body(row: MapRankRow, i: number)}
  <span class="w-5 shrink-0 text-right text-muted-foreground tabular-nums">{i + 1}</span>
  {@render swatch(row)}
  <span class="flex min-w-0 flex-1 flex-col text-left">
    <span class="break-words">{row.name}</span>
    {#if row.detail}<span class="break-words text-muted-foreground">{row.detail}</span>{/if}
  </span>
  <span class="shrink-0 font-medium tabular-nums">{row.display}</span>
{/snippet}

<div class={cn('flex min-w-0 flex-col gap-1 text-xs', className)} data-map-rank>
  <p class="font-medium text-foreground">{title}</p>
  <ol class="flex flex-col divide-y">
    {#each shown as row, i (row.id)}
      <li>
        {#if onSelect}
          <Button
            variant="ghost"
            size="sm"
            block
            class={cn(
              'h-auto min-h-9 justify-start gap-2 px-1 py-1.5 text-xs font-normal',
              selected === row.id && 'bg-muted',
            )}
            aria-pressed={selected === row.id}
            onclick={() => onSelect?.(row.id)}
          >
            {@render body(row, i)}
          </Button>
        {:else}
          <div class="flex min-h-9 items-center gap-2 px-1 py-1.5">{@render body(row, i)}</div>
        {/if}
      </li>
    {/each}
  </ol>
  {#if rows.length > max}
    <Button variant="ghost" size="sm" class="self-start text-xs" onclick={() => (open = !open)}>
      {open ? m.ui_chart_geo_show_fewer() : m.ui_chart_geo_show_all({ count: rows.length })}
    </Button>
  {/if}
</div>
