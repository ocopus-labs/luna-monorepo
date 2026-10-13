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
  import { FIXTURE_LABELS, type FloorFixtureKind } from '@ocopus/domain/browser';

  /**
   * A room fixture drawn as a quiet architectural shape (tables-brief §4.2):
   * walls as solid 6-unit strokes, door swings, windows, and counters, the
   * pass, pillars, plants, stairs and restrooms with a muted fill and a
   * hairline at most. Labels are sized to fit inside their fixture and hide
   * rather than clip or collide when the zoom makes them too small.
   */
  interface Props {
    fixture: CanvasFixture;
    px: number;
    selected?: boolean;
    /**
     * The shape, its label, or both. The canvas draws every fixture's label in
     * a layer above all fixtures, so a door drawn over an entrance can't hide it.
     */
    part?: 'all' | 'shape' | 'text';
  }
  let { fixture: f, px, selected = false, part = 'all' }: Props = $props();

  const hw = $derived(f.width / 2);
  const hh = $derived(f.height / 2);
  const LABELLED = [
    'bar_counter',
    'service_counter',
    'kitchen_pass',
    'cashier',
    'restroom',
    'entrance',
    'stairs',
    'zone',
    'label',
  ];
  const text = $derived(
    f.label ?? (LABELLED.includes(f.kind) ? FIXTURE_LABELS[f.kind as FloorFixtureKind] : null),
  );
  /** The longer side is the text's run; vertical fixtures read along their length. */
  const vertical = $derived(f.kind !== 'zone' && f.height > f.width * 1.4);
  const run = $derived(vertical ? f.height : f.width);
  const depth = $derived(vertical ? f.width : f.height);
  /** Font size in layout units that fits the run and the depth (with padding); null = hide. */
  const fontUnits = $derived.by(() => {
    if (!text) return null;
    if (f.kind === 'zone') {
      const size = Math.min(12 * px, 22);
      return size / px >= 9 ? size : null;
    }
    const byRun = (run - 12) / (text.length * 0.62);
    const want = 12 * px;
    // An entrance is a thin threshold: its label is a tag on it, sized by the run alone.
    const byDepth = f.kind === 'entrance' ? Infinity : depth * 0.62;
    const size = Math.min(want, byRun, byDepth);
    return size / px >= 9 ? size : null;
  });
  /** The entrance tag's width and height in layout units (text plus padding, never wider than the fixture). */
  const tag = $derived(
    f.kind === 'entrance' && text && fontUnits
      ? { w: Math.min(run, text.length * fontUnits * 0.62 + 12 * px), h: fontUnits + 8 * px }
      : null,
  );
  const wallW = 6;
  const stroke = { 'vector-effect': 'non-scaling-stroke' } as const;
</script>

<g transform="translate({f.x} {f.y}) rotate({f.rotation})">
  {#if part === 'text'}
    <!-- label only (below) -->
  {:else if f.kind === 'wall'}
    {#if f.width >= f.height}
      <line
        x1={-hw}
        y1="0"
        x2={hw}
        y2="0"
        class="stroke-foreground/60"
        stroke-width={wallW}
        stroke-linecap="square"
      />
    {:else}
      <line
        x1="0"
        y1={-hh}
        x2="0"
        y2={hh}
        class="stroke-foreground/60"
        stroke-width={wallW}
        stroke-linecap="square"
      />
    {/if}
  {:else if f.kind === 'window'}
    <line
      x1={-hw}
      y1={-2}
      x2={hw}
      y2={-2}
      class="stroke-foreground/45"
      stroke-width="1.25"
      {...stroke}
    />
    <line
      x1={-hw}
      y1={2}
      x2={hw}
      y2={2}
      class="stroke-foreground/45"
      stroke-width="1.25"
      {...stroke}
    />
  {:else if f.kind === 'door'}
    <!-- Hinge at the bottom-left; the leaf swings up and right. -->
    <line
      x1={-hw}
      y1={hh}
      x2={-hw}
      y2={-hh}
      class="stroke-foreground/55"
      stroke-width="2"
      {...stroke}
    />
    <path
      d="M {-hw} {-hh} A {f.width} {f.height} 0 0 1 {hw} {hh}"
      class="fill-none stroke-foreground/30"
      stroke-width="1"
      stroke-dasharray="4 4"
      {...stroke}
    />
  {:else if f.kind === 'pillar'}
    <rect
      x={-hw}
      y={-hh}
      width={f.width}
      height={f.height}
      rx={3}
      class="fill-muted-foreground/35"
    />
  {:else if f.kind === 'plant'}
    <circle r={Math.min(hw, hh)} class="fill-success-soft" />
    <circle r={Math.min(hw, hh) * 0.45} class="fill-success/30" />
  {:else if f.kind === 'stairs'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={4} class="fill-muted" />
    {#each Array.from({ length: Math.max(2, Math.floor(f.height / 22)) }, (_, i) => i) as i (i)}
      {@const n = Math.max(2, Math.floor(f.height / 22))}
      <line
        x1={-hw + 6}
        y1={-hh + ((i + 1) * f.height) / (n + 1)}
        x2={hw - 6}
        y2={-hh + ((i + 1) * f.height) / (n + 1)}
        class="stroke-border"
        stroke-width="1"
        {...stroke}
      />
    {/each}
  {:else if f.kind === 'zone'}
    <rect
      x={-hw}
      y={-hh}
      width={f.width}
      height={f.height}
      rx={16}
      class="fill-foreground/[0.025] stroke-foreground/20"
      stroke-width="1"
      stroke-dasharray="8 6"
      {...stroke}
    />
  {:else if f.kind === 'label'}
    <!-- text only -->
  {:else if f.kind === 'restroom'}
    <rect
      x={-hw}
      y={-hh}
      width={f.width}
      height={f.height}
      rx={8}
      class="fill-muted/80 stroke-border/70"
      stroke-width="1"
      stroke-dasharray="5 4"
      {...stroke}
    />
  {:else if f.kind === 'entrance'}
    <rect x={-hw} y={-hh} width={f.width} height={f.height} rx={hh} class="fill-muted" />
  {:else}
    <!-- Bar and service counters, the kitchen pass, the cashier -->
    <rect
      x={-hw}
      y={-hh}
      width={f.width}
      height={f.height}
      rx={8}
      class="fill-muted stroke-border/70"
      stroke-width="1"
      {...stroke}
    />
  {/if}
  {#if selected && part !== 'text'}
    <rect
      x={-hw - 4 * px}
      y={-hh - 4 * px}
      width={f.width + 8 * px}
      height={f.height + 8 * px}
      rx={6}
      class="fill-none stroke-ring"
      stroke-width="2"
      {...stroke}
    />
  {/if}
  {#if text && fontUnits && part !== 'shape'}
    {#if tag}
      <g transform="rotate({vertical ? -90 : 0})">
        <rect
          x={-tag.w / 2}
          y={-tag.h / 2}
          width={tag.w}
          height={tag.h}
          rx={tag.h / 2}
          class="fill-card stroke-border"
          stroke-width="1"
          {...stroke}
        />
        <text
          y={fontUnits * 0.36}
          text-anchor="middle"
          font-size={fontUnits}
          font-weight="600"
          class="fill-muted-foreground">{text}</text
        >
      </g>
    {:else if f.kind === 'zone'}
      <text
        x={-hw + 12}
        y={-hh + fontUnits + 8}
        font-size={fontUnits}
        font-weight="600"
        letter-spacing={fontUnits * 0.08}
        class="fill-muted-foreground/80"
        transform={f.rotation
          ? `rotate(${-f.rotation} ${-hw + 12} ${-hh + fontUnits + 8})`
          : undefined}>{text}</text
      >
    {:else}
      <g transform="rotate({vertical ? -90 : 0})">
        <text
          y={fontUnits * 0.36}
          text-anchor="middle"
          font-size={fontUnits}
          font-weight={f.kind === 'label' ? 600 : 500}
          class="fill-muted-foreground">{text}</text
        >
      </g>
    {/if}
  {/if}
</g>
