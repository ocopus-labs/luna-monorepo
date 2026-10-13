<script lang="ts" module>
  import type { TableSeatLayout } from '@ocopus/domain/browser';
  import type { IconName } from '../icons/registry';

  /** free · seated · booked · paying (bill due) · attention (overdue / late) · out. */
  export type CanvasTone = 'free' | 'seated' | 'booked' | 'paying' | 'attention' | 'out';

  export interface CanvasTable {
    readonly id: string;
    /** The table number drawn on the table ("T4"). */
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
    /** One short line of live info ("42m", "3/4", "19:15", "₹540"); the first line is used. */
    readonly lines?: readonly string[];
    /** Guests seated (fills that many chairs); null with a seated tone fills them all. */
    readonly guests?: number | null;
    readonly turn?: number | null;
    /** Past the turn time: the info chip turns to the warning tone. */
    readonly over?: boolean;
    readonly fits?: boolean;
    readonly dimmed?: boolean;
    /**
     * A guest call from the table QR: a badge at the table's top-right with
     * the type icon and the wait ("1:20"). `late` (past 2 min) is the warning
     * tone, `taken` (someone is on the way) is quiet. Put the call in the
     * table's `description` too: the badge is decorative.
     */
    readonly call?: CanvasCall | null;
  }

  export interface CanvasCall {
    readonly icon: IconName;
    readonly text: string;
    readonly tone: 'open' | 'late' | 'taken';
  }
</script>

<script lang="ts">
  import { CHAIR, chairPositions } from '@ocopus/domain/browser';
  import { cn } from '../utils';
  import SvgGlyph from './SvgGlyph.svelte';

  /**
   * One table in SVG layout units (tables-brief §4.2): a body filled with
   * its status colour (soft tokens, so light and dark both hold), one seat
   * per cover drawn filled when taken and outlined when free, the number
   * large and upright, one line of live info in a chip when there's room,
   * and a status icon so the plan reads in grayscale too. `px` is layout
   * units per screen pixel: text and strokes stay a constant screen size.
   */
  interface Props {
    table: CanvasTable;
    px: number;
    /** The editor draws every table neutral, with its seat count. */
    neutral?: boolean;
    selected?: boolean;
    seating?: boolean;
    /**
     * Draw the body (table, seats, rings), the text (number, info chip, icon) or both.
     * The canvas draws text in its own layer above every table, outside the table's
     * button, so the button's name is its label alone (WCAG 2.5.3).
     */
    part?: 'all' | 'body' | 'text';
  }

  let {
    table: t,
    px,
    neutral = false,
    selected = false,
    seating = false,
    part = 'all',
  }: Props = $props();

  const tone = $derived<CanvasTone>(neutral ? 'free' : t.tone);
  const chairs = $derived(
    chairPositions(t.shape, t.capacity, { width: t.width, height: t.height }, t.seatLayout),
  );
  const taken = $derived(
    neutral
      ? 0
      : tone === 'seated' || tone === 'paying' || tone === 'attention'
        ? (t.guests ?? t.capacity)
        : 0,
  );
  const round = $derived(t.shape === 'round' || t.shape === 'oval' || t.shape === 'high_top');
  const minSide = $derived(Math.min(t.width, t.height) / px);
  /** Room for the info chip under the number. */
  const roomy = $derived(minSide >= 44);
  const iconRoom = $derived(minSide >= 84 && !neutral);
  const fs = (n: number) => n * px;
  const info = $derived(
    neutral ? (roomy ? `${t.capacity} seats` : null) : roomy ? (t.lines?.[0] ?? null) : null,
  );

  const body: Record<CanvasTone, string> = {
    free: 'fill-card stroke-foreground/30 dark:fill-muted',
    seated: 'fill-accent stroke-primary',
    booked: 'fill-info-soft stroke-info',
    paying: 'fill-warning-soft stroke-warning',
    attention: 'fill-destructive-soft stroke-destructive',
    out: 'fill-muted stroke-border',
  };
  const seatOn: Record<CanvasTone, string> = {
    free: 'fill-muted-foreground/40 stroke-muted-foreground/40',
    seated: 'fill-primary stroke-primary',
    booked: 'fill-info stroke-info',
    paying: 'fill-warning stroke-warning',
    attention: 'fill-destructive stroke-destructive',
    out: 'fill-muted-foreground/30 stroke-muted-foreground/30',
  };
  const seatOff: Record<CanvasTone, string> = {
    free: 'fill-card stroke-muted-foreground/45',
    seated: 'fill-card stroke-primary/60',
    booked: 'fill-card stroke-info/60',
    paying: 'fill-card stroke-warning/60',
    attention: 'fill-card stroke-destructive/60',
    out: 'fill-muted stroke-border',
  };
  const ink: Record<CanvasTone, string> = {
    free: 'fill-foreground',
    seated: 'fill-accent-foreground',
    booked: 'fill-info-soft-foreground',
    paying: 'fill-warning-soft-foreground',
    attention: 'fill-destructive-soft-foreground',
    out: 'fill-muted-foreground',
  };
  const icon: Record<CanvasTone, IconName> = {
    free: 'check-circle',
    seated: 'party',
    booked: 'reservations',
    paying: 'cash',
    attention: 'late',
    out: 'forbidden',
  };
  const chipW = $derived(info ? Math.max(30, info.length * 7.2 + 14) : 0);

  // The call badge sits on the top-right of the table's rotated bounds.
  const callW = $derived(t.call ? 30 + t.call.text.length * 7 : 0);
  const bounds = $derived.by(() => {
    const r = (t.rotation * Math.PI) / 180;
    const c = Math.abs(Math.cos(r));
    const s = Math.abs(Math.sin(r));
    return {
      hw: (t.width / 2) * c + (t.height / 2) * s,
      hh: (t.width / 2) * s + (t.height / 2) * c,
    };
  });
  const callFill = { open: 'fill-foreground', late: 'fill-warning', taken: 'fill-card' } as const;
  const callInk = {
    open: 'fill-background text-background',
    late: 'fill-warning-foreground text-warning-foreground',
    taken: 'fill-muted-foreground text-muted-foreground',
  } as const;
</script>

<g
  transform="translate({t.x} {t.y})"
  class={cn('transition-opacity', (t.dimmed || (seating && !t.fits)) && 'opacity-30')}
>
  {#if part !== 'text'}
    <g transform="rotate({t.rotation})" class={cn(selected && 'drop-shadow-lg')}>
      {#each chairs as c, i (i)}
        {@const on = i < taken}
        <g transform="translate({c.x} {c.y}) rotate({c.angle})">
          {#if c.kind === 'bench'}
            <rect
              x={-(c.length ?? t.width) / 2}
              y={-CHAIR.depth / 2}
              width={c.length ?? t.width}
              height={CHAIR.depth}
              rx={8}
              class={on ? seatOn[tone] : seatOff[tone]}
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          {:else if c.kind === 'stool'}
            <circle
              r={CHAIR.stool / 2}
              class={on ? seatOn[tone] : seatOff[tone]}
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          {:else}
            <rect
              x={-CHAIR.width / 2}
              y={-CHAIR.depth / 2}
              width={CHAIR.width}
              height={CHAIR.depth}
              rx={7}
              class={on ? seatOn[tone] : seatOff[tone]}
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          {/if}
        </g>
      {/each}
      {#if round}
        <ellipse
          rx={t.width / 2}
          ry={t.height / 2}
          class={body[tone]}
          stroke-width={tone === 'free' ? 1.5 : 2}
          vector-effect="non-scaling-stroke"
        />
      {:else}
        <rect
          x={-t.width / 2}
          y={-t.height / 2}
          width={t.width}
          height={t.height}
          rx={t.shape === 'booth' ? 8 : 12}
          class={body[tone]}
          stroke-width={tone === 'free' ? 1.5 : 2}
          vector-effect="non-scaling-stroke"
        />
      {/if}
      {#if tone === 'out'}
        <clipPath id="clip-{t.id}">
          {#if round}<ellipse rx={t.width / 2} ry={t.height / 2} />{:else}<rect
              x={-t.width / 2}
              y={-t.height / 2}
              width={t.width}
              height={t.height}
              rx={12}
            />{/if}
        </clipPath>
        <g
          clip-path="url(#clip-{t.id})"
          class="stroke-muted-foreground/25"
          stroke-width="1"
          vector-effect="non-scaling-stroke"
        >
          {#each Array.from({ length: Math.ceil((t.width + t.height) / 12) }, (_, i) => i) as i (i)}
            <line
              x1={-t.width / 2 + i * 12 - t.height}
              y1={t.height / 2}
              x2={-t.width / 2 + i * 12}
              y2={-t.height / 2}
              vector-effect="non-scaling-stroke"
            />
          {/each}
        </g>
      {/if}
    </g>
    {#if selected}
      {#if round}
        <ellipse
          rx={t.width / 2 + fs(7)}
          ry={t.height / 2 + fs(7)}
          transform="rotate({t.rotation})"
          class="fill-none stroke-ring"
          stroke-width="3"
          vector-effect="non-scaling-stroke"
        />
      {:else}
        <rect
          x={-t.width / 2 - fs(7)}
          y={-t.height / 2 - fs(7)}
          width={t.width + fs(14)}
          height={t.height + fs(14)}
          rx={16}
          transform="rotate({t.rotation})"
          class="fill-none stroke-ring"
          stroke-width="3"
          vector-effect="non-scaling-stroke"
        />
      {/if}
    {/if}
    {#if seating && t.fits}
      <rect
        x={-t.width / 2 - fs(11)}
        y={-t.height / 2 - fs(11)}
        width={t.width + fs(22)}
        height={t.height + fs(22)}
        rx={18}
        transform="rotate({t.rotation})"
        class="fill-none stroke-primary"
        stroke-width="2"
        stroke-dasharray="6 5"
        vector-effect="non-scaling-stroke"
      />
    {/if}
  {/if}
  {#if part !== 'body'}
    <!-- Upright, constant-size text: the number, then one chip of live info. Hidden from
       assistive tech: the table's own label says all of it in words ("seated 42 minutes"). -->
    <g text-anchor="middle" style="font-variant-numeric: tabular-nums" aria-hidden="true">
      {#if iconRoom}
        <SvgGlyph
          name={icon[tone]}
          x={-fs(7)}
          y={-fs(info ? 31 : 25)}
          size={fs(14)}
          class={cn(ink[tone], 'opacity-70')}
        />
      {/if}
      <text
        y={info ? fs(iconRoom ? 2 : -1) : fs(iconRoom ? 9 : 6)}
        font-size={fs(minSide < 40 ? 13 : minSide < 64 ? 15 : 17)}
        font-weight="700"
        class={ink[tone]}>{t.label}</text
      >
      {#if info}
        <rect
          x={-fs(chipW) / 2}
          y={fs(iconRoom ? 8 : 5)}
          width={fs(chipW)}
          height={fs(18)}
          rx={fs(9)}
          class={t.over && !neutral ? 'fill-warning' : 'fill-background/70'}
        />
        <text
          y={fs(iconRoom ? 21 : 18)}
          font-size={fs(11.5)}
          font-weight="600"
          class={t.over && !neutral ? 'fill-warning-foreground' : ink[tone]}>{info}</text
        >
      {/if}
    </g>
    {#if t.call && !neutral}
      <g
        transform="translate({bounds.hw - fs(callW) / 2 + fs(6)} {-bounds.hh - fs(4)})"
        aria-hidden="true"
        data-call-badge
      >
        <rect
          x={-fs(callW) / 2}
          y={-fs(11)}
          width={fs(callW)}
          height={fs(22)}
          rx={fs(11)}
          class={cn(callFill[t.call.tone], t.call.tone === 'taken' && 'stroke-border')}
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <SvgGlyph
          name={t.call.icon}
          x={-fs(callW) / 2 + fs(6)}
          y={-fs(7)}
          size={fs(14)}
          class={callInk[t.call.tone]}
        />
        <text
          x={-fs(callW) / 2 + fs(24)}
          y={fs(4.5)}
          font-size={fs(11.5)}
          font-weight="700"
          text-anchor="start"
          style="font-variant-numeric: tabular-nums"
          class={callInk[t.call.tone]}>{t.call.text}</text
        >
      </g>
    {/if}
  {/if}
</g>
