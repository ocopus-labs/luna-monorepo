<script lang="ts">
  import { Kpi } from '@ocopus/ui';
  import {
    DonutChart,
    FunnelChart,
    MiniDonut,
    PieChart,
    SunburstChart,
    TreemapChart,
    WaffleChart,
  } from '@ocopus/ui/charts';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';
  import * as s from './parts-samples';

  let { view }: { view: GalleryView } = $props();
</script>

<GalleryItem name="DonutChart" {view} variant="payment mix today">
  {#snippet chart()}
    <DonutChart
      label="Payment mix, today"
      description="How today's takings were paid, by mode."
      data={s.PAYMENTS}
      scale={s.INR}
      centerLabel="Collected"
      itemLabel="Payment mode"
      valueLabel="Collected"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="DonutChart" {view} variant="14 categories fold into Other">
  {#snippet chart()}
    <DonutChart
      label="Sales by category, this week"
      data={s.CATEGORIES}
      scale={s.INR}
      centerLabel="Net sales"
      itemLabel="Category"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="PieChart" {view} variant="orders by source">
  {#snippet chart()}
    <PieChart label="Orders by source, today" data={s.SOURCES} scale={s.COUNT} itemLabel="Source" />
  {/snippet}
</GalleryItem>

<GalleryItem name="WaffleChart" {view} variant="takings settled and pending">
  {#snippet chart()}
    <WaffleChart
      label="Takings by state, today"
      description="How much of today's takings is paid, and how much is still pending."
      data={s.SETTLED}
      scale={s.INR}
      minShare={0}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="MiniDonut" {view} variant="in a Kpi tile">
  {#snippet chart()}
    <div class="w-60">
      <Kpi label="Collected" amount="108790" currency="INR" sub="46 bills">
        <MiniDonut label="Payment mix" data={s.PAYMENTS} scale={s.INR} />
      </Kpi>
    </div>
  {/snippet}
</GalleryItem>

<GalleryItem name="TreemapChart" {view} variant="stock value by category, tap to drill in">
  {#snippet chart()}
    <TreemapChart
      label="Stock value by category"
      items={s.STOCK}
      scale={s.INR}
      valueLabel="Stock value"
      rootLabel="All stock"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="SunburstChart" {view} variant="sales by category and dish">
  {#snippet chart()}
    <SunburstChart
      label="Sales by category and dish, today"
      items={s.SALES_TREE}
      scale={s.INR}
      itemLabel="Dish"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="FunnelChart" {view} variant="online ordering">
  {#snippet chart()}
    <FunnelChart label="Online ordering funnel, last 7 days" steps={s.FUNNEL} valueLabel="Guests" />
  {/snippet}
</GalleryItem>
