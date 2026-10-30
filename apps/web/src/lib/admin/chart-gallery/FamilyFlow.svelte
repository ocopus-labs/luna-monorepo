<script lang="ts">
  import { ChordChart, NetworkGraph, SankeyChart, StreamChart, TreeChart } from '@ocopus/ui/charts';
  import GalleryItem from './GalleryItem.svelte';
  import * as F from './flow-samples';
  import type { GalleryView } from './families';

  /** VIZ-4 flows, relations and hierarchies (the stories' data). */
  let { view }: { view: GalleryView } = $props();

  const INR = { kind: 'money', currency: 'INR' } as const;
</script>

<GalleryItem name="SankeyChart" {view}>
  {#snippet chart()}
    <SankeyChart
      label="Sales by channel and payment mode, this week"
      description="Where each channel's takings were paid, by mode."
      nodes={F.CHANNELS}
      links={F.CHANNEL_FLOWS}
      scale={INR}
      valueLabel="Collected"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="SankeyChart" variant="HQ stock to stores, in transit hatched" {view}>
  {#snippet chart()}
    <SankeyChart
      label="Stock sent from HQ to stores, October"
      description="Stock value from the distribution centre through the hubs to each store."
      nodes={F.STOCK_NODES}
      links={F.STOCK_FLOWS}
      scale={INR}
      linkColour="target"
      valueLabel="Stock value"
      pendingLabel="In transit"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="TreeChart" {view}>
  {#snippet chart()}
    <TreeChart
      label="Dinner menu by section, with this month's sales"
      description="Every dish under its category and section."
      root={F.MENU}
      valueLabel="Sales"
      itemLabel="Menu item"
      highlight={['cb', 'bc']}
      highlightLabel="Best sellers"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="StreamChart" {view}>
  {#snippet chart()}
    <StreamChart
      label="Sales by category, 16 weeks"
      description="How the category mix shifted week by week through the season."
      data={F.SEASON}
      series={F.SEASON_SERIES}
      scale={INR}
      categoryLabel="Week"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="NetworkGraph" {view}>
  {#snippet chart()}
    <NetworkGraph
      label="Dishes ordered in the same bill, this month"
      description="Each line joins two dishes ordered together; thicker means more bills."
      nodes={F.DISHES}
      links={F.TOGETHER}
      groups={F.GROUPS}
      valueLabel="Orders"
      itemLabel="Dish"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ChordChart" {view}>
  {#snippet chart()}
    <ChordChart
      label="Stock transferred between outlets, October"
      description="What each outlet sent to and received from the others."
      nodes={F.OUTLETS}
      links={F.TRANSFERS}
      scale={INR}
      valueLabel="Stock value"
    />
  {/snippet}
</GalleryItem>
