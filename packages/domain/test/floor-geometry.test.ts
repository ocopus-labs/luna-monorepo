import { describe, expect, it } from 'vitest';
import {
  align,
  bounds,
  chairPositions,
  clampInside,
  defaultSeatLayout,
  defaultTableSize,
  distribute,
  gridPlacement,
  rotatePoint,
  snapMove,
  snapRotation,
} from '../src';

const area = (s: { width: number; height: number }) => s.width * s.height;

describe('default sizes follow seats and shape', () => {
  it('a 2-top is smaller than a 4-top, which is smaller than a 6–8 rectangle', () => {
    expect(area(defaultTableSize('square', 2))).toBeLessThan(area(defaultTableSize('square', 4)));
    expect(area(defaultTableSize('round', 2))).toBeLessThan(area(defaultTableSize('round', 4)));
    expect(area(defaultTableSize('square', 4))).toBeLessThan(area(defaultTableSize('rectangle', 6)));
    expect(defaultTableSize('rectangle', 8).width).toBeGreaterThan(defaultTableSize('rectangle', 6).width);
    expect(defaultTableSize('bar', 6).width).toBe(330);
  });
});

describe('seats', () => {
  it('one chair per seat for every shape', () => {
    for (const shape of ['round', 'square', 'rectangle', 'oval', 'high_top', 'bar']) {
      for (const c of [1, 2, 4, 6, 8]) {
        expect(chairPositions(shape, c, defaultTableSize(shape, c))).toHaveLength(c);
      }
    }
  });
  it('round tables space chairs evenly around the edge', () => {
    const chairs = chairPositions('round', 4, { width: 90, height: 90 });
    const r = chairs.map((ch) => Math.hypot(ch.x, ch.y));
    expect(Math.max(...r) - Math.min(...r)).toBeLessThan(1e-6);
    expect(chairs[0]!.y).toBeLessThan(0);
  });
  it('rectangles fill long sides first; seatLayout overrides', () => {
    expect(defaultSeatLayout('rectangle', 6)).toEqual({ top: 3, bottom: 3, left: 0, right: 0 });
    const custom = chairPositions('rectangle', 6, { width: 190, height: 75 }, { top: 2, bottom: 2, left: 1, right: 1 });
    expect(custom.filter((c) => c.angle === 90 || c.angle === -90)).toHaveLength(2);
  });
  it('booths draw benches; bars and high-tops draw stools', () => {
    expect(chairPositions('booth', 4, defaultTableSize('booth', 4)).map((c) => c.kind)).toEqual(['bench', 'bench']);
    expect(chairPositions('bar', 5, defaultTableSize('bar', 5)).every((c) => c.kind === 'stool' && c.angle === 180)).toBe(true);
  });
});

describe('transforms', () => {
  it('rotates points and bounds', () => {
    const p = rotatePoint({ x: 10, y: 0 }, 90);
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(10);
    const b = bounds({ x: 100, y: 100, width: 200, height: 50, rotation: 90 });
    expect(b.right - b.left).toBeCloseTo(50);
    expect(b.bottom - b.top).toBeCloseTo(200);
  });
  it('snaps rotation to 15° unless free', () => {
    expect(snapRotation(22)).toBe(15);
    expect(snapRotation(23)).toBe(30);
    expect(snapRotation(-30)).toBe(330);
    expect(snapRotation(22.4, true)).toBe(22);
  });
  it('keeps objects inside the area', () => {
    expect(clampInside({ id: 'a', x: -50, y: 900, width: 100, height: 100, rotation: 0 }, { width: 1200, height: 800 })).toEqual({ x: 50, y: 750 });
  });
});

describe('smart guides', () => {
  const other = { left: 300, top: 100, right: 400, bottom: 200 };
  it('snaps to a nearby edge and draws the guide', () => {
    const r = snapMove({ left: 0, top: 400, right: 100, bottom: 500 }, [other], { x: 296, y: 0 }, { threshold: 8 });
    expect(r.dx).toBe(300);
    expect(r.guides[0]).toMatchObject({ axis: 'x', at: 300 });
  });
  it('snaps centres too, and falls back to the grid', () => {
    const r = snapMove({ left: 0, top: 0, right: 100, bottom: 100 }, [other], { x: 302, y: 47 }, { threshold: 5, grid: 20 });
    expect(r.dx).toBe(300);
    expect(r.dy).toBe(50 - 0);
    const g = snapMove({ left: 0, top: 0, right: 100, bottom: 100 }, [], { x: 33, y: 47 }, { threshold: 5, grid: 20 });
    expect([g.dx, g.dy]).toEqual([40, 40]);
  });
});

describe('align, distribute, grid', () => {
  const items = [
    { id: 'a', x: 100, y: 100, width: 100, height: 100, rotation: 0 },
    { id: 'b', x: 260, y: 140, width: 60, height: 60, rotation: 0 },
    { id: 'c', x: 600, y: 120, width: 100, height: 100, rotation: 0 },
  ];
  it('aligns to the shared top', () => {
    const m = align(items, 'top');
    expect(m.get('b')!.y).toBe(80);
    expect(m.get('a')!.y).toBe(100);
  });
  it('distributes with equal gaps', () => {
    const m = distribute(items, 'x');
    const gap1 = m.get('b')!.x - 30 - 150;
    const gap2 = 550 - (m.get('b')!.x + 30);
    expect(gap1).toBeCloseTo(gap2);
  });
  it('places a grid', () => {
    expect(gridPlacement(4, 2, { width: 100, height: 80 }, { x: 0, y: 0 }, 50)).toEqual([
      { x: 50, y: 40 },
      { x: 200, y: 40 },
      { x: 50, y: 170 },
      { x: 200, y: 170 },
    ]);
  });
});
