<script lang="ts">
  import { CalendarHeatmap, GanttChart, MatrixHeatmap, TimelineChart } from '@ocopus/ui/charts';
  import { gridSamples as D, timeSamples as T } from '@ocopus/ui/charts/samples';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';

  /** VIZ-5 time grids: every time is the outlet's (IST), never the browser's. */
  let { view }: { view: GalleryView } = $props();

  const PCT = { kind: 'percent' } as const;
  const INR = { kind: 'money', currency: 'INR' } as const;
  const IST = 'Asia/Kolkata';
</script>

<GalleryItem name="MatrixHeatmap" {view}>
  {#snippet chart()}
    <MatrixHeatmap
      label="Sell-through by size and colour, Anarkali Kurta"
      description="Share of the pieces received that have sold, for every size and colour."
      rows={D.KURTA_SIZES}
      columns={D.KURTA_COLOURS}
      cells={D.KURTA_CELLS}
      valueLabel="Sell-through"
      scale={PCT}
      max={100}
      offLabel="Not sold in this size"
      rowLabel="Size"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="MatrixHeatmap" variant="against plan, diverging" {view}>
  {#snippet chart()}
    <MatrixHeatmap
      label="Sales against plan by outlet and month"
      description="Above plan in the chart tone, below it in red; on plan is grey."
      rows={D.OUTLETS}
      columns={D.MONTHS}
      cells={D.VARIANCE_CELLS}
      valueLabel="Against plan"
      scale={PCT}
      midpoint={0}
      rowLabel="Outlet"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="CalendarHeatmap" {view} wide>
  {#snippet chart()}
    <CalendarHeatmap
      label="Net sales by day, 2026"
      description="Each square is one business day at the outlet, darker for a bigger day."
      days={T.YEAR_DAYS}
      timeZone={IST}
      to="2026-12-31"
      now={T.NOW}
      valueLabel="Net sales"
      scale={INR}
      closedLabel="Closed (Holi)"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="CalendarHeatmap" variant="this month, store dashboard" {view}>
  {#snippet chart()}
    <CalendarHeatmap
      label="Net sales by day, October"
      days={T.OCTOBER_DAYS}
      timeZone={IST}
      from="2026-10-01"
      to="2026-10-31"
      now={T.NOW}
      layout="month"
      valueLabel="Net sales"
      scale={INR}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="GanttChart" {view} wide>
  {#snippet chart()}
    <GanttChart
      label="Appointments by chair, Thu 29 Oct"
      description="Each bar is one booking; hatched ones are not confirmed yet."
      lanes={T.CHAIRS}
      tasks={T.APPOINTMENTS}
      kinds={T.SALON_KINDS}
      timeZone={IST}
      now={T.NOW}
      pendingLabel="Not confirmed"
      laneLabel="Chair"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="GanttChart" variant="staff shifts" {view} wide>
  {#snippet chart()}
    <GanttChart
      label="Shifts, Thu 29 Oct"
      lanes={T.STAFF}
      tasks={T.SHIFTS}
      kinds={T.SHIFT_KINDS}
      timeZone={IST}
      range={{ start: T.at(29, 9), end: T.at(30, 0) }}
      now={T.NOW}
      pendingLabel="Not confirmed"
      laneLabel="Staff"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="TimelineChart" {view}>
  {#snippet chart()}
    <TimelineChart
      label="Top dishes by month, April to October"
      description="The eight best-selling dishes each month; step through the months."
      frames={T.DISH_FRAMES}
      highlight={['d10']}
      highlightLabel="Kesar phirni (festive special)"
      valueLabel="Sold"
      itemLabel="Dish"
    />
  {/snippet}
</GalleryItem>
