<script lang="ts" module>
  export interface CanvasFixture {
    readonly id: string;
    readonly kind: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly rotation: number;
    readonly label?: string | null;
    /** A semantic colour key (`FLOOR_FIXTURE_COLORS`); null = the kind's default. */
    readonly color?: string | null;
  }
</script>

<script lang="ts">
  import { FIXTURE_LABELS, type FloorFixtureKind } from '@ocopus/domain';
  import { cn } from '../utils';

  /**
   * A room fixture drawn as a quiet architectural shape (tables-brief §4.1):
   * walls as thick lines, door swings, windows as double lines, counters and
   * the kitchen pass as filled bands, pillars, plants, stairs, restrooms,
   * the entrance, free labels and dashed zones. Semantic tokens only, so the
   * room stays calm in light and dark and the tables stand out.
   */
  interface Props {
    fixture: CanvasFixture;
    px: number;
    selected?: boolean;
  }
  let { fixture: f, px, selected = false }: Props = $props();

  const hw = $derived(f.width / 2);
  const hh = $derived(f.height / 2);
  const text = $derived(f.label ?? (['bar_counter', 'service_counter', 'kitchen_pass', 'cashier', 'restroom', 'entrance', 'stairs'].includes(f.kind) ? FIXTURE_LABELS[f.kind as FloorFixtureKind] : null));
  const fs = (n: number) => n * px;
  const stroke = { 'vector-effect': 'non-scaling-stroke' } as const;
</script>

<g transform="translate({f.x} {f.y}) rotate({f.rotation})" class="text-muted-foreground">
  {#if f.kind === 'wall'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={Math.min(3, hh)} class="fill-foreground/55" />
  {:else if f.kind === 'window'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} class="fill-card stroke-foreground/45" stroke-width="1.5" {...stroke} />
    <line x1={-hw} y1="0" x2={hw} y2="0" class="stroke-foreground/35" stroke-width="1" {...stroke} />
  {:else if f.kind === 'door'}
    <!-- Hinge at the bottom-left; the leaf swings up and right. -->
    <line x1={-hw} y1={hh} x2={-hw} y2={-hh} class="stroke-foreground/60" stroke-width="2" {...stroke} />
    <path d="M {-hw} {-hh} A {f.width} {f.height} 0 0 1 {hw} {hh}" class="fill-none stroke-foreground/35" stroke-width="1" stroke-dasharray="4 4" {...stroke} />
    <line x1={-hw} y1={hh} x2={hw} y2={hh} class="stroke-foreground/20" stroke-width="1" {...stroke} />
  {:else if f.kind === 'pillar'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={2} class="fill-foreground/35" />
  {:else if f.kind === 'plant'}
    <circle r={Math.min(hw, hh)} class="fill-success-soft stroke-success/40" stroke-width="1" {...stroke} />
    <circle r={Math.min(hw, hh) * 0.45} class="fill-success/25" />
  {:else if f.kind === 'stairs'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={4} class="fill-muted stroke-border" stroke-width="1" {...stroke} />
    {#each Array.from({ length: Math.max(2, Math.floor(f.height / 22)) }, (_, i) => i) as i (i)}
      <line x1={-hw} y1={-hh + (i + 1) * (f.height / (Math.max(2, Math.floor(f.height / 22)) + 1))} x2={hw} y2={-hh + (i + 1) * (f.height / (Math.max(2, Math.floor(f.height / 22)) + 1))} class="stroke-border" stroke-width="1" {...stroke} />
    {/each}
  {:else if f.kind === 'zone'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={14} class="fill-foreground/[0.025] stroke-foreground/25" stroke-width="1.25" stroke-dasharray="8 6" {...stroke} />
  {:else if f.kind === 'label'}
    <!-- text only -->
  {:else if f.kind === 'entrance'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={hh} class="fill-muted stroke-border" stroke-width="1" {...stroke} />
  {:else if f.kind === 'restroom'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={6} class="fill-muted/70 stroke-border" stroke-width="1" stroke-dasharray="5 4" {...stroke} />
  {:else}
    <!-- Counters, the kitchen pass, the cashier -->
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={6} class="fill-muted stroke-foreground/25" stroke-width="1.25" {...stroke} />
  {/if}
  {#if selected}
    <rect x={-hw - fs(4)} y={-hh - fs(4)} width={f.width + fs(8)} height={f.height + fs(8)} rx={6} class="fill-none stroke-ring" stroke-width="2" {...stroke} />
  {/if}
  {#if text}
    <g transform="rotate({-f.rotation})">
      <text
        y={f.kind === 'zone' ? -hh + fs(18) : fs(4)}
        x={f.kind === 'zone' ? -hw + fs(12) : 0}
        text-anchor={f.kind === 'zone' ? 'start' : 'middle'}
        font-size={fs(f.kind === 'label' || f.kind === 'zone' ? 13 : 11.5)}
        font-weight={f.kind === 'label' || f.kind === 'zone' ? 600 : 500}
        class={cn(f.kind === 'label' || f.kind === 'zone' ? 'fill-muted-foreground' : 'fill-muted-foreground')}
        letter-spacing={f.kind === 'zone' ? fs(0.6) : 0}
      >{text}</text>
    </g>
  {/if}
</g>
