<script lang="ts">
  import {
    AreaChart,
    BarChart,
    ComboChart,
    LineChart,
    RangeChart,
    ScatterChart,
    WaterfallChart,
  } from '@ocopus/ui/charts';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';
  import * as s from './cartesian-samples';

  let { view }: { view: GalleryView } = $props();
</script>

<GalleryItem name="LineChart" {view} variant="sales by outlet, average line">
  {#snippet chart()}
    <LineChart
      label="Net sales by outlet, last 14 days"
      data={s.OUTLET_DAYS}
      series={s.OUTLETS}
      scale={s.INR}
      marks={[{ id: 'avg', value: 48000, label: 'Andheri average ₹48,000' }]}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="LineChart" {view} variant="covers per hour, step, forecast">
  {#snippet chart()}
    <LineChart
      label="Covers per hour, today"
      data={s.COVERS}
      series={[{ key: 'covers', label: 'Covers', tone: 1 }]}
      curve="step"
      fill
      scale={s.COUNT}
      categoryLabel="Hour"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="AreaChart" {view} variant="sales by channel, stacked, forecast">
  {#snippet chart()}
    <AreaChart
      label="Net sales by channel, last 11 days and forecast"
      data={s.CHANNEL_DAYS}
      series={s.CHANNELS}
      scale={s.INR}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="AreaChart" {view} variant="payment mix, 100 %">
  {#snippet chart()}
    <AreaChart
      label="Payment mix by week"
      data={s.MODE_WEEKS}
      series={s.MODES}
      stack="percent"
      curve="linear"
      categoryLabel="Week"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="BarChart" {view} variant="top dishes, horizontal, target">
  {#snippet chart()}
    <BarChart
      label="Top dishes by sales, this week"
      data={s.TOP_DISHES}
      series={[{ key: 'sales', label: 'Sales', tone: 1 }]}
      horizontal
      scale={s.INR}
      marks={[{ id: 't', value: 30000, label: 'Target ₹30,000' }]}
      categoryLabel="Dish"
      height="h-64"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="BarChart" {view} variant="stock variance, diverging">
  {#snippet chart()}
    <BarChart
      label="Stock count variance, kg, this week"
      data={s.VARIANCE}
      series={[{ key: 'kg', label: 'Variance', tone: 3 }]}
      diverging
      scale={s.KG}
      categoryLabel="Ingredient"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ComboChart" {view}>
  {#snippet chart()}
    <ComboChart
      label="Net sales by day with the 7-day average, last 21 days"
      data={s.NET_DAYS}
      bars={[{ key: 'net', label: 'Net sales', tone: 1 }]}
      lines={[{ key: 'avg', label: '7-day average', tone: 3 }]}
      scale={s.INR}
      marks={[{ id: 'target', value: 60000, label: 'Target ₹60,000' }]}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ScatterChart" {view} variant="dishes, price against units sold">
  {#snippet chart()}
    <ScatterChart
      label="Dishes by price and units sold, last 30 days"
      description="Each dot is a dish; its size is the revenue it brought in."
      points={s.DISHES}
      groups={s.DISH_GROUPS}
      xLabel="Price"
      yLabel="Sold"
      sizeLabel="Revenue"
      itemLabel="Dish"
      xScale={s.INR}
      yScale={s.COUNT}
      marks={[
        { id: 'ap', value: 250, label: 'Average price', axis: 'x' },
        { id: 'as', value: 117, label: 'Average sold' },
      ]}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="WaterfallChart" {view} variant="gross to net sales (cut axis)">
  {#snippet chart()}
    <WaterfallChart label="From gross to net sales, October" scale={s.INR} steps={s.GROSS_TO_NET} />
  {/snippet}
</GalleryItem>

<GalleryItem name="RangeChart" {view} variant="bill size by day, median">
  {#snippet chart()}
    <RangeChart
      label="Bill size by day, smallest to largest, last 14 days"
      data={s.BILL_RANGE}
      lowLabel="Smallest"
      highLabel="Largest"
      midLabel="Median"
      scale={s.INR}
      tone={3}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="RangeChart" {view} variant="ticket time by station (bars)">
  {#snippet chart()}
    <RangeChart
      label="Ticket time by station, today"
      data={s.STATIONS}
      lowLabel="Fastest"
      highLabel="Slowest"
      midLabel="Median"
      variant="bars"
      scale={s.MINUTES}
      marks={[{ id: 'sla', value: 15, label: 'Goal 15 min' }]}
      categoryLabel="Station"
    />
  {/snippet}
</GalleryItem>
