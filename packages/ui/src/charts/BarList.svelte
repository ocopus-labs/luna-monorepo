<script lang="ts" module>
  import type { ChartTone } from './tones';

  export interface BarListItem {
    id: string;
    label: string;
    /** The bar's basis (a server figure). */
    value: number;
    /** Preformatted value ("₹6,420.00"). */
    display: string;
    tone: ChartTone;
    /** A muted note under the label ("14 expenses"). */
    hint?: string | null;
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
   */
  interface Props {
    label: string;
    items: readonly BarListItem[];
    /** The whole the shares are of (a server total). */
    total: number;
    class?: string;
  }

  let { label, items, total, class: className }: Props = $props();

  const rows = $derived(
    items.map((i) => {
      const share = total > 0 ? Math.max(0, Math.min(1, i.value / total)) : 0;
      return { ...i, share };
    }),
  );
  const pct = (share: number) =>
    share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`;
</script>

<ul class={cn('divide-y border-y', className)} aria-label={label}>
  {#each rows as r (r.id)}
    <li class="flex flex-col gap-2 py-3">
      <div class="flex items-baseline justify-between gap-4 text-[0.875rem]">
        <span class="flex min-w-0 items-center gap-2">
          <span
            class={cn(
              'inline-block size-2.5 shrink-0 rounded-[3px] bg-current',
              chartToneClass(r.tone),
            )}
            aria-hidden="true"
          ></span>
          <span class="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
            <span class="truncate text-foreground">{r.label}</span>
            {#if r.hint}<span class="shrink-0 text-xs text-muted-foreground">{r.hint}</span>{/if}
          </span>
        </span>
        <span class="flex shrink-0 items-baseline gap-3 tabular-nums">
          <span class="font-medium text-foreground">{r.display}</span>
          <span class="w-10 text-right text-xs text-muted-foreground">{pct(r.share)}</span>
        </span>
      </div>
      <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div
          class={cn('h-full rounded-full bg-current', chartToneClass(r.tone))}
          style:width={`${r.share * 100}%`}
        ></div>
      </div>
    </li>
  {/each}
</ul>
