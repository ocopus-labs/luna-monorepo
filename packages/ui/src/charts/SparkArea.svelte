<script lang="ts">
  import { cn } from '../utils';
  import { sparkPaths } from './options/spark';
  import { chartToneClass, type ChartTone } from './tones';

  /**
   * A 7-to-60-point line with a soft area beside a figure (VIZ-5, the
   * `Kpi` slot): the shape of a trend where the figure itself is the answer
   * (covers this month, average bill). The last point is a dot in the full
   * tone. A missing figure is a gap in the line, never a zero.
   *
   * Plain SVG, no engine chunk (a grid of tiles costs nothing extra). With
   * `label` it is read as one image ("Average bill, last 30 days: up from
   * ₹612 to ₹684"); without, it is `aria-hidden` and the figure beside it
   * carries the meaning, as `Sparkline` does.
   */
  interface Props {
    /** Server figures, oldest first; `null` = no figure that day. */
    values: readonly (number | null)[];
    tone?: ChartTone;
    /** What the shape says, in one sentence (read instead of the drawing). */
    label?: string;
    class?: string;
  }

  let { values, tone = 1, label, class: className }: Props = $props();

  const W = 112;
  const H = 32;
  const shape = $derived(sparkPaths(values, W, H));
</script>

<div
  class={cn('relative h-8 w-28', chartToneClass(tone), className)}
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  data-spark-area
>
  {#if shape.line}
    <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" class="h-full w-full overflow-visible">
      {#if shape.zero !== null}
        <line
          x1="0"
          x2={W}
          y1={shape.zero}
          y2={shape.zero}
          class="stroke-border"
          stroke-dasharray="2 2"
          vector-effect="non-scaling-stroke"
        />
      {/if}
      <path d={shape.area} class="fill-current opacity-15" />
      <path
        d={shape.line}
        fill="none"
        class="stroke-current"
        stroke-width="1.5"
        stroke-linejoin="round"
        stroke-linecap="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    {#if shape.last}
      <span
        class="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-background"
        style:left="{(shape.last.x / W) * 100}%"
        style:top="{(shape.last.y / H) * 100}%"
      ></span>
    {/if}
  {/if}
</div>
