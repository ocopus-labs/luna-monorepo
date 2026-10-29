<script lang="ts">
  import {
    BarList,
    ComparisonBars,
    DeltaText,
    Heatmap,
    Sparkline,
    StackedBar,
    TrendChart,
  } from '@ocopus/ui/charts';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';
  import * as s from './kit-samples';

  let { view }: { view: GalleryView } = $props();
</script>

<GalleryItem name="TrendChart" {view} variant="net sales by day, today still open">
  {#snippet chart()}
    <TrendChart
      label="Net sales by day"
      categoryLabel="Day"
      valueLabel="Net sales"
      ghostLabel="Previous 7 days"
      pendingTail
      formatTick={s.thousands}
      data={s.TREND}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ComparisonBars" {view} variant="orders by hour, today vs last Saturday">
  {#snippet chart()}
    <ComparisonBars
      label="Orders by hour, today vs last Sat"
      categoryLabel="Hour"
      valueLabel="Today"
      ghostLabel="Last Sat"
      scale={{ kind: 'count' }}
      data={s.HOUR_ORDERS}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="BarList" {view} variant="top items by sales, this week">
  {#snippet chart()}
    <BarList label="Top items by sales, this week" items={s.TOP_ITEMS} total={s.ITEMS_TOTAL} />
  {/snippet}
</GalleryItem>

<GalleryItem name="StackedBar" {view} variant="payment mix today, awaiting hatched">
  {#snippet chart()}
    <StackedBar
      label="Payments by method, today"
      segments={s.PAYMENT_MIX}
      total={s.PAYMENT_TOTAL}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="Heatmap" {view} variant="orders by weekday and hour" wide>
  {#snippet chart()}
    <Heatmap
      label="Orders by weekday and hour, last 30 days"
      rows={s.HEAT_ROWS}
      columns={s.HEAT_COLUMNS}
      cells={s.HEAT_CELLS}
      emptyLabel="No orders"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="Sparkline" {view} variant="covers by day, in a figure">
  {#snippet chart()}
    <div class="flex items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <span class="text-xs text-muted-foreground">Covers, today</span>
        <span class="text-2xl font-semibold tabular-nums">148</span>
      </div>
      <Sparkline values={s.SPARK} />
    </div>
  {/snippet}
</GalleryItem>

<GalleryItem name="DeltaText" {view} variant="up, down, new, flat">
  {#snippet chart()}
    <div class="flex flex-col gap-2">
      <DeltaText direction="up" amount="12%" tone="success" context="vs last Sat by 14:05" />
      <DeltaText direction="down" amount="4.5%" tone="destructive" context="vs previous 7 days" />
      <DeltaText direction="new" amount="new" context="vs last Sat by 14:05" />
      <DeltaText direction="flat" amount="no change" />
    </div>
  {/snippet}
</GalleryItem>
