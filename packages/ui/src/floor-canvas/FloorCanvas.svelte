<script lang="ts" module>
  import type { CanvasTable } from './TableShape.svelte';
  import type { CanvasFixture } from './FixtureShape.svelte';

  export interface CanvasArea {
    readonly width: number;
    readonly height: number;
    readonly grid: number;
    /** The room photo or blueprint, already placed in layout units. */
    readonly background?: {
      readonly url: string;
      readonly opacity: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    } | null;
  }

  /** A geometry change for one object, emitted once per gesture. */
  export interface CanvasPatch {
    readonly id: string;
    readonly x?: number;
    readonly y?: number;
    readonly width?: number;
    readonly height?: number;
    readonly rotation?: number;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    bounds,
    rotatePoint,
    snapMove,
    snapRotation,
    snapToGrid,
    unionBounds,
    intersects,
    type Guide,
    type Placed,
    type Rect,
  } from '@ocopus/domain/browser';
  import { untrack } from 'svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { cn } from '../utils';
  import AlignmentGuides from './AlignmentGuides.svelte';
  import FixtureShape from './FixtureShape.svelte';
  import SelectionHandles, { HANDLES, type Handle } from './SelectionHandles.svelte';
  import TableShape from './TableShape.svelte';

  /**
   * The floor canvas (tables-brief §4.1–§4.5; T01, T02, T13, T14): one SVG
   * in layout units, so it scales crisply at any zoom and prints. The room
   * (photo, fixtures) draws calm; tables stand out with their seats.
   *
   * - `view`: tables are buttons (≥ 48 px hit targets at fit); click or
   *   Enter activates; arrows move focus to the nearest table.
   * - `seat`: only tables with `fits` activate.
   * - `edit`: select (Shift-click adds, drag on empty floor marquees), drag
   *   to move with smart guides and grid snap, resize and rotate handles
   *   (15° steps, Shift free), arrow keys nudge (Shift ×10), Space / Enter
   *   picks a table up for keyboard moves, Escape cancels. Every gesture
   *   emits one `ontransform`; the caller keeps undo history and saves.
   *
   * Wheel or pinch zooms around the pointer; drag empty floor pans when
   * zoomed in (view) or with the middle button (edit); Fit returns.
   */
  interface Props {
    area: CanvasArea;
    tables: readonly CanvasTable[];
    fixtures?: readonly CanvasFixture[];
    mode?: 'view' | 'seat' | 'edit';
    /** View: the one selected table. Edit: every selected object. */
    selected?: readonly string[];
    label: string;
    /** Fixed scale (screen px per layout unit) instead of fit — tests and print. */
    fixedScale?: number | null;
    onactivate?: (id: string) => void;
    onselect?: (ids: string[]) => void;
    ontransform?: (patches: CanvasPatch[]) => void;
    /** Fit-zoom scale changed (the caller falls back to cards when tables get too small). */
    onscale?: (pxPerUnit: number) => void;
    /** Pan so this object stays clear of a drawer covering the right `reserveRight` px. */
    reveal?: string | null;
    reserveRight?: number;
    /**
     * Maps the background image URL to the one to load (the app's `floor`
     * delivery preset, read-layer-brief §7.2). Rendering only: the stored URL
     * is what the editor keeps and saves.
     */
    imageHref?: (url: string) => string;
    class?: string;
  }

  let {
    area,
    tables,
    fixtures = [],
    mode = 'view',
    selected = [],
    label,
    fixedScale = null,
    onactivate,
    onselect,
    ontransform,
    onscale,
    reveal = null,
    reserveRight = 0,
    imageHref,
    class: className,
  }: Props = $props();

  const PAD = 40;
  /** The least of the room (layout units) the view fit shows on each axis. */
  const MIN_SPAN = 480;
  let boxW = $state(0);
  let boxH = $state(0);
  let zoom = $state(1);
  let centre = $state<{ x: number; y: number } | null>(null);
  /** Fit to what's drawn (tables, fixtures, a photo), not the empty canvas, so the room fills the screen. */
  const content = $derived.by(() => {
    const rects = [...tables, ...fixtures].map(bounds);
    if (area.background) {
      const b = area.background;
      rects.push({ left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height });
    }
    const u = unionBounds(rects);
    if (!u || mode === 'edit') return { left: 0, top: 0, right: area.width, bottom: area.height };
    // Never zoom closer than MIN_SPAN of the room: one or two small tables
    // otherwise filled the whole screen (UI-0). The PAD margin around the
    // room stays in view, so seats of a table on the room's edge aren't cut.
    const span = (lo: number, hi: number, max: number): [number, number] => {
      const min = -PAD;
      const limit = max + PAD;
      const want = Math.min(limit - min, Math.max(hi - lo, MIN_SPAN));
      const mid = (lo + hi) / 2;
      const from = Math.min(Math.max(min, mid - want / 2), limit - want);
      return [from, from + want];
    };
    const [left, right] = span(
      Math.max(-PAD, u.left - PAD),
      Math.min(area.width + PAD, u.right + PAD),
      area.width,
    );
    const [top, bottom] = span(
      Math.max(-PAD, u.top - PAD),
      Math.min(area.height + PAD, u.bottom + PAD),
      area.height,
    );
    return { left, top, right, bottom };
  });
  const contentW = $derived(content.right - content.left);
  const contentH = $derived(content.bottom - content.top);
  const fit = $derived(
    fixedScale ?? (boxW && boxH ? Math.min(boxW / (contentW + PAD), boxH / (contentH + PAD)) : 0),
  );
  const scale = $derived(fit * (fixedScale ? 1 : zoom));
  const px = $derived(scale ? 1 / scale : 1);
  const viewW = $derived(fixedScale ? (area.width + PAD * 2) * fixedScale : boxW);
  const viewH = $derived(fixedScale ? (area.height + PAD * 2) * fixedScale : boxH);
  const c = $derived(
    centre ??
      (fixedScale
        ? { x: area.width / 2, y: area.height / 2 }
        : { x: (content.left + content.right) / 2, y: (content.top + content.bottom) / 2 }),
  );

  // Keep the revealed object clear of a drawer covering the right `reserveRight` px.
  $effect(() => {
    if (!reveal || !scale || fixedScale) return;
    const o = [...tables, ...fixtures].find((x) => x.id === reveal);
    if (!o) return;
    untrack(() => {
      const cx = c.x;
      const visibleW = viewW - reserveRight;
      const sx = (o.x - (cx - viewW / scale / 2)) * scale;
      if (sx > visibleW - 60 || sx < 60)
        centre = { x: o.x + (viewW / 2 - visibleW / 2) / scale, y: c.y };
    });
  });
  $effect(() => {
    if (!reveal && reserveRight === 0) untrack(() => (centre = zoom === 1 ? null : centre));
  });
  const vb = $derived({
    x: c.x - viewW / scale / 2,
    y: c.y - viewH / scale / 2,
    w: viewW / scale,
    h: viewH / scale,
  });
  $effect(() => {
    if (fit) onscale?.(fit);
  });

  // ── Preview while a gesture runs ─────────────────────────────────────
  let preview = $state<Record<string, CanvasPatch>>({});
  let guides = $state<Guide[]>([]);
  let marquee = $state<Rect | null>(null);
  let announcement = $state('');
  let picked = $state<string | null>(null);

  const apply = <
    T extends { id: string; x: number; y: number; width: number; height: number; rotation: number },
  >(
    o: T,
  ): T => (preview[o.id] ? { ...o, ...preview[o.id] } : o);
  const shownTables = $derived(tables.map(apply));
  const shownFixtures = $derived(fixtures.map(apply));
  const zones = $derived(shownFixtures.filter((f) => f.kind === 'zone'));
  const others = $derived(shownFixtures.filter((f) => f.kind !== 'zone'));
  const everything = $derived<Placed[]>([...shownTables, ...shownFixtures]);
  const byId = (id: string) => everything.find((o) => o.id === id) ?? null;
  const selectedSet = $derived(new Set(selected));
  const selection = $derived(everything.filter((o) => selectedSet.has(o.id)));
  const single = $derived(selection.length === 1 ? selection[0]! : null);
  const frame = $derived(selection.length > 1 ? unionBounds(selection.map(bounds)) : null);

  // ── Coordinates ──────────────────────────────────────────────────────
  let svg = $state<SVGSVGElement | null>(null);
  function toLayout(event: { clientX: number; clientY: number }) {
    const r = svg!.getBoundingClientRect();
    return {
      x: vb.x + (event.clientX - r.left) / scale,
      y: vb.y + (event.clientY - r.top) / scale,
    };
  }

  // ── Gestures ─────────────────────────────────────────────────────────
  type Drag =
    | {
        type: 'move';
        ids: string[];
        start: { x: number; y: number };
        origin: Map<string, Placed>;
        moved: boolean;
        additive: boolean;
        hit: string;
      }
    | { type: 'resize'; id: string; handle: Handle; origin: Placed }
    | { type: 'rotate'; id: string; origin: Placed }
    | { type: 'marquee'; start: { x: number; y: number }; additive: boolean }
    | {
        type: 'pan';
        start: { x: number; y: number };
        centre: { x: number; y: number };
        moved: boolean;
      };
  let drag: Drag | null = null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- pointer bookkeeping, not state
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { dist: number; zoom: number } | null = null;

  function startMove(event: PointerEvent, id: string) {
    if (mode !== 'edit') return;
    event.stopPropagation();
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    let ids = selected.includes(id) ? [...selected] : additive ? [...selected, id] : [id];
    if (!selected.includes(id)) onselect?.(ids);
    if (additive && selected.includes(id)) ids = [...selected];
    svg?.setPointerCapture(event.pointerId);
    drag = {
      type: 'move',
      ids,
      start: toLayout(event),
      origin: new Map(ids.map((i) => [i, byId(i)!]).filter(([, o]) => !!o) as [string, Placed][]),
      moved: false,
      additive,
      hit: id,
    };
  }

  function onCanvasDown(event: PointerEvent) {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), zoom };
      drag = null;
      marquee = null;
      return;
    }
    const target = event.target as Element;
    if (target.closest('[data-object]') || target.closest('[data-handle]')) return;
    svg?.setPointerCapture(event.pointerId);
    if (mode === 'edit' && event.button === 0 && !event.altKey) {
      drag = { type: 'marquee', start: toLayout(event), additive: event.shiftKey };
      if (!event.shiftKey) onselect?.([]);
    } else {
      drag = {
        type: 'pan',
        start: { x: event.clientX, y: event.clientY },
        centre: c,
        moved: false,
      };
    }
  }

  function onCanvasMove(event: PointerEvent) {
    if (pointers.has(event.pointerId))
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      zoom = clampZoom(pinch.zoom * (Math.hypot(a!.x - b!.x, a!.y - b!.y) / pinch.dist));
      return;
    }
    if (!drag) return;
    const p = toLayout(event);
    if (drag.type === 'move') {
      const dx = p.x - drag.start.x;
      const dy = p.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * scale < 4) return;
      drag.moved = true;
      const box = unionBounds([...drag.origin.values()].map(bounds))!;
      const ids = drag.ids;
      const rest = everything.filter((o) => !ids.includes(o.id)).map(bounds);
      const snapped = event.altKey
        ? { dx, dy, guides: [] }
        : snapMove(box, rest, { x: dx, y: dy }, { threshold: 6 / scale, grid: area.grid });
      guides = snapped.guides;
      const next: Record<string, CanvasPatch> = {};
      for (const [id, o] of drag.origin)
        next[id] = { id, x: o.x + snapped.dx, y: o.y + snapped.dy };
      preview = next;
    } else if (drag.type === 'resize') {
      const o = drag.origin;
      const local = rotatePoint({ x: p.x - o.x, y: p.y - o.y }, -o.rotation);
      const hd = HANDLES.find((h) => h.id === (drag as { handle: Handle }).handle)!;
      let left = -o.width / 2;
      let right = o.width / 2;
      let top = -o.height / 2;
      let bottom = o.height / 2;
      const g = event.altKey ? 1 : 5;
      if (hd.sx === -1) left = Math.min(right - 20, snapToGrid(local.x, g));
      if (hd.sx === 1) right = Math.max(left + 20, snapToGrid(local.x, g));
      if (hd.sy === -1) top = Math.min(bottom - 10, snapToGrid(local.y, g));
      if (hd.sy === 1) bottom = Math.max(top + 10, snapToGrid(local.y, g));
      const mid = rotatePoint({ x: (left + right) / 2, y: (top + bottom) / 2 }, o.rotation);
      preview = {
        [o.id]: {
          id: o.id,
          x: o.x + mid.x,
          y: o.y + mid.y,
          width: right - left,
          height: bottom - top,
        },
      };
    } else if (drag.type === 'rotate') {
      const o = drag.origin;
      const deg = (Math.atan2(p.y - o.y, p.x - o.x) * 180) / Math.PI + 90;
      preview = { [o.id]: { id: o.id, rotation: snapRotation(deg, event.shiftKey) } };
    } else if (drag.type === 'marquee') {
      marquee = {
        left: Math.min(drag.start.x, p.x),
        top: Math.min(drag.start.y, p.y),
        right: Math.max(drag.start.x, p.x),
        bottom: Math.max(drag.start.y, p.y),
      };
    } else if (drag.type === 'pan') {
      const dx = (event.clientX - drag.start.x) / scale;
      const dy = (event.clientY - drag.start.y) / scale;
      if (Math.hypot(dx, dy) * scale > 3) drag.moved = true;
      if (zoom > 1 || mode === 'edit') centre = { x: drag.centre.x - dx, y: drag.centre.y - dy };
    }
  }

  function onCanvasUp(event: PointerEvent) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    const d = drag;
    drag = null;
    guides = [];
    if (!d) return;
    if (d.type === 'move') {
      if (!d.moved) {
        if (!d.additive) onselect?.([d.hit]);
        else if (selected.includes(d.hit)) onselect?.(selected.filter((s) => s !== d.hit));
      } else
        commit(
          d.ids.length === 1
            ? m.ui_canvas_moved({ name: labelOf(d.ids[0]!) })
            : m.ui_canvas_moved_n({ count: d.ids.length }),
        );
    } else if (d.type === 'resize' || d.type === 'rotate') {
      commit(
        d.type === 'resize'
          ? m.ui_canvas_resized({ name: labelOf(d.id) })
          : m.ui_canvas_rotated({ name: labelOf(d.id) }),
      );
    } else if (d.type === 'marquee') {
      const box = marquee;
      marquee = null;
      if (box && box.right - box.left > 4 / scale) {
        const hit = everything.filter((o) => intersects(bounds(o), box)).map((o) => o.id);
        onselect?.(d.additive ? [...new Set([...selected, ...hit])] : hit);
      }
    }
  }

  function commit(message: string) {
    const patches = Object.values(preview);
    preview = {};
    if (patches.length) {
      ontransform?.(patches);
      announcement = message;
    }
  }
  const labelOf = (id: string) => tables.find((t) => t.id === id)?.label ?? m.ui_canvas_fixture();

  function startResize(event: PointerEvent, handle: Handle) {
    if (!single) return;
    event.stopPropagation();
    svg?.setPointerCapture(event.pointerId);
    drag = { type: 'resize', id: single.id, handle, origin: single };
  }
  function startRotate(event: PointerEvent) {
    if (!single) return;
    event.stopPropagation();
    svg?.setPointerCapture(event.pointerId);
    drag = { type: 'rotate', id: single.id, origin: single };
  }

  // ── Zoom ─────────────────────────────────────────────────────────────
  const clampZoom = (z: number) => Math.min(4, Math.max(0.5, z));
  function onWheel(event: WheelEvent) {
    if (fixedScale) return;
    if (event.ctrlKey || event.metaKey || mode === 'edit' || zoom !== 1) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const before = toLayout(event);
        const z = clampZoom(zoom * Math.exp(-event.deltaY * 0.0025));
        const ratio = zoom / z;
        centre = { x: before.x + (c.x - before.x) * ratio, y: before.y + (c.y - before.y) * ratio };
        zoom = z;
      } else {
        centre = { x: c.x + event.deltaX / scale, y: c.y + event.deltaY / scale };
      }
    }
  }
  function zoomBy(f: number) {
    zoom = clampZoom(zoom * f);
  }
  function fitView() {
    zoom = 1;
    centre = null;
  }

  // ── Keyboard ─────────────────────────────────────────────────────────
  const selectable = (t: CanvasTable) => mode !== 'seat' || t.fits === true;
  const focusEls: Record<string, SVGGElement | null> = {};

  function nearest(from: Placed, dx: number, dy: number): Placed | null {
    let best: Placed | null = null;
    let score = Infinity;
    for (const t of shownTables) {
      if (t.id === from.id || !selectable(t)) continue;
      const vx = t.x - from.x;
      const vy = t.y - from.y;
      const along = vx * dx + vy * dy;
      if (along <= 0) continue;
      const s = along + Math.abs(vx * dy - vy * dx) * 2;
      if (s < score) {
        score = s;
        best = t;
      }
    }
    return best;
  }

  const DIRS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const cellOf = (o: Placed) =>
    m.ui_canvas_cell({
      row: Math.round(o.y / (area.grid || 20)),
      column: Math.round(o.x / (area.grid || 20)),
    });

  function onItemKey(event: KeyboardEvent, o: Placed, isTable: boolean) {
    const dir = DIRS[event.key];
    if (mode !== 'edit') {
      if (dir) {
        event.preventDefault();
        const next = nearest(o, dir[0], dir[1]);
        if (next) focusEls[next.id]?.focus();
      } else if ((event.key === 'Enter' || event.key === ' ') && isTable) {
        event.preventDefault();
        const t = tables.find((x) => x.id === o.id);
        if (t && selectable(t)) onactivate?.(o.id);
      }
      return;
    }
    if (picked === o.id) {
      if (dir) {
        event.preventDefault();
        const n = (event.shiftKey ? 5 : 1) * (area.grid || 20);
        const cur = apply(o);
        preview = { [o.id]: { id: o.id, x: cur.x + dir[0] * n, y: cur.y + dir[1] * n } };
        announcement = m.ui_canvas_at({
          name: labelOf(o.id),
          cell: cellOf({ ...o, ...preview[o.id] } as Placed),
        });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        picked = null;
        const p = preview[o.id];
        if (p)
          commit(
            m.ui_canvas_moved_to({ name: labelOf(o.id), cell: cellOf({ ...o, ...p } as Placed) }),
          );
        else announcement = m.ui_canvas_dropped({ name: labelOf(o.id) });
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        picked = null;
        preview = {};
        announcement = m.ui_canvas_move_cancelled({ name: labelOf(o.id) });
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      picked = o.id;
      onselect?.([o.id]);
      announcement = m.ui_canvas_picked_up({ name: labelOf(o.id) });
    } else if (dir) {
      // Nudge the selection (Shift ×10).
      event.preventDefault();
      const ids = selected.includes(o.id) ? selected : [o.id];
      const n = event.shiftKey ? 50 : 5;
      ontransform?.(
        ids
          .map((id) => byId(id))
          .filter((x): x is Placed => !!x)
          .map((x) => ({ id: x.id, x: x.x + dir[0] * n, y: x.y + dir[1] * n })),
      );
    }
  }
</script>

<div
  class={cn('relative h-full min-h-0 w-full overflow-hidden', className)}
  bind:clientWidth={boxW}
  bind:clientHeight={boxH}
>
  {#if scale > 0}
    <svg
      bind:this={svg}
      role="group"
      aria-label={label}
      aria-roledescription="floor plan"
      width={viewW}
      height={viewH}
      viewBox="{vb.x} {vb.y} {vb.w} {vb.h}"
      class={cn(
        'block touch-none select-none',
        mode === 'edit' ? 'cursor-default' : zoom > 1 ? 'cursor-grab' : '',
      )}
      onpointerdown={onCanvasDown}
      onpointermove={onCanvasMove}
      onpointerup={onCanvasUp}
      onpointercancel={onCanvasUp}
      onwheel={onWheel}
    >
      <defs>
        <pattern
          id="floor-grid"
          width={area.grid || 20}
          height={area.grid || 20}
          patternUnits="userSpaceOnUse"
        >
          <circle cx="0" cy="0" r={1.1 * px} class="fill-border" />
        </pattern>
      </defs>
      <!-- The room -->
      <rect
        x="0"
        y="0"
        width={area.width}
        height={area.height}
        rx={12}
        class="fill-[color-mix(in_oklab,var(--color-muted)_55%,var(--color-card))]"
      />
      {#if area.background}
        <image
          href={imageHref ? imageHref(area.background.url) : area.background.url}
          x={area.background.x}
          y={area.background.y}
          width={area.background.width}
          height={area.background.height}
          opacity={mode === 'edit'
            ? area.background.opacity
            : Math.min(0.35, area.background.opacity * 0.6)}
          preserveAspectRatio="xMidYMid meet"
          pointer-events="none"
        />
      {/if}
      {#if mode === 'edit'}
        <rect
          x="0"
          y="0"
          width={area.width}
          height={area.height}
          fill="url(#floor-grid)"
          pointer-events="none"
        />
      {/if}
      <rect
        x="0"
        y="0"
        width={area.width}
        height={area.height}
        rx={12}
        class="fill-none stroke-border"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
        pointer-events="none"
      />

      {#each [...zones, ...others] as f (f.id)}
        {#if mode === 'edit'}
          <g
            data-object={f.id}
            role="button"
            tabindex="0"
            aria-label="{f.label ?? f.kind.replace('_', ' ')}, fixture"
            aria-pressed={selectedSet.has(f.id)}
            class="cursor-move outline-none"
            onpointerdown={(e) => startMove(e, f.id)}
            onkeydown={(e) => onItemKey(e, f, false)}
          >
            <FixtureShape
              fixture={f}
              {px}
              selected={selectedSet.has(f.id) && selection.length > 1}
              part="shape"
            />
          </g>
        {:else}
          <g pointer-events="none" aria-hidden="true"
            ><FixtureShape fixture={f} {px} part="shape" /></g
          >
        {/if}
      {/each}
      <!-- Fixture labels above every fixture (a door drawn over the entrance can't hide its tag). -->
      <g pointer-events="none" aria-hidden="true">
        {#each [...zones, ...others] as f (f.id)}
          <FixtureShape fixture={f} {px} part="text" />
        {/each}
      </g>

      {#each shownTables as t (t.id)}
        {@const hit = Math.max(t.width, t.height, 48 * px)}
        <g
          bind:this={focusEls[t.id]}
          data-object={t.id}
          data-table-id={t.id}
          role="button"
          tabindex={mode === 'seat' && !t.fits ? -1 : 0}
          aria-label={t.description}
          aria-pressed={selectedSet.has(t.id)}
          aria-disabled={!selectable(t) ? 'true' : undefined}
          aria-roledescription={mode === 'edit' ? m.ui_canvas_movable_table() : undefined}
          class={cn(
            'group outline-none',
            mode === 'edit'
              ? 'cursor-move'
              : selectable(t)
                ? 'cursor-pointer'
                : 'cursor-not-allowed',
          )}
          onpointerdown={(e) => startMove(e, t.id)}
          onclick={() => mode !== 'edit' && selectable(t) && onactivate?.(t.id)}
          onkeydown={(e) => onItemKey(e, t, true)}
          onblur={() => {
            if (picked === t.id) {
              picked = null;
              preview = {};
            }
          }}
        >
          <rect
            x={t.x - hit / 2}
            y={t.y - hit / 2}
            width={hit}
            height={hit}
            class="fill-transparent"
          />
          <TableShape
            table={t}
            {px}
            neutral={mode === 'edit'}
            selected={mode !== 'edit' && selectedSet.has(t.id)}
            seating={mode === 'seat'}
            part="body"
          />
          <rect
            x={t.x - hit / 2 - 6 * px}
            y={t.y - hit / 2 - 6 * px}
            width={hit + 12 * px}
            height={hit + 12 * px}
            rx={12 * px}
            class="pointer-events-none fill-none stroke-ring opacity-0 group-focus-visible:opacity-100"
            stroke-width="3"
            vector-effect="non-scaling-stroke"
          />
        </g>
      {/each}
      <!-- Numbers and info above every table, outside the buttons (their names say it in words). -->
      <g pointer-events="none" aria-hidden="true">
        {#each shownTables as t (t.id)}
          <TableShape
            table={t}
            {px}
            neutral={mode === 'edit'}
            seating={mode === 'seat'}
            part="text"
          />
        {/each}
      </g>

      {#if mode === 'edit'}
        {#if single}
          <SelectionHandles
            x={single.x}
            y={single.y}
            width={single.width}
            height={single.height}
            rotation={single.rotation}
            {px}
            onresize={startResize}
            onrotate={startRotate}
          />
        {:else if frame}
          <SelectionHandles
            x={(frame.left + frame.right) / 2}
            y={(frame.top + frame.bottom) / 2}
            width={frame.right - frame.left}
            height={frame.bottom - frame.top}
            rotation={0}
            {px}
            handles={false}
          />
        {/if}
        <AlignmentGuides {guides} />
        {#if marquee}
          <rect
            x={marquee.left}
            y={marquee.top}
            width={marquee.right - marquee.left}
            height={marquee.bottom - marquee.top}
            class="fill-primary/8 stroke-primary"
            stroke-width="1"
            stroke-dasharray="4 3"
            vector-effect="non-scaling-stroke"
            pointer-events="none"
          />
        {/if}
      {/if}
    </svg>

    {#if !fixedScale}
      <div
        class="absolute right-3 bottom-3 flex items-center gap-1 rounded-xl border bg-card/95 p-1 shadow-sm"
      >
        <IconButton
          label={m.ui_canvas_zoom_out()}
          icon="minus"
          size="sm"
          onclick={() => zoomBy(1 / 1.25)}
          disabled={zoom <= 0.5}
        />
        <!-- The real zoom: screen pixels per layout unit (a centimetre), so a fitted room reads e.g. 46%. -->
        <span
          class="min-w-11 text-center text-[0.75rem] text-muted-foreground tabular-nums"
          title={zoom === 1 ? m.ui_canvas_fitted() : undefined}
          ><span class="sr-only">{m.ui_canvas_zoom()} </span>{Math.round(scale * 100)}%</span
        >
        <IconButton
          label={m.ui_canvas_zoom_in()}
          icon="plus"
          size="sm"
          onclick={() => zoomBy(1.25)}
          disabled={zoom >= 4}
        />
        <IconButton
          label={m.ui_canvas_fit()}
          icon="fullscreen"
          size="sm"
          onclick={fitView}
          disabled={zoom === 1 && centre === null}
        />
      </div>
    {/if}
  {/if}
  <div class="sr-only" aria-live="assertive" aria-atomic="true">{announcement}</div>
</div>
