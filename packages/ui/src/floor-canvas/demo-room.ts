import { defaultTableSize } from '@ocopus/domain/browser';
import type { CanvasFixture } from './FixtureShape.svelte';
import type { CanvasTable } from './TableShape.svelte';

/**
 * A mixed demo room for stories and tests (tables-brief §4.2): a bar with
 * stools, booths along a wall, rounds and rectangles, a high-top, and the
 * room's walls, door, windows, pillar, plants, pass and restroom.
 */
const t = (
  id: string,
  shape: string,
  capacity: number,
  x: number,
  y: number,
  extra: Partial<CanvasTable> = {},
): CanvasTable => {
  const s = defaultTableSize(shape, capacity);
  return {
    id,
    label: id,
    description: `${id}, free, ${capacity} seats`,
    shape,
    capacity,
    x,
    y,
    width: s.width,
    height: s.height,
    rotation: 0,
    tone: 'free',
    lines: ['Free'],
    ...extra,
  };
};

export const DEMO_AREA = { width: 1400, height: 900, grid: 20 } as const;

export const DEMO_TABLES: CanvasTable[] = [
  t('B1', 'booth', 4, 170, 170, { tone: 'seated', lines: ['42 m', '₹1,240'], turn: 0.46, description: 'B1, seated 42 minutes, ₹1,240 running' }),
  t('B2', 'booth', 4, 170, 380),
  t('B3', 'booth', 6, 180, 600, { tone: 'booked', lines: ['19:30', 'Priya · 6'], description: 'B3, booked 19:30 for 6' }),
  t('T1', 'round', 2, 430, 160),
  t('T2', 'round', 4, 600, 170, { tone: 'seated', lines: ['1 h 40', '₹2,860'], turn: 1.1, over: true, description: 'T2, seated 1 hour 40, past its turn time' }),
  t('T3', 'square', 4, 790, 170),
  t('T4', 'rectangle', 6, 470, 400, { tone: 'seated', lines: ['18 m', 'No order'], turn: 0.2, description: 'T4, seated 18 minutes, no order yet' }),
  t('T5', 'rectangle', 8, 760, 400, { rotation: 90 }),
  t('T6', 'square', 2, 430, 620, { tone: 'out', lines: ['Out'], description: 'T6, out of service' }),
  t('T7', 'oval', 8, 640, 640),
  t('H1', 'high_top', 2, 1000, 630),
  t('H2', 'high_top', 2, 1150, 180),
  t('H3', 'high_top', 2, 1150, 300, { tone: 'seated', lines: ['25 m', '₹480'], turn: 0.3, description: 'H3, seated 25 minutes' }),
  t('H4', 'high_top', 2, 1150, 420),
];

export const DEMO_FIXTURES: CanvasFixture[] = [
  { id: 'w-top', kind: 'wall', x: 700, y: 6, width: 1400, height: 12, rotation: 0 },
  { id: 'w-left', kind: 'wall', x: 6, y: 450, width: 900, height: 12, rotation: 90 },
  { id: 'w-bottom-a', kind: 'wall', x: 330, y: 894, width: 660, height: 12, rotation: 0 },
  { id: 'w-bottom-b', kind: 'wall', x: 1180, y: 894, width: 440, height: 12, rotation: 0 },
  { id: 'door', kind: 'door', x: 780, y: 845, width: 100, height: 100, rotation: 0 },
  { id: 'entrance', kind: 'entrance', x: 820, y: 878, width: 150, height: 26, rotation: 0, label: 'Entrance' },
  { id: 'win-1', kind: 'window', x: 380, y: 6, width: 180, height: 10, rotation: 0 },
  { id: 'win-2', kind: 'window', x: 760, y: 6, width: 180, height: 10, rotation: 0 },
  { id: 'counter', kind: 'bar_counter', x: 1270, y: 300, width: 400, height: 60, rotation: 90 },
  { id: 'pass', kind: 'kitchen_pass', x: 1230, y: 640, width: 220, height: 50, rotation: 0 },
  { id: 'cashier', kind: 'cashier', x: 1230, y: 760, width: 140, height: 56, rotation: 0 },
  { id: 'pillar', kind: 'pillar', x: 610, y: 520, width: 36, height: 36, rotation: 0 },
  { id: 'plant-1', kind: 'plant', x: 1040, y: 80, width: 50, height: 50, rotation: 0 },
  { id: 'plant-2', kind: 'plant', x: 60, y: 840, width: 50, height: 50, rotation: 0 },
  { id: 'wc', kind: 'restroom', x: 980, y: 820, width: 150, height: 110, rotation: 0, label: 'Restrooms' },
  { id: 'zone', kind: 'zone', x: 200, y: 400, width: 330, height: 760, rotation: 0, label: 'BOOTHS' },
];
