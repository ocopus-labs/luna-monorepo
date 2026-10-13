import {
  centreOf,
  defaultTableSize,
  DEFAULT_FLOOR_AREA_NAME,
  type FloorFixtureKind,
  type TableSeatLayout,
} from '@ocopus/domain/browser';
import { parseTable, type TableView } from './model';

/**
 * The floor layout the plan and the editor work on (tables-brief §4.2,
 * §4.5; PR #60): areas with their own canvas, grid and room photo, tables
 * with size, rotation and seat layout, and fixtures. The API stores the
 * top-left of each unrotated box; this model works in **centres** (the
 * canvas's frame) and converts at the edge. Without floor areas (an older
 * API, or a failed read) a layout is derived from the tables: one area per
 * section on a 1200 × 800 canvas.
 */

export const FLOOR_API = {
  /** `GET …/floor-areas` and the atomic `PUT …/floor-areas/:id/layout` (PR #60). */
  layout: true,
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
  /** Optimistic-concurrency version for the atomic PUT (null for a derived area). */
  readonly version: number | null;
  readonly sortOrder: number;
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
  /** Centre. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly seatLayout: TableSeatLayout | null;
}

export interface LayoutFixture {
  readonly kind: 'fixture';
  readonly id: string;
  readonly fixture: FloorFixtureKind;
  /** Centre. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly label: string | null;
  readonly color: string | null;
}

export type LayoutItem = LayoutTable | LayoutFixture;

export interface FloorLayout {
  readonly area: FloorAreaView;
  readonly items: readonly LayoutItem[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const sn = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);

/** A table's layout item: stored size or the shared default; centre from the stored top-left. */
export function layoutTableFrom(t: TableView): LayoutTable {
  const fallback = defaultTableSize(t.shape, t.capacity);
  const width = t.width && t.width > 0 ? t.width : fallback.width;
  const height = t.height && t.height > 0 ? t.height : fallback.height;
  const c = centreOf({ x: t.x, y: t.y, width, height });
  return {
    kind: 'table',
    id: t.id,
    tableId: t.id,
    number: t.number,
    name: t.name,
    shape: t.shape,
    capacity: t.capacity,
    x: c.x,
    y: c.y,
    width,
    height,
    rotation: t.rotation,
    seatLayout: t.seatLayout,
  };
}

export function parseFixture(f: unknown): LayoutFixture | null {
  if (!isRecord(f) || typeof f.id !== 'string') return null;
  const width = n(f.width, 40);
  const height = n(f.height, 40);
  const c = centreOf({ x: n(f.x, 0), y: n(f.y, 0), width, height });
  return {
    kind: 'fixture',
    id: f.id,
    fixture: (sn(f.kind) ?? 'label') as FloorFixtureKind,
    x: c.x,
    y: c.y,
    width,
    height,
    rotation: n(f.rotation, 0),
    label: sn(f.label),
    color: sn(f.color),
  };
}

export function parseArea(a: Record<string, unknown>): FloorAreaView {
  const url = sn(a.backgroundImageUrl);
  return {
    id: String(a.id),
    name: sn(a.name) ?? DEFAULT_FLOOR_AREA_NAME,
    width: n(a.width, 1200),
    height: n(a.height, 800),
    grid: n(a.gridSize, 20),
    background: url
      ? {
          url,
          opacity: n(a.backgroundOpacity, 0.5),
          scale: n(a.backgroundScale, 1),
          offsetX: n(a.backgroundOffsetX, 0),
          offsetY: n(a.backgroundOffsetY, 0),
          locked: a.backgroundLocked !== false,
        }
      : null,
    version: n(a.layoutVersion, 0),
    sortOrder: n(a.sortOrder, 0),
  };
}

export interface FloorAreasView {
  readonly layouts: readonly FloorLayout[];
  /** The tables of every area (and unassigned ones), parsed as on the floor. */
  readonly tables: readonly TableView[];
  /** Area id per table id. */
  readonly areaOf: ReadonlyMap<string, string>;
}

/** `GET …/floor-areas` → `{areas: [{…area, tables, fixtures}], unassignedTables}`. */
export function parseFloorAreas(raw: unknown, currency = 'INR'): FloorAreasView {
  const r = isRecord(raw) ? raw : {};
  const areas = (Array.isArray(r.areas) ? r.areas : []).filter(isRecord);
  const tables: TableView[] = [];
  const areaOf = new Map<string, string>();
  const layouts = areas
    .map((a) => {
      const area = parseArea(a);
      const own = (Array.isArray(a.tables) ? a.tables : [])
        .map((t) => parseTable(t, currency))
        .filter((t): t is TableView => t !== null)
        .sort((x, y) => x.number.localeCompare(y.number, undefined, { numeric: true }));
      for (const t of own) {
        tables.push(t);
        areaOf.set(t.id, area.id);
      }
      const fixtures = (Array.isArray(a.fixtures) ? a.fixtures : []).map(parseFixture).filter((f): f is LayoutFixture => f !== null);
      return { area, items: [...fixtures, ...own.map(layoutTableFrom)] };
    })
    .sort((x, y) => x.area.sortOrder - y.area.sortOrder);
  for (const t of (Array.isArray(r.unassignedTables) ? r.unassignedTables : []).map((t) => parseTable(t, currency))) {
    if (t) tables.push(t);
  }
  return { layouts, tables, areaOf };
}

/** Areas and layouts derived from the tables (no floor areas): one area per section. */
export function legacyLayouts(tables: readonly TableView[]): FloorLayout[] {
  const sections = [...new Set(tables.map((t) => t.section))];
  return sections.map((name, i) => ({
    area: { id: `section:${name}`, name, width: 1200, height: 800, grid: 20, background: null, version: null, sortOrder: i },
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
