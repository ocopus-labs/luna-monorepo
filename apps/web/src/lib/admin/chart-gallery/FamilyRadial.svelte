<script lang="ts">
  import {
    BulletChart,
    GaugeChart,
    ProgressRing,
    RadarChart,
    RadialBar,
    RoseChart,
  } from '@ocopus/ui/charts';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';
  import { HOURS, INR } from './parts-samples';
  import * as s from './radial-samples';

  let { view }: { view: GalleryView } = $props();
</script>

<GalleryItem name="GaugeChart" {view} variant="sales to the day's target, bands">
  {#snippet chart()}
    <div class="max-w-md">
      <GaugeChart
        label="Net sales against today's target"
        value={38_450}
        max={60_000}
        target={50_000}
        display="₹38,450"
        targetDisplay="₹50,000"
        bands={s.BANDS}
      />
    </div>
  {/snippet}
</GalleryItem>

<GalleryItem name="ProgressRing" {view} variant="default, small past target, Kpi size">
  {#snippet chart()}
    <div class="flex flex-wrap items-start gap-8">
      <ProgressRing
        label="Sales to target"
        value={36_400}
        max={50_000}
        display="₹36,400"
        maxDisplay="₹50,000"
      />
      <ProgressRing
        label="Past target"
        size="sm"
        value={58_200}
        max={50_000}
        display="₹58,200"
        maxDisplay="₹50,000"
      />
      <ProgressRing
        label="Stock count done"
        size="kpi"
        value={118}
        max={164}
        display="118"
        maxDisplay="164 items"
        tone={3}
      />
    </div>
  {/snippet}
</GalleryItem>

<GalleryItem name="BulletChart" {view} variant="outlets against the monthly target">
  {#snippet chart()}
    <BulletChart
      label="Net sales against target by outlet, October"
      rows={s.OUTLETS}
      scale={INR}
      bandLabels={['Behind', 'Close', 'Ahead']}
      itemLabel="Outlet"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="RadialBar" {view} variant="outlets against their targets">
  {#snippet chart()}
    <div class="max-w-md">
      <RadialBar
        label="Net sales against target by outlet, October"
        items={s.RINGS}
        itemLabel="Outlet"
      />
    </div>
  {/snippet}
</GalleryItem>

<GalleryItem name="RadarChart" {view} variant="outlet scorecard against the chain">
  {#snippet chart()}
    <RadarChart
      label="Andheri scorecard against the chain average, October"
      axes={s.AXES}
      series={s.PROFILES}
      axisLabel="Measure"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="RoseChart" {view} variant="orders by hour, the busiest hour in lime">
  {#snippet chart()}
    <div class="max-w-md">
      <RoseChart
        label="Orders by hour, last 4 weeks"
        data={HOURS}
        highlight={['h20']}
        highlightLabel="Busiest hour"
        valueLabel="Orders"
        categoryLabel="Hour"
      />
    </div>
  {/snippet}
</GalleryItem>
