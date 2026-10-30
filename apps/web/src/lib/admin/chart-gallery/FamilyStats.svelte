<script lang="ts">
  import { Kpi, KpiGrid } from '@ocopus/ui';
  import {
    BoxPlot,
    Candlestick,
    ParallelChart,
    PictorialBar,
    ScatterMatrix,
    SparkArea,
    SparkBar,
    WinLoss,
  } from '@ocopus/ui/charts';
  import { timeSamples as T } from '@ocopus/ui/charts/samples';
  import GalleryItem from './GalleryItem.svelte';
  import { BILLS_14, COVERS_14, VARIANCE_20 } from './stats-samples';
  import type { GalleryView } from './families';

  /** VIZ-5 multivariate and stats charts, and the Kpi sparks. */
  let { view }: { view: GalleryView } = $props();

  const INR = { kind: 'money', currency: 'INR' } as const;
</script>

<GalleryItem name="ParallelChart" {view}>
  {#snippet chart()}
    <ParallelChart
      label="Outlets by sales, bill, covers, food cost and rating, October"
      description="One line per outlet; up is better on every axis."
      axes={T.OUTLET_AXES}
      items={T.OUTLET_ITEMS_GAP}
      groups={T.FORMATS}
      highlight={['o4']}
      highlightLabel="Lower Parel Palladium"
      itemLabel="Outlet"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ScatterMatrix" {view}>
  {#snippet chart()}
    <ScatterMatrix
      label="Styles: price, margin, sell-through and returns, pair by pair"
      description="Each panel is one pair of measures; a dot is one style."
      axes={T.STYLE_AXES}
      items={T.STYLE_ITEMS}
      groups={T.CATEGORIES}
      highlight={['st4']}
      highlightLabel="Kurta 1004 (on the cover)"
      itemLabel="Style"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="BoxPlot" {view}>
  {#snippet chart()}
    <BoxPlot
      label="Bill size by outlet, October"
      description="The box is the middle half of the bills, the line the median bill."
      groups={T.BILL_GROUPS}
      scale={INR}
      countLabel="Bills"
      groupLabel="Outlet"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="Candlestick" {view}>
  {#snippet chart()}
    <Candlestick
      label="Tomato purchase price per kg, July to October"
      description="Each candle is a week: first and last price paid, and the lowest and highest."
      data={T.TOMATO_WEEKS}
      scale={INR}
      riseLabel="Price rose"
      fallLabel="Price fell"
      riseTone="destructive"
      fallTone={3}
      categoryLabel="Week"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="PictorialBar" {view}>
  {#snippet chart()}
    <PictorialBar
      label="Floor staff by part of the day, tonight"
      data={T.FLOOR_STAFF}
      valueLabel="On the floor"
      targetLabel="Still needed"
      unitText="Each figure is one person."
      categoryLabel="Part of the day"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="PictorialBar" variant="one plate is ten covers" {view}>
  {#snippet chart()}
    <PictorialBar
      label="Covers by table size, last week"
      data={T.COVERS_BY_TABLE}
      unit={10}
      symbol="plate"
      tone={5}
      valueLabel="Covers"
      unitText="Each plate is 10 covers."
      categoryLabel="Table size"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="SparkArea" {view}>
  {#snippet chart()}
    <KpiGrid label="Covers">
      <Kpi label="Covers today" value="352" sub="Busiest Saturday this month">
        <SparkArea values={COVERS_14} label="Covers, last 14 days: from 212 to 352" />
      </Kpi>
    </KpiGrid>
  {/snippet}
</GalleryItem>

<GalleryItem name="SparkBar" {view}>
  {#snippet chart()}
    <KpiGrid label="Bills">
      <Kpi label="Bills today" value="29" sub="So far, since 11:00">
        <SparkBar
          values={BILLS_14}
          pending={1}
          label="Bills, last 14 days; today so far is hatched"
        />
      </Kpi>
    </KpiGrid>
  {/snippet}
</GalleryItem>

<GalleryItem name="WinLoss" {view}>
  {#snippet chart()}
    <KpiGrid label="Target">
      <Kpi label="Days above target" value="13 of 19" sub="Sales against the daily target">
        <WinLoss values={VARIANCE_20} label="Days above target, last 20" />
      </Kpi>
    </KpiGrid>
  {/snippet}
</GalleryItem>
