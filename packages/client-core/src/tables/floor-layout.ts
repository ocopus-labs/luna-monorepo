import { defaultTableSize, type FloorFixtureKind, type SeatLayout } from '@ocopus/domain';
import type { TableView } from './model';

/**
 * The floor layout the plan and the editor work on (tables-brief §4.5; the
 * `feat/floor-plan-api` spec): areas with their own canvas, grid and room
 * photo, tables with size, rotation and seat layout, and fixtures. Until the
 * floor API lands (`FLOOR_API.layout`), a layout is derived from today's
 * table fields: one area per section on the legacy 1200 × 800 canvas, sizes
 * from `dimensions` or the shared default, no rotation, no fixtures.
 */

export const FLOOR_API = {
  /** `GET/PUT …/floor-areas/:id/layout` with `expectedVersion` (feat/floor-plan-api). */
  layout: false,
} as const;

export interface FloorBackground {
  readonly url: string;
  /** 0…1 */
  readonly opacity: number;
  /** Layout units per image pixel. */
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly locked: boolean;
}

export interface FloorAreaView {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly grid: number;
  readonly background: FloorBackground | null;
  /** Optimistic-concurrency version for the atomic PUT (null before the API). */
  readonly version: number | null;
}

export interface LayoutTable {
  readonly kind: 'table';
  /** Stable layout id: the table id, or `new:…` before it exists. */
  readonly id: string;
  readonly tableId: string | null;
  readonly number: string;
  readonly name: string;
  readonly shape: string;
  readonly capacity: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly seatLayout: SeatLayout | null;
}

export interface LayoutFixture {
  readonly kind: 'fixture';
  readonly id: string;
  readonly fixture: FloorFixtureKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly label: string | null;
}

export type LayoutItem = LayoutTable | LayoutFixture;

export interface FloorLayout {
  readonly area: FloorAreaView;
  readonly items: readonly LayoutItem[];
}

/** A table's layout item from its fields (stored size or the shared default). */
export function layoutTableFrom(t: TableView): LayoutTable {
  const fallback = defaultTableSize(t.shape, t.capacity);
  return {
    kind: 'table',
    id: t.id,
    tableId: t.id,
    number: t.number,
    name: t.name,
    shape: t.shape,
    capacity: t.capacity,
    x: t.x,
    y: t.y,
    width: t.width && t.width > 0 ? t.width : fallback.width,
    height: t.height && t.height > 0 ? t.height : fallback.height,
    rotation: t.rotation,
    seatLayout: t.seatLayout,
  };
}

/** Areas and layouts derived from the tables (pre-API): one area per section. */
export function legacyLayouts(tables: readonly TableView[]): FloorLayout[] {
  const sections = [...new Set(tables.map((t) => t.section))];
  return sections.map((name) => ({
    area: { id: `section:${name}`, name, width: 1200, height: 800, grid: 20, background: null, version: null },
    items: tables.filter((t) => t.section === name).map((t) => layoutTableFrom(t)),
  }));
}

// ── Editing ────────────────────────────────────────────────────────────

export type LayoutPatch = Partial<Omit<LayoutTable, 'kind' | 'id' | 'tableId'>> & Partial<Omit<LayoutFixture, 'kind' | 'id'>>;

export function updateItems(layout: FloorLayout, ids: ReadonlySet<string>, patch: (item: LayoutItem) => LayoutPatch): FloorLayout {
  return {
    ...layout,
    items: layout.items.map((i) => (ids.has(i.id) ? ({ ...i, ...patch(i) } as LayoutItem) : i)),
  };
}

export function removeItems(layout: FloorLayout, ids: ReadonlySet<string>): FloorLayout {
  return { ...layout, items: layout.items.filter((i) => !ids.has(i.id)) };
}

export function addItems(layout: FloorLayout, items: readonly LayoutItem[]): FloorLayout {
  return { ...layout, items: [...layout.items, ...items] };
}

let seq = 0;
export const newLayoutId = (prefix: 'new' | 'fx') => `${prefix}:${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Copies offset by one grid step, with new ids; duplicated tables get the next numbers. */
export function duplicateItems(layout: FloorLayout, ids: ReadonlySet<string>, nextNumber: (taken: string[]) => string): { layout: FloorLayout; ids: string[] } {
  const taken = layout.items.filter((i): i is LayoutTable => i.kind === 'table').map((t) => t.number);
  const copies: LayoutItem[] = [];
  for (const item of layout.items) {
    if (!ids.has(item.id)) continue;
    const step = layout.area.grid * 2 || 40;
    if (item.kind === 'table') {
      const number = nextNumber(taken);
      taken.push(number);
      copies.push({ ...item, id: newLayoutId('new'), tableId: null, number, name: number, x: item.x + step, y: item.y + step });
    } else {
      copies.push({ ...item, id: newLayoutId('fx'), x: item.x + step, y: item.y + step });
    }
  }
  return { layout: addItems(layout, copies), ids: copies.map((c) => c.id) };
}

/** Undo / redo over whole layouts (cheap: layouts are small and immutable). */
export class LayoutHistory {
  private past: FloorLayout[] = [];
  private future: FloorLayout[] = [];
  constructor(private limit = 100) {}
  push(previous: FloorLayout): void {
    this.past.push(previous);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current: FloorLayout): FloorLayout | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(current);
    return prev;
  }
  redo(current: FloorLayout): FloorLayout | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(current);
    return next;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  clear(): void {
    this.past = [];
    this.future = [];
  }
}

/** What changed between the saved layout and the draft (for the per-table fallback save). */
export function diffLayout(saved: FloorLayout, draft: FloorLayout): {
  created: LayoutTable[];
  updated: LayoutTable[];
  deleted: string[];
  fixturesChanged: boolean;
  areaChanged: boolean;
} {
  const before = new Map(saved.items.map((i) => [i.id, i]));
  const after = new Map(draft.items.map((i) => [i.id, i]));
  const created: LayoutTable[] = [];
  const updated: LayoutTable[] = [];
  let fixturesChanged = false;
  for (const item of draft.items) {
    const prev = before.get(item.id);
    if (item.kind === 'fixture') {
      if (!prev || JSON.stringify(prev) !== JSON.stringify(item)) fixturesChanged = true;
      continue;
    }
    if (!prev) created.push(item);
    else if (JSON.stringify(prev) !== JSON.stringify(item)) updated.push(item);
  }
  const deleted: string[] = [];
  for (const item of saved.items) {
    if (after.has(item.id)) continue;
    if (item.kind === 'fixture') fixturesChanged = true;
    else if (item.tableId) deleted.push(item.tableId);
  }
  return { created, updated, deleted, fixturesChanged, areaChanged: JSON.stringify(saved.area) !== JSON.stringify(draft.area) };
}

export const layoutDirty = (saved: FloorLayout, draft: FloorLayout): boolean => {
  const d = diffLayout(saved, draft);
  return d.created.length > 0 || d.updated.length > 0 || d.deleted.length > 0 || d.fixturesChanged || d.areaChanged;
};
