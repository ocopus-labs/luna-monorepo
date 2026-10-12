<script lang="ts" module>
  import type { ChartTone } from './tones';

  export interface BarListItem {
    id: string;
    label: string;
    /** The bar's basis (a server figure). Negative only in a diverging list. */
    value: number;
    /** Preformatted value ("₹6,420.00", "−₹81.84"). */
    display: string;
    tone: ChartTone;
    /** A muted note under the label ("14 expenses"). */
    hint?: string | null;
    /**
     * Diverging lists: the muted figure right of the value (a server
     * percentage, "−2.3 %"), in place of the computed share.
     */
    aside?: string | null;
    /**
     * A photo for the row (a menu item's picture). When any item in the
     * list carries the key, every row gets a thumbnail in place of the tone
     * swatch; null shows the label's initial on a quiet tile.
     */
    image?: string | null;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { chartToneClass } from './tones';

  /**
   * A horizontal bar list (finance-brief §5.3, D13: spend by category): one
   * divided row per item, label left, value and share right, a thin bar in
   * the item's chart token under it, in the EvilCharts SV bar look (rounded
   * ends, muted track). It is a list first: every value is in text, the
   * bars are decoration. Items come sorted from the server; nothing is
   * summed here except the share, which is display geometry against the
   * server's `total`.
   *
   * `diverging` (inventory-brief §5.5, D22: variance by category): bars grow
   * left of a centre line for negative values and right for positive ones,
   * scaled to the largest |value|; the right-hand figure is the item's
   * `aside` instead of a share.
   */
  interface Props {
    label: string;
    items: readonly BarListItem[];
    /** The whole the shares are of (a server total). Ignored when diverging. */
    total?: number;
    diverging?: boolean;
    class?: string;
  }

  let { label, items, total = 0, diverging = false, class: className }: Props = $props();

  const maxAbs = $derived(items.reduce((m, i) => Math.max(m, Math.abs(i.value)), 0));
  const rows = $derived(
    items.map((i) => {
      const share = diverging
        ? maxAbs > 0
          ? Math.min(1, Math.abs(i.value) / maxAbs)
          : 0
        : total > 0
          ? Math.max(0, Math.min(1, i.value / total))
          : 0;
      return { ...i, share };
    }),
  );
  const withImages = $derived(items.some((i) => i.image !== undefined));
  // Rows whose photo failed to load fall back to the initial.
  let failed = $state<ReadonlySet<string>>(new Set());
  const initial = (label: string) => label.trim().charAt(0).toUpperCase() || '·';
  const pct = (share: number) =>
    share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`;
</script>

<ul class={cn('divide-y border-y', className)} aria-label={label}>
  {#each rows as r (r.id)}
    <li class="flex items-center gap-3 py-3">
      {#if withImages}
        <span
          class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-sm font-medium text-muted-foreground"
          aria-hidden="true"
          data-thumb
        >
          {#if r.image && !failed.has(r.id)}
            <img
              src={r.image}
              alt=""
              class="size-full object-cover"
              loading="lazy"
              onerror={() => (failed = new Set([...failed, r.id]))}
            />
          {:else}
            {initial(r.label)}
          {/if}
        </span>
      {/if}
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div class="flex items-baseline justify-between gap-4 text-[0.875rem]">
          <span class="flex min-w-0 items-center gap-2">
            {#if !withImages}
              <span
                class={cn(
                  'inline-block size-2.5 shrink-0 rounded-[3px] bg-current',
                  chartToneClass(r.tone),
                )}
                aria-hidden="true"
              ></span>
            {/if}
            <span class="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
              <span class="truncate text-foreground">{r.label}</span>
              {#if r.hint}<span class="shrink-0 text-xs text-muted-foreground">{r.hint}</span>{/if}
            </span>
          </span>
          <span class="flex shrink-0 items-baseline gap-3 tabular-nums">
            <span class="font-medium text-foreground">{r.display}</span>
            {#if diverging}
              {#if r.aside}
                <span class="w-14 text-right text-xs text-muted-foreground">{r.aside}</span>
              {/if}
            {:else}
              <span class="w-10 text-right text-xs text-muted-foreground">{pct(r.share)}</span>
            {/if}
          </span>
        </div>
        {#if diverging}
          <div class="grid h-1.5 w-full grid-cols-2 gap-px" aria-hidden="true" data-diverging>
            <div class="flex justify-end overflow-hidden rounded-l-full bg-muted">
              {#if r.value < 0}
                <div
                  class={cn('h-full rounded-l-full bg-current', chartToneClass(r.tone))}
                  style:width={`${r.share * 100}%`}
                ></div>
              {/if}
            </div>
            <div class="flex overflow-hidden rounded-r-full bg-muted">
              {#if r.value > 0}
                <div
                  class={cn('h-full rounded-r-full bg-current', chartToneClass(r.tone))}
                  style:width={`${r.share * 100}%`}
                ></div>
              {/if}
            </div>
          </div>
        {:else}
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              class={cn('h-full rounded-full bg-current', chartToneClass(r.tone))}
              style:width={`${r.share * 100}%`}
            ></div>
          </div>
        {/if}
      </div>
    </li>
  {/each}
</ul>
