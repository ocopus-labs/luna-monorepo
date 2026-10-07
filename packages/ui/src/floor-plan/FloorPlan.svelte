<script lang="ts" module>
  export type FloorTone = 'free' | 'seated' | 'booked' | 'out';

  export interface FloorTable {
    readonly id: string;
    /** Short label drawn on the tile ("T4"). */
    readonly label: string;
    /** Full accessible name, status included ("T4, seated 42 minutes, ₹540 running"). */
    readonly description: string;
    readonly shape: string;
    readonly capacity: number;
    /** Centre, in canvas units. */
    readonly x: number;
    readonly y: number;
    readonly tone: FloorTone;
    /** Up to two short lines under the label ("42 m", "₹540"). */
    readonly lines?: readonly string[];
    /** Seated: elapsed share of the turn time (0…1). */
    readonly turn?: number | null;
    /** Past the turn time: the bar and first line turn to the warning token. */
    readonly over?: boolean;
    /** Edit mode: a save in flight or failed. */
    readonly save?: 'saving' | 'failed' | null;
    /** Seating mode: this table fits the party. */
    readonly fits?: boolean;
    /** Highlight filter: shown faded. */
    readonly dimmed?: boolean;
  }

  export interface FloorCanvas {
    readonly width: number;
    readonly height: number;
    readonly step: number;
    readonly margin: number;
  }

  /** Tile footprint in canvas units (mirrors `@ocopus/domain` `tableFootprint`). */
  export function footprint(shape: string, capacity: number): { width: number; height: number } {
    const c = Math.max(1, capacity);
    if (shape === 'rectangle' || shape === 'oval') {
      if (c <= 4) return { width: 140, height: 90 };
      if (c <= 6) return { width: 180, height: 90 };
      if (c <= 8) return { width: 220, height: 100 };
      return { width: 260, height: 110 };
    }
    const side = c <= 2 ? 80 : c <= 4 ? 100 : c <= 6 ? 120 : 140;
    return { width: side, height: side };
  }
</script>

<script lang="ts">
  import { cn } from '../utils';

  /**
   * The floor plan (tables-brief §4.1–§4.5; PRD 05 TBL-FR-41..43). Draws each
   * table at its stored centre and shape inside a fixed-aspect canvas that
   * fits its container, with chairs, the status in words and a turn bar.
   * Tiles are real buttons, so the plan is a list of controls to assistive
   * tech. Three modes:
   * - `view`: select a table (click, Enter); arrows move focus to the
   *   nearest table in that direction.
   * - `seat`: only tables with `fits` are selectable; the rest fade.
   * - `edit`: drag (pointer or touch) or pick up with Space / Enter, move
   *   with the arrows (Shift: 5 steps), drop with Enter, cancel with Escape.
   *   Moves snap to the grid, stay inside the canvas and never overlap;
   *   each drop calls `onmove` once. Every step is announced.
   */
  interface Props {
    tables: readonly FloorTable[];
    canvas?: FloorCanvas;
    mode?: 'view' | 'seat' | 'edit';
    selectedId?: string | null;
    /** Accessible name of the plan ("Main hall floor plan"). */
    label: string;
    onselect?: (id: string) => void;
    onmove?: (id: string, x: number, y: number) => void;
    /** A fixed scale instead of fitting the container (tests, print). */
    fixedScale?: number | null;
    class?: string;
  }

  let {
    tables,
    canvas = { width: 1200, height: 800, step: 20, margin: 50 },
    mode = 'view',
    selectedId = null,
    label,
    onselect,
    onmove,
    fixedScale = null,
    class: className,
  }: Props = $props();

  let boxWidth = $state(0);
  let boxHeight = $state(0);
  const scale = $derived(
    fixedScale ?? (boxWidth && boxHeight ? Math.min(boxWidth / canvas.width, boxHeight / canvas.height) : 0),
  );
  const drawnWidth = $derived(canvas.width * scale);
  const drawnHeight = $derived(canvas.height * scale);

  /** Local position overrides while dragging or keyboard-moving. */
  let moving = $state<{ id: string; x: number; y: number; from: { x: number; y: number }; via: 'key' | 'pointer'; blocked: boolean } | null>(null);
  let announcement = $state('');
  const buttons: Record<string, HTMLButtonElement | null> = {};

  const at = (t: FloorTable) => (moving && moving.id === t.id ? { x: moving.x, y: moving.y } : { x: t.x, y: t.y });

  function snap(v: number, min: number, max: number) {
    const s = Math.round(v / canvas.step) * canvas.step;
    return Math.min(max, Math.max(min, s));
  }

  function clamp(t: FloorTable, x: number, y: number) {
    const f = footprint(t.shape, t.capacity);
    const minX = Math.max(canvas.margin, f.width / 2);
    const minY = Math.max(canvas.margin, f.height / 2);
    return {
      x: snap(x, minX, canvas.width - minX),
      y: snap(y, minY, canvas.height - minY),
    };
  }

  function overlaps(t: FloorTable, x: number, y: number): FloorTable | null {
    const f = footprint(t.shape, t.capacity);
    for (const o of tables) {
      if (o.id === t.id) continue;
      const g = footprint(o.shape, o.capacity);
      const gap = 8;
      if (Math.abs(o.x - x) < (f.width + g.width) / 2 + gap && Math.abs(o.y - y) < (f.height + g.height) / 2 + gap) {
        return o;
      }
    }
    return null;
  }

  const cell = (x: number, y: number) =>
    `row ${Math.round(y / canvas.step)}, column ${Math.round(x / canvas.step)}`;

  // ── Chairs ───────────────────────────────────────────────────────────
  function chairs(t: FloorTable): { left: number; top: number; w: number; h: number; r: number }[] {
    const f = footprint(t.shape, t.capacity);
    const c = Math.max(1, t.capacity);
    const out: { left: number; top: number; w: number; h: number; r: number }[] = [];
    const gap = 6;
    const len = 18;
    const thick = 7;
    if (t.shape === 'round') {
      const n = Math.min(c, 10);
      const r = f.width / 2 + gap + thick / 2;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 - Math.PI / 2;
        out.push({ left: f.width / 2 + Math.cos(a) * r, top: f.height / 2 + Math.sin(a) * r, w: len, h: thick, r: (a * 180) / Math.PI + 90 });
      }
      return out;
    }
    const long = t.shape === 'rectangle' || t.shape === 'oval';
    const counts = { top: 0, bottom: 0, left: 0, right: 0 };
    if (long) {
      const ends = c >= 6 ? 1 : 0;
      counts.left = ends;
      counts.right = ends;
      const rest = c - ends * 2;
      counts.top = Math.min(4, Math.ceil(rest / 2));
      counts.bottom = Math.min(4, Math.floor(rest / 2));
    } else {
      const order = ['top', 'bottom', 'left', 'right'] as const;
      for (let i = 0; i < Math.min(c, 8); i++) counts[order[i % 4]!]++;
    }
    const sides = (Object.keys(counts) as ('top' | 'bottom' | 'left' | 'right')[]).map((side) => ({
      side,
      count: counts[side],
    }));
    for (const { count, side } of sides) {
      const horizontal = side === 'top' || side === 'bottom';
      const span = horizontal ? f.width : f.height;
      for (let i = 0; i < count; i++) {
        const pos = (span * (i + 1)) / (count + 1);
        if (side === 'top') out.push({ left: pos, top: -gap - thick / 2, w: len, h: thick, r: 0 });
        if (side === 'bottom') out.push({ left: pos, top: f.height + gap + thick / 2, w: len, h: thick, r: 0 });
        if (side === 'left') out.push({ left: -gap - thick / 2, top: pos, w: len, h: thick, r: 90 });
        if (side === 'right') out.push({ left: f.width + gap + thick / 2, top: pos, w: len, h: thick, r: 90 });
      }
    }
    return out;
  }

  // ── Selection and focus ──────────────────────────────────────────────
  const selectable = (t: FloorTable) => mode !== 'seat' || t.fits === true;

  function nearest(from: FloorTable, dx: number, dy: number): FloorTable | null {
    let best: FloorTable | null = null;
    let score = Infinity;
    for (const t of tables) {
      if (t.id === from.id || !selectable(t)) continue;
      const vx = t.x - from.x;
      const vy = t.y - from.y;
      const along = vx * dx + vy * dy;
      if (along <= 0) continue;
      const across = Math.abs(vx * dy - vy * dx);
      const s = along + across * 2;
      if (s < score) {
        score = s;
        best = t;
      }
    }
    return best;
  }

  function onKey(event: KeyboardEvent, t: FloorTable) {
    const dir: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    if (mode === 'edit') {
      if (moving && moving.id === t.id && moving.via === 'key') {
        if (event.key in dir) {
          event.preventDefault();
          const [dx, dy] = dir[event.key]!;
          const n = event.shiftKey ? 5 : 1;
          const next = clamp(t, moving.x + dx * n * canvas.step, moving.y + dy * n * canvas.step);
          const hit = overlaps(t, next.x, next.y);
          moving = { ...moving, ...next, blocked: !!hit };
          announcement = hit ? `${t.label} ${cell(next.x, next.y)}, overlaps ${hit.label}` : `${t.label} ${cell(next.x, next.y)}`;
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          drop(t);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          moving = null;
          announcement = `${t.label} move cancelled`;
        }
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        moving = { id: t.id, x: t.x, y: t.y, from: { x: t.x, y: t.y }, via: 'key', blocked: false };
        announcement = `Picked up ${t.label}. Arrow keys move it, Enter drops, Escape cancels.`;
        onselect?.(t.id);
      }
      return;
    }
    if (event.key in dir) {
      event.preventDefault();
      const [dx, dy] = dir[event.key]!;
      const next = nearest(t, dx, dy);
      if (next) buttons[next.id]?.focus();
    }
  }

  function drop(t: FloorTable) {
    if (!moving) return;
    const m = moving;
    moving = null;
    if (m.blocked) {
      announcement = `${t.label} can't go there; it went back`;
      return;
    }
    if (m.x === m.from.x && m.y === m.from.y) {
      announcement = `${t.label} dropped where it was`;
      return;
    }
    announcement = `${t.label} moved to ${cell(m.x, m.y)}`;
    onmove?.(t.id, m.x, m.y);
  }

  // ── Pointer drag (edit mode) ────────────────────────────────────────
  let canvasEl = $state<HTMLDivElement | null>(null);
  let grab = { dx: 0, dy: 0, startX: 0, startY: 0, moved: false };

  function toCanvas(event: PointerEvent) {
    const rect = canvasEl!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  }

  function onPointerDown(event: PointerEvent, t: FloorTable) {
    if (mode !== 'edit' || !canvasEl || !scale || event.button !== 0) return;
    const p = toCanvas(event);
    grab = { dx: p.x - t.x, dy: p.y - t.y, startX: event.clientX, startY: event.clientY, moved: false };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    moving = { id: t.id, x: t.x, y: t.y, from: { x: t.x, y: t.y }, via: 'pointer', blocked: false };
  }

  function onPointerMove(event: PointerEvent, t: FloorTable) {
    if (!moving || moving.id !== t.id || moving.via !== 'pointer') return;
    if (!grab.moved && Math.hypot(event.clientX - grab.startX, event.clientY - grab.startY) < 4) return;
    grab.moved = true;
    const p = toCanvas(event);
    const next = clamp(t, p.x - grab.dx, p.y - grab.dy);
    moving = { ...moving, ...next, blocked: !!overlaps(t, next.x, next.y) };
  }

  function onPointerUp(t: FloorTable) {
    if (!moving || moving.id !== t.id || moving.via !== 'pointer') return;
    if (!grab.moved) {
      moving = null;
      onselect?.(t.id);
      return;
    }
    drop(t);
  }

  function onClick(t: FloorTable) {
    if (mode === 'edit') return;
    if (!selectable(t)) return;
    onselect?.(t.id);
  }

  const toneClass: Record<FloorTone, string> = {
    free: 'border border-border bg-card text-foreground',
    seated: 'border-[1.5px] border-primary bg-primary/10 text-foreground',
    booked: 'border border-info/60 bg-info-soft text-info-soft-foreground',
    out: 'border border-border bg-muted text-muted-foreground floor-hatch',
  };
  const chairClass: Record<FloorTone, string> = {
    free: 'bg-border',
    seated: 'bg-primary/35',
    booked: 'bg-info/35',
    out: 'bg-muted-foreground/20',
  };
</script>

<div
  class={cn('relative h-full w-full min-h-0', className)}
  bind:clientWidth={boxWidth}
  bind:clientHeight={boxHeight}
>
  <div
    bind:this={canvasEl}
    role="group"
    aria-label={label}
    aria-roledescription="floor plan"
    class={cn(
      'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[20px] bg-muted/50 dark:bg-muted/30',
      mode === 'edit' && 'floor-grid ring-1 ring-border',
    )}
    style:width="{drawnWidth}px"
    style:height="{drawnHeight}px"
    style:--floor-step="{canvas.step * scale}px"
  >
    {#if scale > 0}
      {#each tables as t (t.id)}
        {@const f = footprint(t.shape, t.capacity)}
        {@const p = at(t)}
        {@const w = Math.max(48, f.width * scale)}
        {@const h = Math.max(48, f.height * scale)}
        {@const isMoving = moving?.id === t.id}
        {@const fade = t.dimmed || (mode === 'seat' && !t.fits)}
        {@const small = w < 64 || h < 64}
        <div
          class={cn(
            'absolute',
            isMoving ? 'z-20' : 'z-10 transition-[left,top] duration-75',
            fade && 'opacity-35',
          )}
          style:left="{p.x * scale - w / 2}px"
          style:top="{p.y * scale - h / 2}px"
          style:width="{w}px"
          style:height="{h}px"
        >
          {#if scale >= 0.45}
            {#each chairs(t) as c, i (i)}
              <span
                aria-hidden="true"
                class={cn('absolute rounded-full', chairClass[mode === 'edit' ? 'free' : t.tone])}
                style:left="{(c.left / f.width) * w - (c.w * scale) / 2}px"
                style:top="{(c.top / f.height) * h - (c.h * scale) / 2}px"
                style:width="{c.w * scale}px"
                style:height="{c.h * scale}px"
                style:transform="rotate({c.r}deg)"
              ></span>
            {/each}
          {/if}
          <button
            bind:this={buttons[t.id]}
            type="button"
            data-table-id={t.id}
            aria-label={t.description}
            aria-pressed={mode === 'edit' ? undefined : selectedId === t.id}
            aria-disabled={!selectable(t) ? 'true' : undefined}
            class={cn(
              'relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-1 text-center',
              'outline-offset-3 focus-visible:outline-3 focus-visible:outline-ring',
              t.shape === 'round' || t.shape === 'oval' ? 'rounded-full' : 'rounded-xl',
              toneClass[mode === 'edit' ? 'free' : t.tone],
              mode === 'edit' ? 'cursor-grab touch-none select-none active:cursor-grabbing' : 'cursor-pointer',
              !selectable(t) && 'cursor-not-allowed',
              selectedId === t.id && 'outline-3 outline-ring',
              mode === 'seat' && t.fits && 'outline-2 outline-dashed outline-primary',
              isMoving && 'shadow-md',
              isMoving && moving?.blocked && 'outline-2 outline-destructive',
            )}
            onclick={() => onClick(t)}
            onkeydown={(e) => onKey(e, t)}
            onpointerdown={(e) => onPointerDown(e, t)}
            onpointermove={(e) => onPointerMove(e, t)}
            onpointerup={() => onPointerUp(t)}
            onpointercancel={() => (moving = null)}
            onblur={() => {
              if (moving?.id === t.id && moving.via === 'key') moving = null;
            }}
          >
            <span class={cn('font-semibold tabular-nums', small ? 'text-[0.8125rem] leading-4' : 'text-[0.9375rem] leading-5')}>
              {t.label}
            </span>
            {#if mode === 'edit'}
              <span class="text-[0.6875rem] leading-4 text-muted-foreground tabular-nums">{t.capacity} seats</span>
            {:else}
              {#each (t.lines ?? []).slice(0, small ? 1 : 2) as line, i (i)}
                <span
                  class={cn(
                    'max-w-full truncate tabular-nums',
                    i === 0 ? 'text-[0.75rem] leading-4 font-medium' : 'text-[0.6875rem] leading-4 opacity-80',
                    i === 0 && t.over && 'text-warning-soft-foreground',
                  )}>{line}</span
                >
              {/each}
            {/if}
            {#if t.turn != null && mode !== 'edit'}
              <span aria-hidden="true" class="absolute inset-x-2 bottom-1.5 h-[3px] overflow-hidden rounded-full bg-primary/15">
                <span
                  class={cn('block h-full rounded-full', t.over ? 'bg-warning' : 'bg-primary')}
                  style:width="{Math.min(1, Math.max(0, t.turn)) * 100}%"
                ></span>
              </span>
            {/if}
          </button>
          {#if t.save}
            <span
              class={cn(
                'absolute top-full left-1/2 mt-1.5 -translate-x-1/2 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium whitespace-nowrap',
                t.save === 'failed' ? 'bg-warning-soft text-warning-soft-foreground' : 'bg-muted text-muted-foreground',
              )}>{t.save === 'failed' ? 'Not saved' : 'Saving…'}</span
            >
          {/if}
        </div>
      {/each}
    {/if}
  </div>
  <div class="sr-only" aria-live="assertive" aria-atomic="true">{announcement}</div>
</div>

<style>
  :global(.floor-hatch) {
    background-image: repeating-linear-gradient(
      135deg,
      var(--color-border) 0 1.5px,
      transparent 1.5px 7px
    );
  }
  .floor-grid {
    background-image: radial-gradient(circle, var(--color-border) 1px, transparent 1.2px);
    background-size: var(--floor-step) var(--floor-step);
  }
</style>
