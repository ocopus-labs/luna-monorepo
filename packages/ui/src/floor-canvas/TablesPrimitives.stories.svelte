<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DateStepper from '../date-stepper/DateStepper.svelte';
  import TableTile from '../table-tile/TableTile.svelte';
  import Timeline from '../timeline/Timeline.svelte';
  import FloorCanvas, { type CanvasPatch } from './FloorCanvas.svelte';
  import { DEMO_AREA, DEMO_FIXTURES, DEMO_TABLES } from './demo-room';

  const { Story } = defineMeta({ title: 'Tables/Primitives', tags: ['autodocs'] });
</script>

<script lang="ts">
  let selected = $state<string[]>(['T5']);
  let tables = $state(DEMO_TABLES);
  let fixtures = $state(DEMO_FIXTURES);
  function apply(patches: CanvasPatch[]) {
    const m = new Map(patches.map((p) => [p.id, p]));
    tables = tables.map((t) => (m.has(t.id) ? { ...t, ...m.get(t.id) } : t));
    fixtures = fixtures.map((f) => (m.has(f.id) ? { ...f, ...m.get(f.id) } : f));
  }
</script>

<Story name="Floor canvas, service">
  {#snippet template()}
    <div class="h-[560px] w-full max-w-6xl rounded-[20px] border bg-card">
      <FloorCanvas area={DEMO_AREA} tables={DEMO_TABLES} fixtures={DEMO_FIXTURES} selected={['T2']} label="Ground floor" />
    </div>
  {/snippet}
</Story>

<Story name="Floor canvas, seating">
  {#snippet template()}
    <div class="h-[560px] w-full max-w-6xl rounded-[20px] border bg-card">
      <FloorCanvas
        area={DEMO_AREA}
        tables={DEMO_TABLES.map((t) => ({ ...t, fits: t.tone === 'free' && t.capacity >= 4 }))}
        fixtures={DEMO_FIXTURES}
        mode="seat"
        label="Pick a table for 4"
      />
    </div>
  {/snippet}
</Story>

<Story name="Floor canvas, editor">
  {#snippet template()}
    <div class="h-[560px] w-full max-w-6xl rounded-[20px] border bg-card">
      <FloorCanvas area={DEMO_AREA} {tables} {fixtures} mode="edit" {selected} onselect={(ids) => (selected = ids)} ontransform={apply} label="Edit Ground floor" />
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
        ]}
        bars={[
          { id: 'u1', rowId: 'none', start: 20 * 60, end: 21 * 60 + 30, label: 'Rohan · 2', tone: 'pending', description: 'Rohan, 2 guests, 20:00, pending' },
          { id: 'r1', rowId: 't1', start: 19 * 60, end: 20 * 60 + 30, label: 'Priya Sharma · 4', tone: 'confirmed', description: 'Priya Sharma, 4 guests, confirmed' },
          { id: 's2', rowId: 't2', start: 18 * 60 + 30, end: 20 * 60, label: 'Seated · 1 h 12', tone: 'session', description: 'Seated walk-in', passive: true, alert: true },
          { id: 'r2', rowId: 't2', start: 19 * 60 + 45, end: 21 * 60 + 15, label: 'Neha · 2', tone: 'confirmed', description: 'Neha, overlaps T2 still seated', alert: true },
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
