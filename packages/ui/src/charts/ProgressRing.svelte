<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { progressOf, ratioText } from './options/gauge';

  /**
   * How far along one figure is (VIZ-3): sales to the day's target, the
   * stock count done, the profile filled in. A ring with the share in the
   * middle; plain SVG, no engine chunk, so it is cheap in a grid of `Kpi`
   * tiles. Sizes: `kpi` (48 px, for the `Kpi` context slot, with the figure
   * and target on one line beside it, fits a 240 px tile), `sm` (72 px),
   * `md` (120 px). Past 100 % the ring is full and the text says the true
   * share. Read as one figure ("Sales to target: ₹36,400 of ₹50,000, 73%").
   */
  interface Props {
    label: string;
    value: number;
    max: number;
    /** Preformatted ("₹36,400"). */
    display: string;
    /** Preformatted `max` ("₹50,000"). */
    maxDisplay: string;
    size?: 'kpi' | 'sm' | 'md';
    tone?: ChartAccent;
    /** One line beside a `kpi` ring; default "{display} of {maxDisplay}". */
    caption?: string;
    loading?: boolean;
    class?: string;
  }

  let {
    label,
    value,
    max,
    display,
    maxDisplay,
    size = 'md',
    tone = 'primary',
    caption,
    loading = false,
    class: className,
  }: Props = $props();

  const DIM = { kpi: 48, sm: 72, md: 120 } as const;
  const STROKE = { kpi: 5, sm: 7, md: 10 } as const;
  const TEXT = {
    kpi: 'text-[0.6875rem] leading-none',
    sm: 'text-sm',
    md: 'text-2xl tracking-[-0.02em]',
  } as const;
  const dim = $derived(DIM[size]);
  const stroke = $derived(STROKE[size]);
  const r = $derived((dim - stroke) / 2);
  const c = $derived(2 * Math.PI * r);
  const progress = $derived(progressOf(value, max));
  const pct = $derived(ratioText(progress.ratio));
  const spoken = $derived(m.ui_chart_progress({ label, value: display, max: maxDisplay, pct }));
  const line = $derived(caption ?? `${display} / ${maxDisplay}`);
</script>

{#if loading}
  <Skeleton
    class={cn(
      'shrink-0 rounded-full',
      size === 'kpi' ? 'size-12' : size === 'sm' ? 'size-18' : 'size-30',
    )}
  />
{:else}
  <figure
    class={cn('flex min-w-0 items-center gap-3', size !== 'kpi' && 'flex-col gap-2', className)}
    role="img"
    aria-label={spoken}
    data-progress-ring
  >
    <span
      class="relative inline-grid shrink-0 place-items-center"
      style:width="{dim}px"
      style:height="{dim}px"
    >
      <svg viewBox="0 0 {dim} {dim}" class="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle
          cx={dim / 2}
          cy={dim / 2}
          {r}
          fill="none"
          stroke-width={stroke}
          class="stroke-muted-foreground/15"
        />
        {#if progress.drawn > 0}
          <circle
            cx={dim / 2}
            cy={dim / 2}
            {r}
            fill="none"
            stroke-width={stroke}
            stroke-linecap="round"
            style:stroke={toneFill(tone)}
            stroke-dasharray="{progress.drawn * c} {c}"
            class="motion-safe:transition-[stroke-dasharray] motion-safe:duration-500"
          />
        {/if}
      </svg>
      <span
        aria-hidden="true"
        class={cn('relative font-semibold text-foreground tabular-nums', TEXT[size])}>{pct}</span
      >
    </span>
    <span
      aria-hidden="true"
      class={cn(
        'min-w-0 text-xs leading-4 text-muted-foreground tabular-nums',
        size !== 'kpi' && 'text-center',
      )}
    >
      {#if size !== 'kpi'}<span class="block font-medium text-foreground">{label}</span>{/if}
      {line}
    </span>
  </figure>
{/if}
