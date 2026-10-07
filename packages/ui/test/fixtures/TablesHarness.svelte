<script lang="ts">
  import { DateStepper, FloorPlan, TableTile, Timeline, type FloorTable } from '../../src';

  let {
    mode = 'view',
    onselect = () => {},
    onmove = () => {},
    onbar = () => {},
    oncell = () => {},
    onday = () => {},
  }: {
    mode?: 'view' | 'seat' | 'edit';
    onselect?: (id: string) => void;
    onmove?: (id: string, x: number, y: number) => void;
    onbar?: (id: string) => void;
    oncell?: (row: string, minute: number) => void;
    onday?: (key: string) => void;
  } = $props();

  const tables: FloorTable[] = [
    { id: 't1', label: 'T1', description: 'T1, free, 4 seats', shape: 'square', capacity: 4, x: 200, y: 200, tone: 'free', lines: ['Free'], fits: true },
    {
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
    },
    { id: 't3', label: 'T3', description: 'T3, booked 19:30', shape: 'rectangle', capacity: 6, x: 800, y: 200, tone: 'booked', lines: ['19:30'] },
    { id: 't4', label: 'T4', description: 'T4, out of service', shape: 'square', capacity: 2, x: 200, y: 500, tone: 'out', lines: ['Out'] },
  ];
</script>

<div style="width: 1200px; height: 800px">
  <FloorPlan {tables} {mode} label="Main hall floor plan" fixedScale={1} {onselect} {onmove} />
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
    { id: 'r1', rowId: 't1', start: 19 * 60, end: 20 * 60 + 30, label: 'Priya · 4', tone: 'confirmed', description: 'Priya, 4 guests, 19:00 to 20:30, confirmed' },
    { id: 's1', rowId: 't2', start: 18 * 60, end: 19 * 60 + 30, label: 'Seated · 42 m', tone: 'session', description: 'Seated walk-in', passive: true },
  ]}
  {onbar}
  {oncell}
/>

<DateStepper value="2026-10-08" today="2026-10-07" format={(k) => `Day ${k}`} onchange={onday} />

<TableTile name="T6" status="reserved" detail="19:30 · Priya · 4" note="Booked" />
