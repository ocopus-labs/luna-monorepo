<script lang="ts" module>
  import type { ChartTone } from '../charts/tones';

  export interface Bucket {
    id: string;
    label: string;
    /** Share basis (a server figure). */
    value: number;
    /** Preformatted amount for the legend ("₹4.2L"). */
    display: string;
    /** Exact amount, for the tooltip and assistive tech. */
    exact?: string;
    tone: ChartTone;
    /** Secondary or "not yet" data: drawn hatched (R16). */
    hatched?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { chartToneClass } from '../charts/tones';

  /**
   * Buckets of one whole as one bar (archetypes.md §3; ageing, days on the road):
   * replaces rows of equal text tiles. The bar shows the proportions; the
   * legend under it carries every amount in text, aligned in columns so the
   * figures line up. Empty buckets are left out of both; with one bucket
   * left there is no legend (the figure's own line says it: "Nothing past
   * due"), never a row of dashes. Hatched = not due yet / pending. Plain markup, no chart
   * engine (VIZ adopts it later). The shares are display geometry against
   * the server's `total`.
   */
  interface Props {
    /** Accessible name ("What is owed, by days past due"). */
    label: string;
    buckets: readonly Bucket[];
    /** The whole (the server's total; never summed here). */
    total: number;
    class?: string;
  }

  let { label, buckets, total, class: className }: Props = $props();

  const shown = $derived(buckets.filter((b) => b.value > 0));
  const share = (v: number) => (total > 0 ? Math.max(0, Math.min(1, v / total)) : 0);
  const pct = (v: number) => {
    const s = share(v);
    return s > 0 && s < 0.01 ? '<1%' : `${Math.round(s * 100)}%`;
  };
</script>

<!-- `data-breakdown`: a legend is shown, so a KpiGrid lead holding this earns its own column. -->
<figure
  class={cn('flex flex-col gap-3', className)}
  aria-label={label}
  data-breakdown={shown.length > 1 ? '' : undefined}
>
  <div aria-hidden="true" class="flex h-3 w-full gap-[3px]">
    {#each shown as b (b.id)}
      <span
        class={cn(
          'block h-full min-w-1.5 rounded-[3px]',
          chartToneClass(b.tone),
          b.hatched ? 'bg-current/25 hatch' : 'bg-current',
        )}
        style:flex-grow={share(b.value)}
        style:flex-basis="0"
      ></span>
    {:else}
      <span class="block h-full flex-1 rounded-[3px] bg-muted"></span>
    {/each}
  </div>
  {#if shown.length > 1}
    <dl
      class="grid gap-x-4 gap-y-3"
      style:grid-template-columns="repeat(auto-fit, minmax(6.5rem, 1fr))"
    >
      {#each shown as b (b.id)}
        <div class="flex min-w-0 flex-col gap-0.5">
          <dt class="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <span
              aria-hidden="true"
              class={cn(
                'inline-block size-2.5 shrink-0 rounded-[2px]',
                chartToneClass(b.tone),
                b.hatched ? 'hatch' : 'bg-current',
                b.value <= 0 && 'opacity-40',
              )}
            ></span>
            {b.label}
          </dt>
          <dd
            class={cn(
              'text-sm leading-5 font-medium whitespace-nowrap tabular-nums',
              b.value > 0 ? 'text-foreground' : 'text-muted-foreground',
            )}
            title={b.exact && b.exact !== b.display ? b.exact : undefined}
          >
            {#if b.exact && b.exact !== b.display}<span aria-hidden="true">{b.display}</span><span
                class="sr-only">{b.exact}</span
              >{:else}{b.value > 0 ? b.display : '—'}{/if}
            {#if b.value > 0}<span class="ml-1 text-xs font-normal text-muted-foreground"
                >{pct(b.value)}</span
              >{/if}
          </dd>
        </div>
      {/each}
    </dl>
  {/if}
</figure>
