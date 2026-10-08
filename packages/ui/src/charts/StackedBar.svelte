<script lang="ts" module>
  import type { ChartTone } from './tones';

  export interface StackedSegment {
    id: string;
    label: string;
    /** Share basis (a server figure); drawn as `value / total` of the width. */
    value: number;
    /** Preformatted value for labels and the text equivalent ("₹6,420.00"). */
    display: string;
    tone: ChartTone;
    /** Pending data: drawn hatched and said "pending" in the text equivalent. */
    pending?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import HatchedPattern from './HatchedPattern.svelte';
  import { chartToneClass } from './tones';

  /**
   * One full-width stacked bar (finance-brief §5.1, D13): the method mix.
   * EvilCharts SV look (token colours, hatched pending, rounded ends, a 1 px
   * gap between segments) drawn as plain SVG, with the segment label under
   * every segment of 8 % or more and a text equivalent for assistive tech.
   * No pies, no donuts.
   */
  interface Props {
    /** Accessible name ("Payments by method"). */
    label: string;
    segments: readonly StackedSegment[];
    /** The whole the shares are of (the server's total, never summed here). */
    total: number;
    height?: number;
    radius?: number;
    /** Show labels under segments of at least this share. */
    labelMin?: number;
    class?: string;
  }

  let {
    label,
    segments,
    total,
    height = 10,
    radius = 5,
    labelMin = 0.08,
    class: className,
  }: Props = $props();

  const id = $props.id();
  const toneClass = chartToneClass;

  /** Display geometry only: each segment's share and left edge, in percent. */
  const layout = $derived.by(() => {
    const shown = segments.filter((s) => s.value > 0);
    const out: Array<StackedSegment & { share: number; left: number }> = [];
    let left = 0;
    for (const s of shown) {
      const share = total > 0 ? Math.min(1, s.value / total) : 0;
      out.push({ ...s, share, left });
      left += share * 100;
    }
    return out;
  });
  const pct = (n: number) => `${Math.round(n * 100)}%`;
</script>

<figure class={cn('flex flex-col gap-2', className)} aria-label={label}>
  <svg
    width="100%"
    {height}
    role="img"
    aria-hidden="true"
    class="block overflow-visible"
    preserveAspectRatio="none"
  >
    <defs>
      <HatchedPattern {id} />
      <clipPath id={`${id}-clip`}>
        <rect width="100%" {height} rx={radius} ry={radius} />
      </clipPath>
    </defs>
    <g clip-path={`url(#${id}-clip)`}>
      <rect width="100%" {height} class="fill-muted" />
      {#each layout as s (s.id)}
        <g class={toneClass(s.tone)}>
          <rect
            x={`${s.left}%`}
            width={`${s.share * 100}%`}
            {height}
            fill="currentColor"
            mask={s.pending ? `url(#${id}-hatched-mask)` : undefined}
          />
          {#if s.left > 0}
            <rect x={`${s.left}%`} width="1.5" {height} class="fill-background" />
          {/if}
        </g>
      {/each}
    </g>
  </svg>
  <div class="relative h-9" aria-hidden="true">
    {#each layout as s (s.id)}
      {#if s.share >= labelMin}
        <span
          class="absolute top-0 flex min-w-0 flex-col pr-2 text-xs leading-4"
          style:left={`${s.left}%`}
          style:max-width={`${Math.max(s.share * 100, 12)}%`}
        >
          <span class="flex items-center gap-1 truncate text-muted-foreground">
            <span
              class={cn(
                'inline-block size-2 shrink-0 rounded-[2px] bg-current',
                toneClass(s.tone),
                s.pending && 'bg-transparent hatch',
              )}
            ></span>
            <span class="truncate">{s.label}{s.pending ? ' · pending' : ''}</span>
          </span>
          <span class="truncate font-medium text-foreground tabular-nums">{pct(s.share)}</span>
        </span>
      {/if}
    {/each}
  </div>
  <figcaption class="sr-only">
    <ul>
      {#each layout as s (s.id)}
        <li>{s.label}: {s.display}, {pct(s.share)}{s.pending ? ', pending' : ''}</li>
      {/each}
    </ul>
  </figcaption>
</figure>
