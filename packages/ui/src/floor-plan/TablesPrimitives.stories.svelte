<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DateStepper from '../date-stepper/DateStepper.svelte';
  import TableTile from '../table-tile/TableTile.svelte';
  import Timeline from '../timeline/Timeline.svelte';
  import FloorPlan, { type FloorTable } from './FloorPlan.svelte';

  const { Story } = defineMeta({ title: 'Tables/Primitives', tags: ['autodocs'] });

  const tables: FloorTable[] = [
    { id: 't1', label: 'T1', description: 'T1, free, 4 seats', shape: 'square', capacity: 4, x: 180, y: 160, tone: 'free', lines: ['Free'] },
    { id: 't2', label: 'T2', description: 'T2, seated 42 minutes', shape: 'square', capacity: 4, x: 360, y: 160, tone: 'seated', lines: ['42 m', '₹540'], turn: 0.46 },
    { id: 't3', label: 'T3', description: 'T3, seated 1 h 40', shape: 'round', capacity: 4, x: 540, y: 160, tone: 'seated', lines: ['1 h 40', '₹1,860'], turn: 1, over: true },
    { id: 't4', label: 'T4', description: 'T4, booked 19:30', shape: 'rectangle', capacity: 6, x: 780, y: 160, tone: 'booked', lines: ['19:30', 'Priya · 4'] },
    { id: 't5', label: 'T5', description: 'T5, free, booked 20:00', shape: 'round', capacity: 2, x: 180, y: 380, tone: 'free', lines: ['Free', 'Booked 20:00'] },
    { id: 't6', label: 'T6', description: 'T6, out of service', shape: 'square', capacity: 2, x: 360, y: 380, tone: 'out', lines: ['Out'] },
    { id: 't7', label: 'T7', description: 'T7, seated, no order yet', shape: 'oval', capacity: 8, x: 640, y: 420, tone: 'seated', lines: ['8 m', 'No order'], turn: 0.1 },
    { id: 't8', label: 'T8', description: 'T8, free, 10 seats', shape: 'rectangle', capacity: 10, x: 960, y: 600, tone: 'free', lines: ['Free'] },
  ];
</script>

<Story name="Floor plan">
  {#snippet template()}
    <div class="h-[540px] w-full max-w-5xl">
      <FloorPlan tables={tables} selectedId="t2" label="Main hall floor plan" />
    </div>
  {/snippet}
</Story>

<Story name="Floor plan, seating mode">
  {#snippet template()}
    <div class="h-[540px] w-full max-w-5xl">
      <FloorPlan
        tables={tables.map((t) => ({ ...t, fits: t.tone === 'free' && t.capacity >= 4 }))}
        mode="seat"
        label="Pick a table for 4"
      />
    </div>
  {/snippet}
</Story>

<Story name="Floor plan, edit layout">
  {#snippet template()}
    <div class="h-[540px] w-full max-w-5xl">
      <FloorPlan
        tables={tables.map((t) => (t.id === 't5' ? { ...t, save: 'failed' as const } : t))}
        mode="edit"
        label="Edit Main hall layout"
      />
    </div>
  {/snippet}
</Story>

<Story name="Timeline">
  {#snippet template()}
    <div class="h-[360px] w-full max-w-5xl">
      <Timeline
        class="h-full"
        label="Bookings on Tue 7 Oct"
        start={17 * 60}
        end={23 * 60}
        now={19 * 60 + 42}
        closed={[[17 * 60, 18 * 60]]}
        rows={[
          { id: 'none', label: 'No table', sub: '1 booking' },
          { id: 'main', label: 'Main hall', sub: '14 covers', header: true },
          { id: 't1', label: 'T1', sub: '4 seats' },
          { id: 't2', label: 'T2', sub: '4 seats' },
          { id: 't4', label: 'T4', sub: '6 seats' },
        ]}
        bars={[
          { id: 'u1', rowId: 'none', start: 20 * 60, end: 21 * 60 + 30, label: 'Rohan · 2', tone: 'pending', description: 'Rohan, 2 guests, 20:00, pending' },
          { id: 'r1', rowId: 't1', start: 19 * 60, end: 20 * 60 + 30, label: 'Priya Sharma · 4', tone: 'confirmed', description: 'Priya Sharma, 4 guests, confirmed' },
          { id: 's2', rowId: 't2', start: 18 * 60 + 30, end: 20 * 60, label: 'Seated · 1 h 12', tone: 'session', description: 'Seated walk-in', passive: true, alert: true },
          { id: 'r2', rowId: 't2', start: 19 * 60 + 45, end: 21 * 60 + 15, label: 'Neha · 2', tone: 'confirmed', description: 'Neha, overlaps T2 still seated', alert: true },
          { id: 'r3', rowId: 't4', start: 18 * 60, end: 19 * 60 + 30, label: 'Kapoor · 6', tone: 'seated', description: 'Kapoor, seated' },
        ]}
        oncell={() => {}}
        onbar={() => {}}
      />
    </div>
  {/snippet}
</Story>

<Story name="Date stepper and tiles">
  {#snippet template()}
    <div class="flex flex-col gap-4">
      <DateStepper value="2026-10-07" today="2026-10-07" format={() => 'Tue 7 Oct'} onchange={() => {}} />
      <div class="grid max-w-2xl grid-cols-4 gap-3">
        <TableTile name="T1" status="free" detail="4 seats" note="Booked 20:00" />
        <TableTile name="T2" status="occupied" detail="₹540.00 · Unpaid" elapsed="42 m" turn={0.46} />
        <TableTile name="T6" status="reserved" detail="19:30 · Priya · 4" note="Confirmed" />
        <TableTile name="T9" status="free" detail="6 seats" fits />
      </div>
    </div>
  {/snippet}
</Story>
