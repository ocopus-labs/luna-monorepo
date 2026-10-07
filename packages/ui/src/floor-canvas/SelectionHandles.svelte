<script lang="ts" module>
  export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
  export const HANDLES: readonly { id: Handle; sx: -1 | 0 | 1; sy: -1 | 0 | 1 }[] = [
    { id: 'nw', sx: -1, sy: -1 },
    { id: 'n', sx: 0, sy: -1 },
    { id: 'ne', sx: 1, sy: -1 },
    { id: 'e', sx: 1, sy: 0 },
    { id: 'se', sx: 1, sy: 1 },
    { id: 's', sx: 0, sy: 1 },
    { id: 'sw', sx: -1, sy: 1 },
    { id: 'w', sx: -1, sy: 0 },
  ];
</script>

<script lang="ts">
  /**
   * Resize and rotate handles for one selected object (tables-brief §4.5;
   * T14): eight square handles on the rotated frame and a round rotate
   * handle above it, a constant screen size at any zoom. Multi-selection
   * draws only the shared frame (`handles = false`). Pointer-only; the
   * keyboard path is the properties panel and the arrow keys.
   */
  interface Props {
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    px: number;
    handles?: boolean;
    onresize?: (event: PointerEvent, handle: Handle) => void;
    onrotate?: (event: PointerEvent) => void;
  }
  let { x, y, width, height, rotation, px, handles = true, onresize, onrotate }: Props = $props();
  const h = $derived(9 * px);
  const pad = $derived(6 * px);
  const cursor: Record<Handle, string> = {
    nw: 'nwse-resize',
    se: 'nwse-resize',
    ne: 'nesw-resize',
    sw: 'nesw-resize',
    n: 'ns-resize',
    s: 'ns-resize',
    e: 'ew-resize',
    w: 'ew-resize',
  };
</script>

<g transform="translate({x} {y}) rotate({rotation})" aria-hidden="true">
  <rect
    x={-width / 2 - pad}
    y={-height / 2 - pad}
    width={width + pad * 2}
    height={height + pad * 2}
    class="fill-none stroke-primary"
    stroke-width="1.5"
    vector-effect="non-scaling-stroke"
    pointer-events="none"
  />
  {#if handles}
    <line x1="0" y1={-height / 2 - pad} x2="0" y2={-height / 2 - pad - 22 * px} class="stroke-primary" stroke-width="1.5" vector-effect="non-scaling-stroke" />
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <circle
      cx="0"
      cy={-height / 2 - pad - 26 * px}
      r={6 * px}
      class="cursor-grab fill-card stroke-primary"
      stroke-width="1.5"
      vector-effect="non-scaling-stroke"
      data-handle="rotate"
      onpointerdown={(e) => onrotate?.(e)}
    />
    {#each HANDLES as hd (hd.id)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <rect
        x={hd.sx * (width / 2 + pad) - h / 2}
        y={hd.sy * (height / 2 + pad) - h / 2}
        width={h}
        height={h}
        rx={2 * px}
        class="fill-card stroke-primary"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
        style:cursor={cursor[hd.id]}
        data-handle={hd.id}
        onpointerdown={(e) => onresize?.(e, hd.id)}
      />
    {/each}
  {/if}
</g>
