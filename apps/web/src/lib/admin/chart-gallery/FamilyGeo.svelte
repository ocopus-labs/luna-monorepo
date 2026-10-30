<script lang="ts">
  import { ChoroplethMap, FlowMap, PointMap } from '@ocopus/ui/charts';
  import { geoSamples as G } from '@ocopus/ui/charts/samples';
  import GalleryItem from './GalleryItem.svelte';
  import type { GalleryView } from './families';

  /** VIZ-6 maps, on the Survey of India's boundaries (the stories' data). */
  let { view }: { view: GalleryView } = $props();

  const INR = { kind: 'money', currency: 'INR' } as const;
  const COUNT = { kind: 'count' } as const;
  let picked = $state<string | null>('IN-CH');
</script>

<GalleryItem name="ChoroplethMap" {view} wide>
  {#snippet chart()}
    <ChoroplethMap
      label="Net sales by state, October"
      description="Net sales of every outlet, by the state or union territory it is in."
      data={G.SALES_BY_STATE}
      valueLabel="Net sales"
      scale={INR}
      placeLabel="State"
      selected={picked}
      onRegionClick={(id) => (picked = id)}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="ChoroplethMap" variant="growth, diverging around 0" {view} wide>
  {#snippet chart()}
    <ChoroplethMap
      label="Growth against last year, by state"
      data={G.GROWTH}
      valueLabel="Growth"
      scale={{ kind: 'percent' }}
      midpoint={0}
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="PointMap" {view} wide>
  {#snippet chart()}
    <PointMap
      label="Outlets by net sales, October"
      description="Each outlet at its own location; a dot's area is its net sales."
      points={G.OUTLETS}
      groups={G.OUTLET_GROUPS}
      valueLabel="Net sales"
      scale={INR}
      placeLabel="Outlet"
    />
  {/snippet}
</GalleryItem>

<GalleryItem name="FlowMap" {view} wide>
  {#snippet chart()}
    <FlowMap
      label="Stock transfers this week"
      description="Pieces sent from each warehouse to each store; dashed ones are still in transit."
      places={G.STOCK_PLACES}
      flows={G.TRANSFERS}
      kinds={G.PLACE_KINDS}
      valueLabel="Pieces"
      scale={COUNT}
      flowLabel="Transfer"
      pendingLabel="In transit"
    />
  {/snippet}
</GalleryItem>
