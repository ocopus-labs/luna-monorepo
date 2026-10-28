<script lang="ts">
  import {
    DateStepper,
    FloorCanvas,
    TableTile,
    Timeline,
    type CanvasPatch,
    type CanvasTable,
  } from '../../src';
  import { DEMO_FIXTURES } from '../../src/floor-canvas/demo-room';

  let {
    mode = 'view',
    onactivate = () => {},
    onselect = () => {},
    ontransform = () => {},
    onbar = () => {},
    oncell = () => {},
    onday = () => {},
    selected = [],
  }: {
    mode?: 'view' | 'seat' | 'edit';
    onactivate?: (id: string) => void;
    onselect?: (ids: string[]) => void;
    ontransform?: (patches: CanvasPatch[]) => void;
    onbar?: (id: string) => void;
    oncell?: (row: string, minute: number) => void;
    onday?: (key: string) => void;
    selected?: string[];
  } = $props();

  const base = { rotation: 0, width: 90, height: 90 };
  const tables: CanvasTable[] = [
    {
      ...base,
      id: 't1',
      label: 'T1',
      description: 'T1, free, 4 seats',
      shape: 'square',
      capacity: 4,
      x: 200,
      y: 200,
      tone: 'free',
      lines: ['Free'],
      fits: true,
    },
    {
      ...base,
      id: 't2',
      label: 'T2',
      description: 'T2, seated 42 minutes, ₹540 running',
      shape: 'round',
      capacity: 4,
      x: 500,
      y: 200,
      tone: 'seated',
      lines: ['42 m', '₹540'],
      turn: 0.5,
      call: { icon: 'call-bill', text: '2:10', tone: 'late' },
    },
    {
      ...base,
      id: 't3',
      label: 'T3',
      description: 'T3, booked 19:30',
      shape: 'rectangle',
      capacity: 6,
      x: 800,
      y: 200,
      width: 190,
      height: 75,
      tone: 'booked',
      lines: ['19:30'],
    },
    {
      ...base,
      id: 't4',
      label: 'T4',
      description: 'T4, out of service',
      shape: 'square',
      capacity: 2,
      x: 200,
      y: 500,
      width: 70,
      height: 70,
      tone: 'out',
      lines: ['Out'],
    },
  ];
</script>

<div style="width: 1280px; height: 880px">
  <FloorCanvas
    area={{ width: 1200, height: 800, grid: 20 }}
    {tables}
    fixtures={DEMO_FIXTURES.slice(0, 3)}
    {mode}
    {selected}
    fixedScale={1}
    label="Main hall floor plan"
    {onactivate}
    {onselect}
    {ontransform}
  />
</div>

<Timeline
  label="Bookings on Tue 7 Oct"
  start={17 * 60}
  end={23 * 60}
  now={19 * 60 + 42}
  rows={[
    { id: 'main', label: 'Main hall', sub: '8 covers', header: true },
    { id: 't1', label: 'T1', sub: '4 seats' },
    { id: 't2', label: 'T2', sub: '4 seats' },
  ]}
  bars={[
    {
      id: 'r1',
      rowId: 't1',
      start: 19 * 60,
      end: 20 * 60 + 30,
      label: 'Priya · 4',
      tone: 'confirmed',
      description: 'Priya, 4 guests, 19:00 to 20:30, confirmed',
    },
    {
      id: 's1',
      rowId: 't2',
      start: 18 * 60,
      end: 19 * 60 + 30,
      label: 'Seated · 42 m',
      tone: 'session',
      description: 'Seated walk-in',
      passive: true,
    },
  ]}
  {onbar}
  {oncell}
/>

<DateStepper value="2026-10-08" today="2026-10-07" format={(k) => `Day ${k}`} onchange={onday} />

<TableTile name="T6" status="reserved" detail="19:30 · Priya · 4" note="Booked" />
<TableTile
  name="T7"
  status="occupied"
  detail="₹820.00"
  elapsed="35 min"
  call={{ icon: 'call-water', text: '0:40', label: 'Water, waiting 40 seconds', tone: 'open' }}
/>
