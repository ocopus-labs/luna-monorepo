<script lang="ts" module>
  import type { TableSeatLayout } from '@ocopus/domain';

  export type CanvasTone = 'free' | 'seated' | 'booked' | 'out';

  export interface CanvasTable {
    readonly id: string;
    /** Short label drawn on the table ("T4"). */
    readonly label: string;
    /** Full accessible name with status ("T4, seated 42 minutes, ₹540 running"). */
    readonly description: string;
    readonly shape: string;
    readonly capacity: number;
    /** Centre and size in layout units; rotation in degrees clockwise. */
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly rotation: number;
    readonly seatLayout?: TableSeatLayout | null;
    readonly tone: CanvasTone;
    /** Up to two short lines under the label ("42 m", "₹540"). */
    readonly lines?: readonly string[];
    readonly turn?: number | null;
    readonly over?: boolean;
    readonly fits?: boolean;
    readonly dimmed?: boolean;
  }
</script>

<script lang="ts">
  import { CHAIR, chairPositions } from '@ocopus/domain';
  import { cn } from '../utils';

  /**
   * One table drawn in SVG layout units (tables-brief §4.2): the top with
   * one seat per cover around it (chairs, stools or benches by shape),
   * rotated about its centre. The label and status lines stay upright and a
   * constant screen size (`px` = layout units per screen pixel); when the
   * table is too small on screen the lines drop and the details move to the
   * panel. Colour follows the tone; the words carry the meaning.
   */
  interface Props {
    table: CanvasTable;
    /** Layout units per screen pixel at the current zoom. */
    px: number;
    /** Edit mode draws every table neutral, with its seat count. */
    neutral?: boolean;
    selected?: boolean;
    seating?: boolean;
  }

  let { table: t, px, neutral = false, selected = false, seating = false }: Props = $props();

  const tone = $derived(neutral ? 'free' : t.tone);
  const chairs = $derived(chairPositions(t.shape, t.capacity, { width: t.width, height: t.height }, t.seatLayout));
  const round = $derived(t.shape === 'round' || t.shape === 'oval');
  const screenW = $derived(t.width / px);
  const screenH = $derived(t.height / px);
  const minSide = $derived(Math.min(screenW, screenH));
  /** How much text fits: 0 = label only, 1 = label + one line, 2 = both lines. */
  const detail = $derived(minSide < 54 ? 0 : minSide < 76 ? 1 : 2);
  const fs = (n: number) => n * px;
  const lines = $derived(neutral ? [`${t.capacity} seats`] : (t.lines ?? []).slice(0, detail));

  const topClass: Record<CanvasTone, string> = {
    free: 'fill-card stroke-border',
    seated: 'fill-[color-mix(in_oklab,var(--color-primary)_14%,var(--color-card))] stroke-primary',
    booked: 'fill-info-soft stroke-info',
    out: 'fill-muted stroke-border',
  };
  const seatClass: Record<CanvasTone, string> = {
    free: 'fill-muted stroke-border',
    seated: 'fill-[color-mix(in_oklab,var(--color-primary)_28%,var(--color-card))] stroke-primary/50',
    booked: 'fill-[color-mix(in_oklab,var(--color-info)_22%,var(--color-card))] stroke-info/50',
    out: 'fill-muted stroke-border',
  };
  const textClass: Record<CanvasTone, string> = {
    free: 'fill-foreground',
    seated: 'fill-foreground',
    booked: 'fill-info-soft-foreground',
    out: 'fill-muted-foreground',
  };
</script>

<g
  transform="translate({t.x} {t.y})"
  class={cn('transition-opacity', (t.dimmed || (seating && !t.fits)) && 'opacity-35')}
>
  <g transform="rotate({t.rotation})">
    {#each chairs as c, i (i)}
      <g transform="translate({c.x} {c.y}) rotate({c.angle})">
        {#if c.kind === 'bench'}
          <rect
            x={-(c.length ?? t.width) / 2}
            y={-CHAIR.depth / 2}
            width={c.length ?? t.width}
            height={CHAIR.depth}
            rx={8}
            class={cn(seatClass[tone], 'stroke-[1.5]')}
            vector-effect="non-scaling-stroke"
          />
        {:else if c.kind === 'stool'}
          <circle r={CHAIR.stool / 2} class={cn(seatClass[tone])} stroke-width="1" vector-effect="non-scaling-stroke" />
        {:else}
          <rect x={-CHAIR.width / 2} y={-CHAIR.depth / 2} width={CHAIR.width} height={CHAIR.depth} rx={7} class={cn(seatClass[tone])} stroke-width="1" vector-effect="non-scaling-stroke" />
        {/if}
      </g>
    {/each}
    {#if round}
      <ellipse
        rx={t.width / 2}
        ry={t.height / 2}
        class={cn(topClass[tone], tone === 'seated' ? 'stroke-[2]' : 'stroke-[1.25]', tone === 'out' && 'floor-hatch-fill')}
        vector-effect="non-scaling-stroke"
      />
    {:else}
      <rect
        x={-t.width / 2}
        y={-t.height / 2}
        width={t.width}
        height={t.height}
        rx={t.shape === 'booth' ? 6 : t.shape === 'bar' ? 4 : 10}
        class={cn(topClass[tone], tone === 'seated' ? 'stroke-[2]' : 'stroke-[1.25]')}
        vector-effect="non-scaling-stroke"
      />
    {/if}
    {#if tone === 'out'}
      <clipPath id="clip-{t.id}">
        {#if round}<ellipse rx={t.width / 2} ry={t.height / 2} />{:else}<rect x={-t.width / 2} y={-t.height / 2} width={t.width} height={t.height} rx={10} />{/if}
      </clipPath>
      <g clip-path="url(#clip-{t.id})" class="stroke-border" stroke-width="1" vector-effect="non-scaling-stroke">
        {#each Array.from({ length: Math.ceil((t.width + t.height) / 14) }, (_, i) => i) as i (i)}
          <line x1={-t.width / 2 + i * 14 - t.height} y1={t.height / 2} x2={-t.width / 2 + i * 14} y2={-t.height / 2} vector-effect="non-scaling-stroke" />
        {/each}
      </g>
    {/if}
    {#if t.turn != null && !neutral && screenW >= 44}
      {@const w = t.width * (round ? 0.6 : 0.8)}
      {@const y = t.height / 2 - fs(round ? 10 : 7)}
      <rect x={-w / 2} {y} width={w} height={fs(3)} rx={fs(1.5)} class="fill-primary/15" />
      <rect x={-w / 2} {y} width={w * Math.min(1, Math.max(0, t.turn))} height={fs(3)} rx={fs(1.5)} class={t.over ? 'fill-warning' : 'fill-primary'} />
    {/if}
  </g>
  {#if selected}
    {#if round}
      <ellipse rx={t.width / 2 + fs(6)} ry={t.height / 2 + fs(6)} transform="rotate({t.rotation})" class="fill-none stroke-ring" stroke-width="3" vector-effect="non-scaling-stroke" />
    {:else}
      <rect
        x={-t.width / 2 - fs(6)}
        y={-t.height / 2 - fs(6)}
        width={t.width + fs(12)}
        height={t.height + fs(12)}
        rx={14}
        transform="rotate({t.rotation})"
        class="fill-none stroke-ring"
        stroke-width="3"
        vector-effect="non-scaling-stroke"
      />
    {/if}
  {/if}
  {#if seating && t.fits}
    <rect
      x={-t.width / 2 - fs(10)}
      y={-t.height / 2 - fs(10)}
      width={t.width + fs(20)}
      height={t.height + fs(20)}
      rx={16}
      transform="rotate({t.rotation})"
      class="fill-none stroke-primary"
      stroke-width="2"
      stroke-dasharray="6 5"
      vector-effect="non-scaling-stroke"
    />
  {/if}
  <!-- Upright text, constant screen size -->
  <g class={textClass[tone]} text-anchor="middle" font-family="inherit" style="font-variant-numeric: tabular-nums">
    {#if lines.length === 0}
      <text y={fs(5)} font-size={fs(detail === 0 && minSide < 36 ? 12 : 14)} font-weight="600">{t.label}</text>
    {:else if lines.length === 1}
      <text y={fs(-2)} font-size={fs(14)} font-weight="600">{t.label}</text>
      <text y={fs(13)} font-size={fs(11.5)} font-weight="500" class={t.over && !neutral ? 'fill-warning-soft-foreground' : ''}>{lines[0]}</text>
    {:else}
      <text y={fs(-9)} font-size={fs(14)} font-weight="600">{t.label}</text>
      <text y={fs(6)} font-size={fs(11.5)} font-weight="500" class={t.over ? 'fill-warning-soft-foreground' : ''}>{lines[0]}</text>
      <text y={fs(20)} font-size={fs(11)} opacity="0.8">{lines[1]}</text>
    {/if}
  </g>
</g>
