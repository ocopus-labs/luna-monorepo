<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ChoroplethMap from './ChoroplethMap.svelte';
  import PointMap from './PointMap.svelte';
  import FlowMap from './FlowMap.svelte';
  import * as G from './geo-data';

  /**
   * VIZ-6: statistical maps (choropleth, points, flows) on the Survey of
   * India's boundaries. Each story is a real question with literal data,
   * plus the edge cases: unknown places, every state at zero, one state,
   * the small UTs at a narrow width, districts, the world in AED, and the
   * states. All are in the visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Geo', tags: ['autodocs'] });

  const INR = { kind: 'money', currency: 'INR' } as const;
  const AED = { kind: 'money', currency: 'AED' } as const;
  const COUNT = { kind: 'count' } as const;
</script>

<script lang="ts">
  let picked = $state<string | null>('IN-CH');
</script>

<Story name="ChoroplethMap: net sales by state, small UTs as callouts">
  {#snippet template()}
    <div class="max-w-4xl">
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
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: at 360 px, every small UT still named">
  {#snippet template()}
    <div class="w-[360px]">
      <ChoroplethMap
        label="Net sales by state, October"
        data={G.SALES_BY_STATE}
        valueLabel="Net sales"
        scale={INR}
        rankMax={5}
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: every state at zero">
  {#snippet template()}
    <div class="max-w-4xl">
      <ChoroplethMap label="Net sales by state, today so far" data={G.ALL_ZERO} scale={INR} />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: one state only">
  {#snippet template()}
    <div class="max-w-4xl">
      <ChoroplethMap
        label="Net sales by state"
        data={G.ONE_STATE}
        valueLabel="Net sales"
        scale={INR}
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: old codes and spellings, unknown places in the note">
  {#snippet template()}
    <div class="max-w-4xl">
      <ChoroplethMap
        label="GST place of supply, by state"
        data={G.SPELLINGS}
        valueLabel="Taxable value"
        scale={INR}
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: growth against last year, diverging around 0">
  {#snippet template()}
    <div class="max-w-4xl">
      <ChoroplethMap
        label="Growth against last year, by state"
        data={G.GROWTH}
        valueLabel="Growth"
        scale={{ kind: 'percent' }}
        midpoint={0}
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: Maharashtra districts (LGD codes)">
  {#snippet template()}
    <div class="max-w-4xl">
      <ChoroplethMap
        label="Customers by district, Maharashtra"
        map="india-districts"
        within="IN-MH"
        data={G.MH_DISTRICTS}
        valueLabel="Customers"
        scale={COUNT}
        placeLabel="District"
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: world, export orders in AED">
  {#snippet template()}
    <div class="max-w-5xl">
      <ChoroplethMap
        label="Export orders by country, this year"
        map="world"
        data={G.EXPORTS_AED}
        valueLabel="Orders"
        scale={AED}
        placeLabel="Country"
      />
    </div>
  {/snippet}
</Story>

<Story name="ChoroplethMap: loading, error and empty">
  {#snippet template()}
    <div class="flex max-w-4xl flex-col gap-8">
      <ChoroplethMap label="Net sales by state" data={G.SALES_BY_STATE} loading />
      <ChoroplethMap
        label="Net sales by state"
        data={G.SALES_BY_STATE}
        error={{ message: "The report couldn't be loaded.", onRetry: () => {} }}
      />
      <ChoroplethMap
        label="Net sales by state"
        data={[]}
        emptyText="No sales in this period yet."
      />
    </div>
  {/snippet}
</Story>

<Story name="PointMap: outlets by sales, clustered where they crowd">
  {#snippet template()}
    <div class="max-w-4xl">
      <PointMap
        label="Outlets by net sales, October"
        description="Each outlet at its own location; a dot's area is its net sales."
        points={G.OUTLETS}
        groups={G.OUTLET_GROUPS}
        valueLabel="Net sales"
        scale={INR}
        placeLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="PointMap: customers by city, a bad location and one abroad, narrow">
  {#snippet template()}
    <div class="w-[420px]">
      <PointMap
        label="Customers by city"
        points={G.CUSTOMERS}
        valueLabel="Customers"
        scale={COUNT}
        tone={3}
        placeLabel="City"
      />
    </div>
  {/snippet}
</Story>

<Story name="FlowMap: stock transfers DC to stores, in transit dashed">
  {#snippet template()}
    <div class="max-w-4xl">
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
    </div>
  {/snippet}
</Story>
