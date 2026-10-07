import { describe, expect, it } from 'vitest';
import {
  LayoutHistory,
  diffLayout,
  duplicateItems,
  layoutDirty,
  legacyLayouts,
  parseTables,
  removeItems,
  updateItems,
} from '../src';

const tables = parseTables([
  { id: 'a', tableNumber: 'T1', displayName: 'T1', capacity: 2, shape: 'round', position: { x: 100, y: 100, section: 'Ground floor' } },
  { id: 'b', tableNumber: 'T2', displayName: 'T2', capacity: 6, shape: 'rectangle', position: { x: 400, y: 100, section: 'Ground floor' }, dimensions: { width: 210, height: 80 } },
  { id: 'c', tableNumber: 'P1', displayName: 'P1', capacity: 4, shape: 'square', position: { x: 100, y: 100, section: 'Terrace', rotation: 45 } },
]);

describe('legacy layouts', () => {
  const layouts = legacyLayouts(tables);
  it('one area per section, sizes from dimensions or the default, rotation kept', () => {
    expect(layouts.map((l) => l.area.name).sort()).toEqual(['Ground floor', 'Terrace']);
    const ground = layouts.find((l) => l.area.name === 'Ground floor')!;
    const [t1, t2] = ground.items;
    expect(t1).toMatchObject({ width: 80, height: 80, x: 140, y: 140 });
    expect(t2).toMatchObject({ width: 210, height: 80 });
    expect(layouts.find((l) => l.area.name === 'Terrace')!.items[0]).toMatchObject({ rotation: 45 });
  });
});

describe('editing', () => {
  const base = legacyLayouts(tables).find((l) => l.area.name === 'Ground floor')!;
  it('diffs moves, creations and deletions', () => {
    const moved = updateItems(base, new Set(['a']), () => ({ x: 160 }));
    const dup = duplicateItems(moved, new Set(['b']), (taken) => `T${taken.length + 1}`);
    const removed = removeItems(dup.layout, new Set(['a']));
    const d = diffLayout(base, removed);
    expect(d.deleted).toEqual(['a']);
    expect(d.created).toHaveLength(1);
    expect(d.created[0]).toMatchObject({ number: 'T3', tableId: null, x: 545 });
    expect(layoutDirty(base, base)).toBe(false);
    expect(layoutDirty(base, moved)).toBe(true);
  });
  it('undo and redo', () => {
    const h = new LayoutHistory();
    const next = updateItems(base, new Set(['a']), () => ({ rotation: 15 }));
    h.push(base);
    expect(h.undo(next)).toBe(base);
    expect(h.redo(base)).toBe(next);
    expect(h.canRedo).toBe(false);
    h.push(next);
    h.clear();
    expect(h.canUndo).toBe(false);
  });
});
